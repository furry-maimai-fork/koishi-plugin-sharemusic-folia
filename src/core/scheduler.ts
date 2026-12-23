/** Persistent job scheduler: configurable worker slots, leases, heartbeats, retry/refund and delivery hooks. */

import type { JobRecord } from './types'
import { StateStore, InvalidLeaseError, newId } from './store'

export interface ExecutionProgress {
  percent?: number
  stage?: string
}

export interface ExecutionContext {
  job: JobRecord
  owner: string
  signal: AbortSignal
  report(update: ExecutionProgress): void
}

export interface ExecutionResult {
  resultPath: string
  thumbnailPath?: string | null
  payloadPatch?: Record<string, unknown>
}

export interface JobExecutor {
  run(context: ExecutionContext): Promise<ExecutionResult>
}

export interface SchedulerOptions {
  store: StateStore
  executor: JobExecutor
  maxConcurrent: number
  leaseMs: number
  pollMs: number
  jobTimeoutMs: number
  maxAttempts: number
  defaultTimezone?: string
  onReady?: (job: JobRecord) => Promise<void>
  onError?: (error: unknown, job?: JobRecord) => void
  /** Called once when a failure becomes terminal (all retryable attempts exhausted or non-retryable). */
  onFailed?: (job: JobRecord, error: unknown) => void | Promise<void>
  now?: () => number
}

export type RetryableError = Error & { retryable?: boolean }

export function markRetryable(error: unknown, retryable = true): RetryableError {
  const value = error instanceof Error ? error : new Error(String(error))
  ;(value as RetryableError).retryable = retryable
  return value as RetryableError
}

export class JobScheduler {
  private readonly store: StateStore
  private readonly executor: JobExecutor
  private readonly maxConcurrent: number
  private readonly leaseMs: number
  private readonly pollMs: number
  private readonly jobTimeoutMs: number
  private readonly maxAttempts: number
  private readonly now: () => number
  private readonly defaultTimezone: string
  private readonly onReady?: (job: JobRecord) => Promise<void>
  private readonly onError?: (error: unknown, job?: JobRecord) => void
  private readonly onFailed?: (job: JobRecord, error: unknown) => void | Promise<void>
  private readonly loops: Promise<void>[] = []
  private readonly active = new Map<string, AbortController>()
  private running = false
  private wake: (() => void) | undefined

  constructor(options: SchedulerOptions) {
    if (!Number.isInteger(options.maxConcurrent) || options.maxConcurrent < 1) throw new RangeError('maxConcurrent must be >= 1')
    this.store = options.store
    this.executor = options.executor
    this.maxConcurrent = options.maxConcurrent
    this.leaseMs = options.leaseMs
    this.pollMs = options.pollMs
    this.jobTimeoutMs = options.jobTimeoutMs
    this.maxAttempts = options.maxAttempts
    this.defaultTimezone = options.defaultTimezone ?? 'Asia/Shanghai'
    this.onReady = options.onReady
    this.onError = options.onError
    this.onFailed = options.onFailed
    this.now = options.now ?? Date.now
  }

  start(): void {
    if (this.running) return
    this.running = true
    try { this.store.recoverExpiredLeases(this.now(), this.defaultTimezone) } catch (error) { this.onError?.(error) }
    for (let slot = 0; slot < this.maxConcurrent; slot += 1) {
      this.loops.push(this.loop(slot).catch((error) => { this.onError?.(error) }))
    }
  }

  /** Wake idle loops after a new job was enqueued. */
  wakeUp(): void {
    const wake = this.wake
    this.wake = undefined
    wake?.()
  }

  async stop(): Promise<void> {
    if (!this.running) return
    this.running = false
    this.wakeUp()
    for (const controller of this.active.values()) controller.abort()
    await Promise.allSettled(this.loops.splice(0))
  }

  private async idle(): Promise<void> {
    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (this.wake === finish) this.wake = undefined
        resolve()
      }
      const timer = setTimeout(finish, this.pollMs)
      timer.unref?.()
      this.wake = finish
    })
  }

  private async loop(slot: number): Promise<void> {
    await Promise.resolve()
    while (this.running) {
      try { this.store.recoverExpiredLeases(this.now(), this.defaultTimezone) } catch (error) { this.onError?.(error) }
      let job: JobRecord | undefined
      try {
        job = this.store.claimNextJob({
          owner: `slot-${slot}-${process.pid}-${newId('lease')}`,
          leaseMs: this.leaseMs,
          now: this.now(),
        })
      } catch (error) {
        this.onError?.(error)
      }
      if (!job) {
        await this.idle()
        continue
      }
      await this.execute(job)
    }
  }

  private async execute(initial: JobRecord): Promise<void> {
    const owner = initial.leaseOwner as string
    const controller = new AbortController()
    this.active.set(initial.id, controller)
    let currentProgress = initial.progress
    let currentStage = initial.stage
    let leaseLost = false
    const renew = () => {
      if (leaseLost || !this.running) return
      try {
        this.store.heartbeat(initial.id, owner, {
          now: this.now(), leaseMs: this.leaseMs, progress: currentProgress, stage: currentStage,
        })
      } catch (error) {
        leaseLost = true
        controller.abort(error)
      }
    }
    const interval = setInterval(renew, Math.max(250, Math.floor(this.leaseMs / 3)))
    interval.unref?.()
    const timeout = setTimeout(() => controller.abort(markRetryable(new Error('RENDER_TIMEOUT: job exceeded render.timeoutMs'), true)), this.jobTimeoutMs)
    timeout.unref?.()
    try {
      const result = await this.executor.run({
        job: initial,
        owner,
        signal: controller.signal,
        report: (update) => {
          if (update.percent !== undefined) currentProgress = Math.max(0, Math.min(100, update.percent))
          if (update.stage) currentStage = update.stage
          renew()
        },
      })
      if (leaseLost) throw new InvalidLeaseError()
      if (controller.signal.aborted) throw markRetryable(new Error('RENDER_ABORTED'), true)
      clearInterval(interval)
      clearTimeout(timeout)
      const ready = this.store.completeJob(initial.id, owner, {
        resultPath: result.resultPath,
        thumbnailPath: result.thumbnailPath ?? null,
        payloadPatch: result.payloadPatch,
        now: this.now(),
      })
      if (this.onReady) {
        try {
          await this.onReady(ready)
        } catch (error) {
          // Artifact exists and stays charged; delivery can be retried without rendering again.
          this.onError?.(error, ready)
        }
      }
    } catch (error) {
      clearInterval(interval)
      clearTimeout(timeout)
      if (leaseLost) return
      const retryable = Boolean((error as RetryableError | undefined)?.retryable) || controller.signal.aborted
      let failed: JobRecord | undefined
      try {
        failed = this.store.failJob(initial.id, {
          owner,
          now: this.now(),
          retryable,
          maxAttempts: this.maxAttempts,
          message: error instanceof Error ? error.message : String(error),
          retryMessage: error instanceof Error ? error.message : String(error),
          timezone: this.defaultTimezone,
        })
      } catch (storeError) {
        this.onError?.(storeError, initial)
      }
      this.onError?.(error, initial)
      if (failed?.status === 'failed' && this.onFailed) {
        try {
          await this.onFailed(failed, error)
        } catch (notifyError) {
          this.onError?.(notifyError, failed)
        }
      }
    } finally {
      clearInterval(interval)
      clearTimeout(timeout)
      this.active.delete(initial.id)
    }
  }
}
