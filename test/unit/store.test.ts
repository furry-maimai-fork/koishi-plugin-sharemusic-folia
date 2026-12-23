import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  dateKeyInTimeZone,
  FlowConflictError,
  InvalidLeaseError,
  QueueFullError,
  QuotaExceededError,
  StateStore,
  TooManyPendingError,
} from '../../src/core/store'

const T = Date.UTC(2026, 11, 22, 16, 30) // 2026-12-23 00:30 in Asia/Shanghai
const TZ = 'Asia/Shanghai'

function store(): StateStore {
  return new StateStore({ dbPath: ':memory:' })
}

function previewFlow(s: StateStore, suffix: string, scope = 'qq:group:g:user:u') {
  return s.createFlow({
    id: `flow-${suffix}`,
    scopeKey: scope,
    userKey: `u-${suffix}`,
    platform: 'qq',
    selfId: 'bot',
    channelId: 'g',
    userId: 'u',
    stage: 'preview',
    payload: { songId: 's1', style: 'tilt' },
    now: T,
    ttlMs: 60_000,
  })
}

function confirm(s: StateStore, flowId: string, version: number, scope = 'qq:group:g:user:u', patch: Partial<Parameters<StateStore['submitJob']>[0]> = {}) {
  return s.submitJob({
    flowId,
    expectedVersion: version,
    scopeKey: scope,
    now: T,
    dailyLimit: 3,
    timezone: TZ,
    perUserPending: 2,
    queueCapacity: 10,
    maxAttempts: 2,
    ...patch,
  })
}

test('quota day follows the configured IANA timezone', () => {
  assert.equal(dateKeyInTimeZone(T, 'Asia/Shanghai'), '2026-12-23')
  assert.equal(dateKeyInTimeZone(T, 'UTC'), '2026-12-22')
  assert.throws(() => dateKeyInTimeZone(T, 'Not/AZone'), RangeError)
})

test('flow CAS rejects stale, replayed and cross-user actions', () => {
  const s = store()
  const flow = s.createFlow({
    id: 'f1', scopeKey: 'scope-a', userKey: 'user-a', platform: 'qq', channelId: 'c', userId: 'u',
    stage: 'song', payload: { candidates: ['a', 'b'] }, now: T, ttlMs: 1000,
  })
  const next = s.transitionFlow({ flowId: flow.id, expectedVersion: 1, scopeKey: 'scope-a', stage: 'style', payloadPatch: { songId: 'a' }, now: T + 1 })
  assert.equal(next.version, 2)
  assert.equal(next.stage, 'style')
  assert.equal(next.payload.songId, 'a')
  assert.deepEqual(next.payload.candidates, ['a', 'b'])
  assert.throws(() => s.transitionFlow({ flowId: 'f1', expectedVersion: 1, scopeKey: 'scope-a', stage: 'preview', now: T + 2 }), FlowConflictError)
  assert.throws(() => s.transitionFlow({ flowId: 'f1', expectedVersion: 2, scopeKey: 'other-scope', stage: 'preview', now: T + 2 }), FlowConflictError)
  assert.equal(s.getFlow('f1')?.version, 2)
  assert.throws(() => s.transitionFlow({ flowId: 'f1', expectedVersion: 2, scopeKey: 'scope-a', stage: 'preview', now: T + 2000 }), FlowConflictError)
  s.close()
})

test('a new search expires the previous live flow in the same scope only', () => {
  const s = store()
  const a = s.createFlow({ id: 'a', scopeKey: 'sa', userKey: 'ua', platform: 'qq', channelId: 'c', userId: 'ua', stage: 'song', now: T })
  const b = s.createFlow({ id: 'b', scopeKey: 'sb', userKey: 'ub', platform: 'qq', channelId: 'c', userId: 'ub', stage: 'song', now: T })
  const a2 = s.createFlow({ id: 'a2', scopeKey: 'sa', userKey: 'ua', platform: 'qq', channelId: 'c', userId: 'ua', stage: 'song', now: T + 1 })
  assert.equal(s.getFlow(a.id)?.stage, 'expired')
  assert.equal(s.getFlow(a.id)?.version, 2)
  assert.equal(s.getFlow(b.id)?.stage, 'song')
  assert.equal(s.getActiveFlow('sa', T + 2)?.id, a2.id)
  s.close()
})

