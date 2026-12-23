/** SQLite WAL durable state for selection flows, generation jobs, leases and the quota ledger. */

import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  BillingState,
  FlowRecord,
  FlowStage,
  JobProgress,
  JobRecord,
  JobStatus,
  QuotaUsage,
  SubmitJobInput,
  SubmitJobResult,
} from './types'
import { TERMINAL_FLOW_STAGES, TERMINAL_JOB_STATUSES } from './types'

export class StoreError extends Error {
  constructor(public readonly code: string, message?: string) {
    super(message ?? code)
    this.name = 'StoreError'
  }
}

export class FlowConflictError extends StoreError {
  constructor(message = 'selection is stale, expired, or belongs to another user') {
    super('FLOW_CONFLICT', message)
    this.name = 'FlowConflictError'
  }
}

export class QuotaExceededError extends StoreError {
  constructor(message = 'daily generation quota exceeded') {
    super('QUOTA_EXCEEDED', message)
    this.name = 'QuotaExceededError'
  }
}

export class QueueFullError extends StoreError {
  constructor(message = 'render queue is full') {
    super('QUEUE_FULL', message)
    this.name = 'QueueFullError'
  }
}

export class TooManyPendingError extends StoreError {
  constructor(message = 'too many queued or running jobs for this user') {
    super('TOO_MANY_PENDING', message)
    this.name = 'TooManyPendingError'
  }
}

export class InvalidLeaseError extends StoreError {
  constructor(message = 'job lease is missing, stale or owned by another worker') {
    super('INVALID_LEASE', message)
    this.name = 'InvalidLeaseError'
  }
}

type Row = Record<string, unknown>

const nowIso = (now: number) => new Date(now).toISOString()

