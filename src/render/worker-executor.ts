/** Parent-side executor keeping up to maxConcurrent child render workers warm and reusable. */

import { fork, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Config, RuntimePaths } from '../config'
import type { ExecutionContext, ExecutionResult, JobExecutor, RetryableError } from '../core/scheduler'

interface WorkerReply {
  type: 'ready' | 'progress' | 'result' | 'error'
  id?: number
  percent?: number
  stage?: string
  result?: ExecutionResult
  error?: { message?: string; retryable?: boolean; code?: string }
}

interface WorkerSlot {
  child: ChildProcess
  current?: {
    requestId: number
    context: ExecutionContext
    resolve: (result: ExecutionResult) => void
    reject: (error: Error) => void
  }
  closing: boolean
}

export interface WorkerPoolExecutorOptions {
  config: Config
  paths: RuntimePaths
  maxWorkers?: number
  /** Override for tests or custom builds. */
  workerEntry?: string
  cwd?: string
  onLog?: (message: string) => void
}

export class WorkerPoolExecutor implements JobExecutor {
  private readonly slots: WorkerSlot[] = []
  private readonly waiters: Array<{ resolve: (slot: WorkerSlot) => void; reject: (error: Error) => void }> = []
  private nextRequestId = 1
  private disposed = false
  readonly workerEntry: string
  private readonly options: WorkerPoolExecutorOptions

  constructor(options: WorkerPoolExecutorOptions) {
    this.options = options
    this.workerEntry = options.workerEntry ?? path.join(__dirname, fs.existsSync(path.join(__dirname, 'worker-process.js')) ? 'worker-process.js' : 'worker-process.ts')
  }

  private spawnSlot(): WorkerSlot {
    const execArgv = this.workerEntry.endsWith('.ts') ? ['--import', 'tsx'] : []
    const child = fork(this.workerEntry, [], {
      cwd: this.options.cwd ?? path.resolve(__dirname, '..', '..'),
      execArgv,
      serialization: 'advanced',
      env: { ...process.env, NODE_ENV: process.env.NODE_ENV ?? 'production' },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    child.stderr?.setEncoding('utf8').on('data', chunk => this.options.onLog?.(String(chunk).slice(0, 1000)))
    const slot: WorkerSlot = { child, closing: false }
    this.slots.push(slot)
    child.on('message', (message: WorkerReply) => this.onMessage(slot, message))
    child.on('error', error => this.onExit(slot, error))
    child.on('exit', (code, signal) => this.onExit(slot, new Error(`render worker exited code=${code} signal=${signal}`)))
    return slot
  }

  private onMessage(slot: WorkerSlot, message: WorkerReply): void {
    if (!message || typeof message !== 'object') return
    const current = slot.current
    if (message.type === 'progress' && current && message.id === current.requestId) {
      current.context.report({ percent: Number(message.percent ?? 0), stage: String(message.stage ?? 'rendering') })
      return
    }
    if (message.type === 'result' && current && message.id === current.requestId && message.result) {
      slot.current = undefined
      current.resolve(message.result)
      this.queueNext()
      return
    }
    if (message.type === 'error' && current && message.id === current.requestId) {
      const error = new Error(message.error?.message || 'render worker failed') as RetryableError
      error.retryable = Boolean(message.error?.retryable)
      ;(error as Error & { code?: string }).code = message.error?.code
      slot.current = undefined
      current.reject(error)
      this.queueNext()
    }
  }

  private onExit(slot: WorkerSlot, reason: Error): void {
    const index = this.slots.indexOf(slot)
    if (index >= 0) this.slots.splice(index, 1)
    if (slot.current) {
      const current = slot.current
      slot.current = undefined
      const error = new Error(`RENDER_WORKER_CRASHED: ${reason.message}`) as RetryableError
      error.retryable = !slot.closing && !this.disposed
      current.reject(error)
    }
    if (!this.disposed) this.queueNext()
  }

  private async acquire(): Promise<WorkerSlot> {
    const idle = this.slots.find(slot => !slot.current && !slot.closing)
    if (idle) return idle
    const limit = this.options.maxWorkers ?? this.options.config.render.maxConcurrent
    if (this.slots.length < limit) return this.spawnSlot()
    return new Promise<WorkerSlot>((resolve, reject) => this.waiters.push({ resolve, reject }))
  }

  private queueNext(): void {
    while (this.waiters.length) {
      const next = this.waiters.shift()!
      const idle = this.slots.find(slot => !slot.current && !slot.closing)
      if (idle) { next.resolve(idle); continue }
      const limit = this.options.maxWorkers ?? this.options.config.render.maxConcurrent
      if (this.slots.length < limit) { next.resolve(this.spawnSlot()); continue }
      this.waiters.unshift(next)
      break
    }
  }

  async run(context: ExecutionContext): Promise<ExecutionResult> {
    if (this.disposed) throw new Error('RENDER_EXECUTOR_DISPOSED')
    const slot = await this.acquire()
    if (this.disposed) throw new Error('RENDER_EXECUTOR_DISPOSED')
    const requestId = this.nextRequestId++
    return new Promise<ExecutionResult>((resolve, reject) => {
      slot.current = { requestId, context, resolve, reject }
      const onAbort = () => {
        try { slot.child.send({ type: 'cancel', id: requestId }) } catch { /* worker already gone */ }
      }
      context.signal.addEventListener('abort', onAbort, { once: true })
      const finish = () => context.signal.removeEventListener('abort', onAbort)
      const origResolve = resolve
      const origReject = reject
      slot.current.resolve = (value) => { finish(); origResolve(value) }
      slot.current.reject = (error) => { finish(); origReject(error) }
      try {
        slot.child.send({
          type: 'run', id: requestId, job: { id: context.job.id, payload: context.job.payload },
          config: this.options.config, paths: this.options.paths,
        } satisfies Record<string, unknown>)
      } catch (error) {
        slot.current = undefined
        finish()
        reject(error instanceof Error ? error : new Error(String(error)))
        this.queueNext()
      }
    })
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    for (const waiter of this.waiters.splice(0)) waiter.reject(new Error('RENDER_EXECUTOR_DISPOSED'))
    await Promise.all(this.slots.map(async (slot) => {
      slot.closing = true
      try { slot.child.send({ type: 'shutdown' }) } catch { /* already gone */ }
      await new Promise<void>((resolve) => {
        if (slot.child.exitCode !== null) return resolve()
        const timer = setTimeout(() => { try { slot.child.kill('SIGKILL') } catch { /* ignore */ } resolve() }, 2000)
        timer.unref?.()
        slot.child.once('exit', () => { clearTimeout(timer); resolve() })
      })
    }))
    this.slots.splice(0)
  }
}