test('confirm deducts in the same transaction and retry is idempotent', () => {
  const s = store()
  const f = previewFlow(s, 'a')
  const first = confirm(s, f.id, 1)
  assert.equal(first.duplicate, false)
  assert.equal(first.charged, true)
  assert.equal(first.job.status, 'queued')
  assert.equal(first.job.charged, true)
  assert.equal(first.job.billingState, 'charged')
  assert.equal(s.getQuotaUsage('u-a', 3, T, TZ).used, 1)
  assert.equal(s.getFlow(f.id)?.stage, 'submitted')
  assert.equal(s.getFlow(f.id)?.version, 2)
  const again = confirm(s, f.id, 1)
  assert.equal(again.duplicate, true)
  assert.equal(again.job.id, first.job.id)
  assert.equal(s.getQuotaUsage('u-a', 3, T, TZ).used, 1)
  assert.equal(s.countJobsByStatus('queued'), 1)
  s.close()
})

test('daily quota, pending limit and queue capacity reject without charging', () => {
  const s = store()
  for (const suffix of ['1', '2']) {
    const f = previewFlow(s, suffix, `scope-${suffix}`)
    s.db.prepare('UPDATE flows SET user_key = ? WHERE id = ?').run('repeat-user', f.id)
    confirm(s, f.id, 1, `scope-${suffix}`, { dailyLimit: 2, perUserPending: 5, queueCapacity: 5 })
  }
  const third = previewFlow(s, '3', 'scope-3')
  s.db.prepare('UPDATE flows SET user_key = ? WHERE id = ?').run('repeat-user', third.id)
  assert.throws(() => confirm(s, third.id, 1, 'scope-3', { dailyLimit: 2, perUserPending: 5, queueCapacity: 5 }), QuotaExceededError)
  assert.equal(s.getFlow(third.id)?.stage, 'preview')
  assert.equal(s.getQuotaUsage('repeat-user', 2, T, TZ).used, 2)
  assert.equal(s.getQuotaUsage('u-3', 2, T, TZ).used, 0)
  assert.equal(s.countJobsByStatus('queued'), 2)

  const p1 = previewFlow(s, 'p1', 'scope-p1')
  confirm(s, p1.id, 1, 'scope-p1', { dailyLimit: 20, perUserPending: 1, queueCapacity: 20 })
  const p2 = previewFlow(s, 'p2', 'scope-p2', )
  // force the same owner key as p1 to exercise the per-user pending limit
  s.db.prepare('UPDATE flows SET user_key = ? WHERE id = ?').run('u-p1', p2.id)
  assert.throws(() => confirm(s, p2.id, 1, 'scope-p2', { dailyLimit: 20, perUserPending: 1, queueCapacity: 20 }), TooManyPendingError)
  assert.equal(s.getFlow(p2.id)?.stage, 'preview')
  assert.equal(s.getQuotaUsage('u-p1', 20, T, TZ).used, 1)

  const q = previewFlow(s, 'q', 'scope-q')
  assert.throws(() => confirm(s, q.id, 1, 'scope-q', { dailyLimit: 20, perUserPending: 5, queueCapacity: 2 }), QueueFullError)
  assert.equal(s.getQuotaUsage('u-q', 20, T, TZ).used, 0)
  s.close()
})

test('claim is FIFO across users, prefers idle users when concurrent, and enforces leases', () => {
  const s = store()
  for (const [id, user, scope] of [['a1', 'ua', 'sa'], ['b1', 'ub', 'sb'], ['a2', 'ua', 'sa2'], ['c1', 'uc', 'sc']] as const) {
    const f = previewFlow(s, id, scope)
    s.db.prepare('UPDATE flows SET user_key = ? WHERE id = ?').run(user, f.id)
    confirm(s, f.id, 1, scope, { dailyLimit: 20, perUserPending: 20, queueCapacity: 20 })
  }
  const j1 = s.claimNextJob({ owner: 'w1', leaseMs: 1000, now: T })
  assert.equal(j1?.userId, 'u')
  assert.equal(j1?.flowId, 'flow-a1')
  assert.equal(j1?.attempts, 1)
  // A still has an active running job, so B goes next instead of A's second queued request.
  const j2 = s.claimNextJob({ owner: 'w1', leaseMs: 1000, now: T + 1 })
  assert.equal(j2?.flowId, 'flow-b1')
  const j3 = s.claimNextJob({ owner: 'w1', leaseMs: 1000, now: T + 2 })
  assert.equal(j3?.flowId, 'flow-c1')
  const j4 = s.claimNextJob({ owner: 'w1', leaseMs: 1000, now: T + 3 })
  assert.equal(j4?.flowId, 'flow-a2')
  assert.equal(s.claimNextJob({ owner: 'w1', leaseMs: 1000, now: T + 4 }), undefined)
  assert.throws(() => s.heartbeat(j1!.id, 'intruder', { now: T + 5, leaseMs: 1000 }), InvalidLeaseError)
  s.heartbeat(j1!.id, 'w1', { now: T + 5, leaseMs: 1000, progress: 42.5, stage: 'rendering' })
  const progress = s.getProgress(j1!.id, T + 6)
  assert.equal(progress?.percent, 42.5)
  assert.equal(progress?.stage, 'rendering')
  s.close()
})