/** Calendar date `YYYY-MM-DD` in an IANA timezone; invalid timezones throw RangeError. */
export function dateKeyInTimeZone(now: number, timezone: string): string {
  if (typeof timezone !== 'string' || !timezone.trim()) throw new RangeError('timezone is required')
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now))
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value
  return `${read('year')}-${read('month')}-${read('day')}`
}

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`
}

function parseJson(value: unknown, fallback: Record<string, unknown>): Record<string, unknown> {
  if (typeof value !== 'string' || !value) return fallback
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : fallback
  } catch {
    return fallback
  }
}

function toFlow(row: Row): FlowRecord {
  return {
    id: String(row.id),
    scopeKey: String(row.scope_key),
    userKey: String(row.user_key),
    platform: String(row.platform),
    selfId: row.self_id == null ? null : String(row.self_id),
    channelId: String(row.channel_id),
    userId: String(row.user_id),
    version: Number(row.version),
    stage: String(row.stage) as FlowStage,
    payload: parseJson(row.payload, {}),
    cardMessageId: row.card_message_id == null ? null : String(row.card_message_id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    expiresAt: Number(row.expires_at),
  }
}

function toJob(row: Row): JobRecord {
  return {
    id: String(row.id),
    flowId: row.flow_id == null ? null : String(row.flow_id),
    userKey: String(row.user_key),
    scopeKey: String(row.scope_key),
    platform: String(row.platform),
    selfId: row.self_id == null ? null : String(row.self_id),
    channelId: String(row.channel_id),
    userId: String(row.user_id),
    status: String(row.status) as JobStatus,
    stage: String(row.stage),
    progress: Number(row.progress),
    payload: parseJson(row.payload, {}),
    resultPath: row.result_path == null ? null : String(row.result_path),
    thumbnailPath: row.thumbnail_path == null ? null : String(row.thumbnail_path),
    error: row.error == null ? null : String(row.error),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    leaseOwner: row.lease_owner == null ? null : String(row.lease_owner),
    leaseExpiresAt: row.lease_expires_at == null ? null : Number(row.lease_expires_at),
    charged: Number(row.charged) === 1,
    billingState: String(row.billing_state) as BillingState,
    createdAt: Number(row.created_at),
    startedAt: row.started_at == null ? null : Number(row.started_at),
    finishedAt: row.finished_at == null ? null : Number(row.finished_at),
    updatedAt: Number(row.updated_at),
    deliveredAt: row.delivered_at == null ? null : Number(row.delivered_at),
  }
}

export interface CreateFlowInput {
  id?: string
  scopeKey: string
  userKey: string
  platform: string
  selfId?: string | null
  channelId: string
  userId: string
  stage: FlowStage
  payload?: Record<string, unknown>
  now: number
  ttlMs?: number
}

export interface FlowTransitionInput {
  flowId: string
  expectedVersion: number
  scopeKey: string
  stage?: FlowStage
  payloadPatch?: Record<string, unknown>
  cardMessageId?: string | null
  now: number
  ttlMs?: number
}

export interface ClaimOptions {
  owner: string
  leaseMs: number
  now: number
}

export interface JobFailureOptions {
  retryable?: boolean
  now: number
  maxAttempts?: number
  message?: string
  retryMessage?: string
  timezone?: string
}

export interface StoreOptions {
  /** `:memory:` is accepted for tests. */
  dbPath: string
}

/** Single-writer synchronous store. All public state changes are one SQLite transaction. */
export class StateStore {
  readonly db: DatabaseSync
  private closed = false

  constructor(options: StoreOptions) {
    if (options.dbPath !== ':memory:') mkdirSync(path.dirname(options.dbPath), { recursive: true })
    this.db = new DatabaseSync(options.dbPath)
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('PRAGMA foreign_keys = ON')
    if (options.dbPath !== ':memory:') this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA synchronous = NORMAL')
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS flows (
        id TEXT PRIMARY KEY,
        scope_key TEXT NOT NULL,
        user_key TEXT NOT NULL,
        platform TEXT NOT NULL,
        self_id TEXT,
        channel_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        stage TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        card_message_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_flows_scope_updated ON flows(scope_key, updated_at DESC);
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        flow_id TEXT UNIQUE,
        user_key TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        platform TEXT NOT NULL,
        self_id TEXT,
        channel_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        status TEXT NOT NULL,
        stage TEXT NOT NULL DEFAULT 'queued',
        progress REAL NOT NULL DEFAULT 0,
        payload TEXT NOT NULL,
        result_path TEXT,
        thumbnail_path TEXT,
        error TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 2,
        lease_owner TEXT,
        lease_expires_at INTEGER,
        charged INTEGER NOT NULL DEFAULT 0,
        billing_state TEXT NOT NULL DEFAULT 'none',
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER,
        updated_at INTEGER NOT NULL,
        delivered_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs(status, created_at, id);
      CREATE INDEX IF NOT EXISTS idx_jobs_user_status ON jobs(user_key, status);
      CREATE TABLE IF NOT EXISTS quota_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_key TEXT NOT NULL,
        day TEXT NOT NULL,
        delta INTEGER NOT NULL,
        job_id TEXT,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(job_id, reason)
      );
      CREATE INDEX IF NOT EXISTS idx_ledger_user_day ON quota_ledger(user_key, day);
    `)
  }

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* original error wins */ }
      throw error
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  /** Complete JSON-safe state for persistence in a host-provided database (Koishi ctx.database). */
  exportState(): { version: 1; flows: Row[]; jobs: Row[]; ledger: Row[] } {
    return {
      version: 1,
      flows: this.db.prepare('SELECT * FROM flows ORDER BY rowid').all() as Row[],
      jobs: this.db.prepare('SELECT * FROM jobs ORDER BY rowid').all() as Row[],
      ledger: this.db.prepare('SELECT * FROM quota_ledger ORDER BY id').all() as Row[],
    }
  }

  /** Restore a snapshot into this (normally fresh :memory:) store. Existing rows are replaced. */
  restoreState(snapshot: { version?: unknown; flows?: Row[]; jobs?: Row[]; ledger?: Row[] } | null | undefined): void {
    if (!snapshot || snapshot.version !== 1) return
    this.tx(() => {
      this.db.exec('DELETE FROM quota_ledger; DELETE FROM jobs; DELETE FROM flows;')
      for (const [table, rows] of [['flows', snapshot.flows], ['jobs', snapshot.jobs], ['quota_ledger', snapshot.ledger]] as const) {
        if (!Array.isArray(rows)) continue
        for (const row of rows) {
          const columns = Object.keys(row)
          if (!columns.length) continue
          const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
          this.db.prepare(sql).run(...columns.map(column => row[column] as any))
        }
      }
    })
  }

  /** Expire active flows lazily. Returns number changed. */
  expireFlows(now: number): number {
    const result = this.db.prepare(`
      UPDATE flows SET stage = 'expired', updated_at = ?, version = version + 1
      WHERE expires_at <= ? AND stage NOT IN ('submitted', 'expired')
    `).run(now, now)
    return Number(result.changes)
  }

  createFlow(input: CreateFlowInput): FlowRecord {
    const id = input.id ?? newId('flow')
    const ttl = input.ttlMs ?? 15 * 60_000
    if (!Number.isFinite(ttl) || ttl <= 0) throw new RangeError('flow ttl must be positive')
    const record: FlowRecord = {
      id,
      scopeKey: input.scopeKey,
      userKey: input.userKey,
      platform: input.platform,
      selfId: input.selfId ?? null,
      channelId: input.channelId,
      userId: input.userId,
      version: 1,
      stage: input.stage,
      payload: input.payload ?? {},
      cardMessageId: null,
      createdAt: input.now,
      updatedAt: input.now,
      expiresAt: input.now + ttl,
    }
    this.tx(() => {
      // Only one live selection per user+conversation. Starting a new search ends the old flow.
      this.db.prepare(`
        UPDATE flows SET stage = 'expired', updated_at = ?, version = version + 1
        WHERE scope_key = ? AND stage NOT IN ('submitted', 'expired')
      `).run(input.now, input.scopeKey)
      this.db.prepare(`
        INSERT INTO flows (id, scope_key, user_key, platform, self_id, channel_id, user_id, version, stage, payload,
          card_message_id, created_at, updated_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, record.scopeKey, record.userKey, record.platform, record.selfId, record.channelId, record.userId,
        record.version, record.stage, JSON.stringify(record.payload), null, record.createdAt, record.updatedAt, record.expiresAt)
    })
    return record
  }

  getFlow(flowId: string): FlowRecord | undefined {
    const row = this.db.prepare('SELECT * FROM flows WHERE id = ?').get(flowId) as Row | undefined
    return row ? toFlow(row) : undefined
  }

  getActiveFlow(scopeKey: string, now: number): FlowRecord | undefined {
    this.expireFlows(now)
    const row = this.db.prepare(`
      SELECT * FROM flows WHERE scope_key = ? AND stage NOT IN ('submitted', 'expired') AND expires_at > ?
      ORDER BY updated_at DESC, created_at DESC LIMIT 1
    `).get(scopeKey, now) as Row | undefined
    return row ? toFlow(row) : undefined
  }

  /** Compare-and-set a flow version. A stale/replayed button never advances state. */
  transitionFlow(input: FlowTransitionInput): FlowRecord {
    return this.tx(() => {
      const current = this.getFlow(input.flowId)
      if (!current || current.scopeKey !== input.scopeKey || current.version !== input.expectedVersion
        || current.expiresAt <= input.now || TERMINAL_FLOW_STAGES.has(current.stage)) {
        throw new FlowConflictError()
      }
      const nextStage = input.stage ?? current.stage
      const nextPayload = { ...current.payload, ...(input.payloadPatch ?? {}) }
      const nextCardId = input.cardMessageId === undefined ? current.cardMessageId : input.cardMessageId
      const expiresAt = input.ttlMs ? input.now + input.ttlMs : current.expiresAt
      const result = this.db.prepare(`
        UPDATE flows SET version = version + 1, stage = ?, payload = ?, card_message_id = ?, updated_at = ?, expires_at = ?
        WHERE id = ? AND version = ? AND scope_key = ?
      `).run(nextStage, JSON.stringify(nextPayload), nextCardId, input.now, expiresAt, input.flowId, input.expectedVersion, input.scopeKey)
      if (Number(result.changes) !== 1) throw new FlowConflictError()
      const next = this.getFlow(input.flowId)
      if (!next) throw new FlowConflictError()
      return next
    })
  }

  /** Re-read the flow after an asynchronous preview step; still guarded by its capture token. */
  completeFlowStage(input: {
    flowId: string
    expectedVersion: number
    scopeKey: string
    expectedStage: FlowStage
    nextStage: FlowStage
    payloadPatch?: Record<string, unknown>
    now: number
    ttlMs?: number
  }): FlowRecord {
    const current = this.getFlow(input.flowId)
    if (!current || current.version !== input.expectedVersion || current.scopeKey !== input.scopeKey
      || current.stage !== input.expectedStage) throw new FlowConflictError('flow changed while an async step was pending')
    return this.transitionFlow({
      flowId: input.flowId,
      expectedVersion: input.expectedVersion,
      scopeKey: input.scopeKey,
      stage: input.nextStage,
      payloadPatch: input.payloadPatch,
      now: input.now,
      ttlMs: input.ttlMs,
    })
  }

  setFlowCard(flowId: string, cardMessageId: string | null, now: number): void {
    this.db.prepare('UPDATE flows SET card_message_id = ?, updated_at = ? WHERE id = ?').run(cardMessageId, now, flowId)
  }

  private quotaUsed(userKey: string, day: string): number {
    const row = this.db.prepare('SELECT COALESCE(SUM(delta), 0) AS used FROM quota_ledger WHERE user_key = ? AND day = ?')
      .get(userKey, day) as Row
    return Number(row.used ?? 0)
  }

  getQuotaUsage(userKey: string, limit: number, now: number, timezone: string): QuotaUsage {
    const day = dateKeyInTimeZone(now, timezone)
    const used = this.quotaUsed(userKey, day)
    return { used, limit, remaining: Math.max(0, limit - used), day }
  }

  /**
   * Confirm a preview: in one transaction check CAS, quota, per-user pending limit and queue capacity,
   * deduct one generation and insert a queued job. Repeating an already accepted confirmation returns
   * the original job without charging again.
   */
  submitJob(input: SubmitJobInput): SubmitJobResult {
    return this.tx(() => {
      const flow = this.getFlow(input.flowId)
      if (!flow || flow.scopeKey !== input.scopeKey) throw new FlowConflictError()
      const existing = this.db.prepare('SELECT * FROM jobs WHERE flow_id = ?').get(input.flowId) as Row | undefined
      if (existing) return { job: toJob(existing), duplicate: true, charged: false }
      if (flow.version !== input.expectedVersion || flow.expiresAt <= input.now || flow.stage !== 'preview') {
        throw new FlowConflictError('confirmation is stale or preview is not ready')
      }
      const trialSeconds = Number.isFinite(Number(input.trialSeconds)) && Number(input.trialSeconds) > 0
        ? Math.min(30, Number(input.trialSeconds)) : 0
      const isTrial = trialSeconds > 0
      if (!Number.isInteger(input.dailyLimit) || input.dailyLimit < 0) throw new RangeError('invalid daily limit')
      const day = dateKeyInTimeZone(input.now, input.timezone)
      const used = this.quotaUsed(flow.userKey, day)
      if (!isTrial && !input.bypassQuota && used >= input.dailyLimit) throw new QuotaExceededError()
      const pendingRow = this.db.prepare(`
        SELECT COUNT(*) AS count FROM jobs WHERE user_key = ? AND status IN ('queued', 'running')
      `).get(flow.userKey) as Row
      if (Number(pendingRow.count) >= input.perUserPending) throw new TooManyPendingError()
      const queueRow = this.db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE status = 'queued'").get() as Row
      if (Number(queueRow.count) >= input.queueCapacity) throw new QueueFullError()

      const jobId = input.jobId ?? newId('job')
      const payload = { ...flow.payload, ...(input.payloadPatch ?? {}), ...(isTrial ? { trialSeconds } : {}) }
      this.db.prepare(`
        INSERT INTO jobs (id, flow_id, user_key, scope_key, platform, self_id, channel_id, user_id, status, stage, progress,
          payload, attempts, max_attempts, charged, billing_state, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'queued', 0, ?, 0, ?, ?, ?, ?, ?)
      `).run(jobId, flow.id, flow.userKey, flow.scopeKey, flow.platform, flow.selfId, flow.channelId, flow.userId,
        JSON.stringify(payload), input.maxAttempts, isTrial ? 0 : 1, isTrial ? 'none' : 'charged', input.now, input.now)
      if (!isTrial) {
        this.db.prepare("INSERT INTO quota_ledger (user_key, day, delta, job_id, reason, created_at) VALUES (?, ?, 1, ?, 'confirm', ?)")
          .run(flow.userKey, day, jobId, input.now)
      }
      this.db.prepare("UPDATE flows SET stage = 'submitted', version = version + 1, payload = ?, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(payload), input.now, flow.id)
      const job = this.getJob(jobId)
      if (!job) throw new StoreError('JOB_INSERT_FAILED')
      return { job, duplicate: false, charged: !isTrial }
    })
  }

  getJob(jobId: string): JobRecord | undefined {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as Row | undefined
    return row ? toJob(row) : undefined
  }

  /** Merge top-level fields into an existing job payload (used for passive-reply context/sequence). */
  updateJobPayload(jobId: string, patch: Record<string, unknown>, now = Date.now()): JobRecord {
    return this.tx(() => {
      const current = this.getJob(jobId)
      if (!current) throw new StoreError('JOB_NOT_FOUND')
      const payload = { ...current.payload, ...patch }
      this.db.prepare('UPDATE jobs SET payload = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(payload), now, jobId)
      return this.getJob(jobId) as JobRecord
    })
  }

  getJobByFlow(flowId: string): JobRecord | undefined {
    const row = this.db.prepare('SELECT * FROM jobs WHERE flow_id = ?').get(flowId) as Row | undefined
    return row ? toJob(row) : undefined
  }

  listQueuedJobs(): JobRecord[] {
    return (this.db.prepare("SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at, rowid").all() as Row[]).map(toJob)
  }

  listJobsByStatus(status: JobStatus, limit = 100): JobRecord[] {
    return (this.db.prepare('SELECT * FROM jobs WHERE status = ? ORDER BY created_at, rowid LIMIT ?').all(status, limit) as Row[]).map(toJob)
  }

  listJobsForUser(userKey: string, limit = 10): JobRecord[] {
    return (this.db.prepare('SELECT * FROM jobs WHERE user_key = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(userKey, limit) as Row[]).map(toJob)
  }

  /** Claim one queued job using least-active-user first, then FIFO. The lease prevents duplicate workers. */
  claimNextJob(options: ClaimOptions): JobRecord | undefined {
    return this.tx(() => {
      const row = this.db.prepare(`
        SELECT j.* FROM jobs j
        WHERE j.status = 'queued'
        ORDER BY (SELECT COUNT(*) FROM jobs r WHERE r.user_key = j.user_key AND r.status = 'running') ASC,
          j.created_at ASC, j.rowid ASC
        LIMIT 1
      `).get() as Row | undefined
      if (!row) return undefined
      const job = toJob(row)
      const result = this.db.prepare(`
        UPDATE jobs SET status = 'running', stage = 'starting', progress = 0, attempts = attempts + 1,
          lease_owner = ?, lease_expires_at = ?, started_at = COALESCE(started_at, ?), updated_at = ?, error = NULL
        WHERE id = ? AND status = 'queued'
      `).run(options.owner, options.now + options.leaseMs, options.now, options.now, job.id)
      if (Number(result.changes) !== 1) return undefined
      return this.getJob(job.id)
    })
  }

  /** Renew a running job's lease and persist throttled stage/frame progress. */
  heartbeat(jobId: string, owner: string, update: { now: number; leaseMs: number; progress?: number; stage?: string }): void {
    const current = this.getJob(jobId)
    if (!current || current.status !== 'running' || current.leaseOwner !== owner) throw new InvalidLeaseError()
    const progress = update.progress === undefined ? current.progress : Math.max(0, Math.min(100, update.progress))
    const result = this.db.prepare(`
      UPDATE jobs SET progress = ?, stage = COALESCE(?, stage), lease_expires_at = ?, updated_at = ?
      WHERE id = ? AND status = 'running' AND lease_owner = ?
    `).run(progress, update.stage ?? null, update.now + update.leaseMs, update.now, jobId, owner)
    if (Number(result.changes) !== 1) throw new InvalidLeaseError()
  }

  /** Mark a fully rendered and encoded artifact ready. Only this path keeps the charged generation. */
  completeJob(jobId: string, owner: string, result: { resultPath: string; thumbnailPath?: string | null; now: number; payloadPatch?: Record<string, unknown> }): JobRecord {
    return this.tx(() => {
      const job = this.getJob(jobId)
      if (!job || job.status !== 'running' || job.leaseOwner !== owner) throw new InvalidLeaseError()
      const payload = { ...job.payload, ...(result.payloadPatch ?? {}) }
      const update = this.db.prepare(`
        UPDATE jobs SET status = 'ready', stage = 'ready', progress = 100, result_path = ?, thumbnail_path = ?,
          payload = ?, error = NULL, billing_state = CASE WHEN charged = 1 THEN 'settled' ELSE 'none' END, finished_at = ?, updated_at = ?,
          lease_owner = NULL, lease_expires_at = NULL
        WHERE id = ? AND status = 'running' AND lease_owner = ?
      `).run(result.resultPath, result.thumbnailPath ?? job.thumbnailPath, JSON.stringify(payload), result.now, result.now, jobId, owner)
      if (Number(update.changes) !== 1) throw new InvalidLeaseError()
      const done = this.getJob(jobId)
      if (!done) throw new StoreError('JOB_MISSING')
      return done
    })
  }

  private failJobInTransaction(jobId: string, options: JobFailureOptions): JobRecord {
    const job = this.getJob(jobId)
    if (!job) throw new StoreError('JOB_NOT_FOUND')
    if (TERMINAL_JOB_STATUSES.has(job.status) || job.status === 'ready') return job
    const maxAttempts = options.maxAttempts ?? job.maxAttempts
    if (options.retryable && job.attempts < maxAttempts && job.status === 'running') {
      this.db.prepare(`
        UPDATE jobs SET status = 'queued', stage = 'retry_wait', progress = 0, error = ?, lease_owner = NULL,
          lease_expires_at = NULL, updated_at = ?
        WHERE id = ?
      `).run(options.retryMessage ?? 'transient worker failure', options.now, jobId)
      return this.getJob(jobId) as JobRecord
    }
    const refund = job.charged && job.billingState !== 'refunded'
    this.db.prepare(`
      UPDATE jobs SET status = 'failed', stage = 'failed', error = ?, billing_state = ?, finished_at = ?, updated_at = ?,
        lease_owner = NULL, lease_expires_at = NULL
      WHERE id = ?
    `).run(options.message ?? 'generation failed', refund ? 'refunded' : job.billingState, options.now, options.now, jobId)
    if (refund) {
      const day = dateKeyInTimeZone(job.createdAt, options.timezone ?? 'Asia/Shanghai')
      this.db.prepare(`
        INSERT OR IGNORE INTO quota_ledger (user_key, day, delta, job_id, reason, created_at)
        VALUES (?, ?, -1, ?, 'failure_refund', ?)
      `).run(job.userKey, day, jobId, options.now)
    }
    return this.getJob(jobId) as JobRecord
  }

  /** Fail a leased job; transient failures may be requeued. Terminal failure refunds its reserved generation. */
  failJob(jobId: string, options: JobFailureOptions & { owner?: string }): JobRecord {
    return this.tx(() => {
      const job = this.getJob(jobId)
      if (!job) throw new StoreError('JOB_NOT_FOUND')
      if (options.owner && job.status === 'running' && job.leaseOwner !== options.owner) throw new InvalidLeaseError()
      return this.failJobInTransaction(jobId, options)
    })
  }

  /**
   * A fully rendered artifact failed final validation (for example a 43s trial clip was
   * encoded instead of the 164s song). It must not be retried/delivered; settle as failed
   * and idempotently refund the reserved generation.
   */
  invalidateReadyArtifact(jobId: string, reason: string, now: number, timezone = 'Asia/Shanghai'): JobRecord {
    return this.tx(() => {
      const job = this.getJob(jobId)
      if (!job) throw new StoreError('JOB_NOT_FOUND')
      if (job.status !== 'ready') return job
      const refund = job.charged && job.billingState !== 'refunded'
      this.db.prepare(`
        UPDATE jobs SET status = 'failed', stage = 'failed_validation', error = ?, billing_state = ?,
          finished_at = ?, updated_at = ?, lease_owner = NULL, lease_expires_at = NULL
        WHERE id = ? AND status = 'ready'
      `).run(reason, refund ? 'refunded' : job.billingState, now, now, jobId)
      if (refund) {
        const day = dateKeyInTimeZone(job.createdAt, timezone)
        this.db.prepare(`
          INSERT OR IGNORE INTO quota_ledger (user_key, day, delta, job_id, reason, created_at)
          VALUES (?, ?, -1, ?, 'artifact_validation_refund', ?)
        `).run(job.userKey, day, jobId, now)
      }
      return this.getJob(jobId) as JobRecord
    })
  }

  /** Recover jobs abandoned by a crashed/stopped worker. Expired leases retry, then fail+refund. */
  recoverExpiredLeases(now: number, timezone = 'Asia/Shanghai'): number {
    return this.tx(() => {
      const stale = this.db.prepare(`
        SELECT * FROM jobs WHERE status = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
      `).all(now) as Row[]
      for (const row of stale) {
        const job = toJob(row)
        this.failJobInTransaction(job.id, {
          now,
          timezone,
          retryable: job.attempts < job.maxAttempts,
          message: 'render worker lease expired',
        })
      }
      return stale.length
    })
  }

  markJobDelivered(jobId: string, now: number): JobRecord {
    return this.tx(() => {
      const job = this.getJob(jobId)
      if (!job) throw new StoreError('JOB_NOT_FOUND')
      if (job.status === 'delivered') return job
      if (job.status !== 'ready') throw new StoreError('JOB_NOT_READY')
      this.db.prepare("UPDATE jobs SET status = 'delivered', stage = 'delivered', delivered_at = ?, updated_at = ? WHERE id = ?")
        .run(now, now, jobId)
      return this.getJob(jobId) as JobRecord
    })
  }

  /** Percent-first manual progress view. Only the owner can see their job through the bot layer. */
  getProgress(jobId: string, now: number): JobProgress | undefined {
    const job = this.getJob(jobId)
    if (!job) return undefined
    let queuedPosition: number | undefined
    if (job.status === 'queued') {
      const row = this.db.prepare(`
        SELECT COUNT(*) AS count FROM jobs WHERE status = 'queued'
          AND (created_at < ? OR (created_at = ? AND rowid < (SELECT rowid FROM jobs WHERE id = ?)))
      `).get(job.createdAt, job.createdAt, job.id) as Row
      queuedPosition = Number(row.count) + 1
    }
    return {
      jobId: job.id,
      status: job.status,
      stage: job.stage,
      percent: job.status === 'ready' || job.status === 'delivered' ? 100 : Math.max(0, Math.min(100, job.progress)),
      queuedPosition,
      error: job.error,
    }
  }

  countJobsByStatus(status: JobStatus): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM jobs WHERE status = ?').get(status) as Row
    return Number(row.count)
  }
}
