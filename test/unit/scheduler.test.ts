import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StateStore } from '../../src/core/store'
import { JobScheduler, markRetryable, type ExecutionContext, type ExecutionResult, type JobExecutor } from '../../src/core/scheduler'

const TZ = 'Asia/Shanghai'
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(predicate: () => boolean, timeout = 5000): Promise<void> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (predicate()) return
    await sleep(10)
  }
  throw new Error('waitFor timed out')
}

function addJob(s: StateStore, n: number): string {
  const flow = s.createFlow({
    id: `flow-${n}`, scopeKey: `scope-${n}`, userKey: `user-${n}`, platform: 'qq', channelId: 'c', userId: `u-${n}`,
    stage: 'preview', payload: { n }, now: Date.now(), ttlMs: 60000,
  })
  return s.submitJob({
    flowId: flow.id, expectedVersion: 1, scopeKey: flow.scopeKey, now: Date.now(), dailyLimit: 10,
    timezone: TZ, perUserPending: 3, queueCapacity: 10, maxAttempts: 2,
  }).job.id
}

test('scheduler claims, reports progress, completes and calls onReady once', async () => {
  const store = new StateStore({ dbPath: ':memory:' })
  const jobId = addJob(store, 1)
  const ready: string[] = []
  const executor: JobExecutor = {
    async run(ctx: ExecutionContext): Promise<ExecutionResult> {
      assert.equal(ctx.job.id, jobId)
      ctx.report({ percent: 25, stage: 'rendering' })
      assert.equal(store.getProgress(jobId, Date.now())?.percent, 25)
      assert.equal(store.getProgress(jobId, Date.now())?.stage, 'rendering')
      return { resultPath: 'artifact.mp4', payloadPatch: { durationMs: 1234 } }
    },
  }
  const scheduler = new JobScheduler({
    store, executor, maxConcurrent: 1, leaseMs: 5000, pollMs: 20, jobTimeoutMs: 5000, maxAttempts: 2,
    onReady: async job => { ready.push(job.id) },
  })
  scheduler.start()
  await waitFor(() => store.getJob(jobId)?.status === 'ready' && ready.length === 1)
  const job = store.getJob(jobId)!
  assert.equal(job.progress, 100)
  assert.equal(job.billingState, 'settled')
  assert.equal(job.payload.durationMs, 1234)
  assert.deepEqual(ready, [jobId])
  await scheduler.stop()
  store.close()
})

test('deterministic failure is not retried and automatically refunds the generation', async () => {
  const store = new StateStore({ dbPath: ':memory:' })
  const jobId = addJob(store, 1)
  const terminal: Array<{ id: string; status: string; billing: string; message: string }> = []
  const executor: JobExecutor = {
    async run() { throw markRetryable(new Error('invalid visualizer'), false) },
  }
  const scheduler = new JobScheduler({
    store, executor, maxConcurrent: 1, leaseMs: 5000, pollMs: 20, jobTimeoutMs: 5000, maxAttempts: 3,
    onFailed: (job, error) => { terminal.push({ id: job.id, status: job.status, billing: job.billingState, message: error instanceof Error ? error.message : String(error) }) },
  })
  scheduler.start()
  await waitFor(() => store.getJob(jobId)?.status === 'failed' && terminal.length === 1)
  const job = store.getJob(jobId)!
  assert.equal(job.attempts, 1)
  assert.equal(job.billingState, 'refunded')
  assert.equal(job.error, 'invalid visualizer')
  assert.deepEqual(terminal, [{ id: jobId, status: 'failed', billing: 'refunded', message: 'invalid visualizer' }])
  await sleep(40)
  assert.equal(terminal.length, 1, 'terminal failure notification is emitted once, never on polling ticks')
  assert.equal(store.getQuotaUsage(job.userKey, 10, Date.now(), TZ).used, 0)
  await scheduler.stop()
  store.close()
})

test('retryable first failure retries and a later success keeps the charge', async () => {
  const store = new StateStore({ dbPath: ':memory:' })
  const jobId = addJob(store, 1)
  let attempts = 0
  const terminal: string[] = []
  const executor: JobExecutor = {
    async run() {
      attempts += 1
      if (attempts === 1) throw markRetryable(new Error('temporary browser crash'), true)
      return { resultPath: 'ok.mp4' }
    },
  }
  const scheduler = new JobScheduler({
    store, executor, maxConcurrent: 1, leaseMs: 5000, pollMs: 20, jobTimeoutMs: 5000, maxAttempts: 2,
    onFailed: job => { terminal.push(job.id) },
  })
  scheduler.start()
  await waitFor(() => store.getJob(jobId)?.status === 'ready')
  const job = store.getJob(jobId)!
  assert.equal(job.attempts, 2)
  assert.equal(job.billingState, 'settled')
  assert.deepEqual(terminal, [], 'a retryable failure that later succeeds does not emit a failure notice')
  assert.equal(store.getQuotaUsage(job.userKey, 10, Date.now(), TZ).used, 1)
  await scheduler.stop()
  store.close()
})

test('maxConcurrent is honored dynamically by the number of worker loops', async () => {
  const store = new StateStore({ dbPath: ':memory:' })
  const jobs = [1, 2, 3].map(n => addJob(store, n))
  let active = 0
  let peak = 0
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const executor: JobExecutor = {
    async run() {
      active += 1
      peak = Math.max(peak, active)
      await gate
      active -= 1
      return { resultPath: 'ok.mp4' }
    },
  }
  const scheduler = new JobScheduler({ store, executor, maxConcurrent: 2, leaseMs: 5000, pollMs: 15, jobTimeoutMs: 5000, maxAttempts: 1 })
  scheduler.start()
  await waitFor(() => store.countJobsByStatus('running') === 2)
  assert.equal(peak, 2)
  assert.equal(store.countJobsByStatus('queued'), 1)
  release()
  await waitFor(() => jobs.every(id => store.getJob(id)?.status === 'ready'))
  assert.equal(peak, 2)
  await scheduler.stop()
  store.close()
})

test('a job paused at stop remains retryable and never refunds on graceful shutdown', async () => {
  const store = new StateStore({ dbPath: ':memory:' })
  const jobId = addJob(store, 1)
  const executor: JobExecutor = {
    run(ctx) {
      return new Promise((_, reject) => {
        ctx.signal.addEventListener('abort', () => reject(new Error('aborted')))
      })
    },
  }
  const scheduler = new JobScheduler({ store, executor, maxConcurrent: 1, leaseMs: 5000, pollMs: 20, jobTimeoutMs: 5000, maxAttempts: 2 })
  scheduler.start()
  await waitFor(() => store.getJob(jobId)?.status === 'running')
  await scheduler.stop()
  const job = store.getJob(jobId)!
  assert.equal(job.billingState, 'charged')
  assert.equal(store.getQuotaUsage(job.userKey, 10, Date.now(), TZ).used, 1)
  store.close()
})