test('only a complete artifact settles a charge; failures refund exactly once', () => {
  const s = store()
  const good = previewFlow(s, 'good', 'sg')
  const { job: g } = confirm(s, good.id, 1, 'sg')
  assert.equal(s.getQuotaUsage('u-good', 10, T, TZ).used, 1)
  s.claimNextJob({ owner: 'w', leaseMs: 1000, now: T + 1 })
  s.heartbeat(g.id, 'w', { now: T + 2, leaseMs: 1000, progress: 100, stage: 'encoding' })
  const ready = s.completeJob(g.id, 'w', { resultPath: 'out.mp4', now: T + 3 })
  assert.equal(ready.status, 'ready')
  assert.equal(ready.billingState, 'settled')
  assert.equal(s.getQuotaUsage('u-good', 10, T, TZ).used, 1)
  assert.equal(s.failJob(g.id, { now: T + 4, owner: 'w', message: 'late failure' }).status, 'ready')
  assert.equal(s.getQuotaUsage('u-good', 10, T, TZ).used, 1)
  assert.equal(s.markJobDelivered(g.id, T + 5).status, 'delivered')
  assert.equal(s.getProgress(g.id, T + 6)?.percent, 100)

  const bad = previewFlow(s, 'bad', 'sbad')
  const { job: b } = confirm(s, bad.id, 1, 'sbad')
  s.claimNextJob({ owner: 'w2', leaseMs: 1000, now: T + 10 })
  const failed = s.failJob(b.id, { now: T + 11, owner: 'w2', message: 'encoder failed', retryable: false })
  assert.equal(failed.status, 'failed')
  assert.equal(failed.billingState, 'refunded')
  assert.equal(s.getQuotaUsage('u-bad', 10, T, TZ).used, 0)
  s.failJob(b.id, { now: T + 12, message: 'duplicate callback', retryable: false })
  assert.equal(s.getQuotaUsage('u-bad', 10, T, TZ).used, 0)
  s.close()
})

test('transient failures retry without refund, then terminal failure refunds; lost leases recover', () => {
  const s = store()
  const f = previewFlow(s, 'r', 'sr')
  const { job } = confirm(s, f.id, 1, 'sr', { maxAttempts: 2 })
  s.claimNextJob({ owner: 'w', leaseMs: 100, now: T + 1 })
  const retried = s.failJob(job.id, { now: T + 2, owner: 'w', retryable: true, retryMessage: 'timeout' })
  assert.equal(retried.status, 'queued')
  assert.equal(retried.attempts, 1)
  assert.equal(s.getQuotaUsage('u-r', 10, T, TZ).used, 1)
  const claimed = s.claimNextJob({ owner: 'w2', leaseMs: 100, now: T + 3 })
  assert.equal(claimed?.id, job.id)
  assert.equal(claimed?.attempts, 2)
  assert.equal(s.recoverExpiredLeases(T + 50), 0)
  assert.equal(s.recoverExpiredLeases(T + 200), 1)
  assert.equal(s.getJob(job.id)?.status, 'failed')
  assert.equal(s.getJob(job.id)?.billingState, 'refunded')
  assert.equal(s.getQuotaUsage('u-r', 10, T, TZ).used, 0)
  s.close()
})

test('a ready artifact that turns out to be a trial clip is invalidated and refunded exactly once', () => {
  const s = store()
  const f = previewFlow(s, 'trial', 'st')
  const { job } = confirm(s, f.id, 1, 'st')
  assert.equal(s.getQuotaUsage('u-trial', 10, T, TZ).used, 1)
  s.claimNextJob({ owner: 'w', leaseMs: 1000, now: T + 1 })
  s.heartbeat(job.id, 'w', { now: T + 2, leaseMs: 1000, progress: 100 })
  assert.equal(s.completeJob(job.id, 'w', { resultPath: 'trial.mp4', now: T + 3 }).status, 'ready')
  const rejected = s.invalidateReadyArtifact(job.id, '43.5s clip, full song ~164.8s', T + 4, TZ)
  assert.equal(rejected.status, 'failed')
  assert.equal(rejected.stage, 'failed_validation')
  assert.equal(rejected.billingState, 'refunded')
  assert.match(rejected.error ?? '', /43\.5s/)
  assert.equal(s.getQuotaUsage('u-trial', 10, T, TZ).used, 0)
  s.invalidateReadyArtifact(job.id, 'duplicate', T + 5, TZ)
  assert.equal(s.getQuotaUsage('u-trial', 10, T, TZ).used, 0)
  s.close()
})
