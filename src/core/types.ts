/** Shared state-machine and job types; no Koishi or renderer implementation lives here. */

export type MusicSource = 'netease' | 'qq' | 'kugou'

export type FlowStage =
  | 'song'
  | 'download'
  | 'style'
  | 'preview_rendering'
  | 'preview'
  | 'submitted'
  | 'expired'

export type JobStatus = 'queued' | 'running' | 'ready' | 'delivered' | 'failed' | 'canceled'

export type BillingState = 'none' | 'charged' | 'settled' | 'refunded'

export interface FlowRecord {
  id: string
  scopeKey: string
  userKey: string
  platform: string
  selfId: string | null
  channelId: string
  userId: string
  version: number
  stage: FlowStage
  payload: Record<string, unknown>
  cardMessageId: string | null
  createdAt: number
  updatedAt: number
  expiresAt: number
}

export interface JobRecord {
  id: string
  flowId: string | null
  userKey: string
  scopeKey: string
  platform: string
  selfId: string | null
  channelId: string
  userId: string
  status: JobStatus
  stage: string
  progress: number
  payload: Record<string, unknown>
  resultPath: string | null
  thumbnailPath: string | null
  error: string | null
  attempts: number
  maxAttempts: number
  leaseOwner: string | null
  leaseExpiresAt: number | null
  charged: boolean
  billingState: BillingState
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  updatedAt: number
  deliveredAt: number | null
}

export interface SubmitJobInput {
  flowId: string
  expectedVersion: number
  scopeKey: string
  now: number
  dailyLimit: number
  timezone: string
  perUserPending: number
  queueCapacity: number
  bypassQuota?: boolean
  maxAttempts: number
  /** Positive = free trial clip length in seconds (no quota checks, no ledger charge). */
  trialSeconds?: number
  payloadPatch?: Record<string, unknown>
  jobId?: string
}

export interface SubmitJobResult {
  job: JobRecord
  duplicate: boolean
  charged: boolean
}

export interface QuotaUsage {
  used: number
  limit: number
  remaining: number
  day: string
}

export interface JobProgress {
  jobId: string
  status: JobStatus
  stage: string
  percent: number
  queuedPosition?: number
  error?: string | null
}

export const TERMINAL_FLOW_STAGES: ReadonlySet<FlowStage> = new Set(['submitted', 'expired'])
export const TERMINAL_JOB_STATUSES: ReadonlySet<JobStatus> = new Set(['delivered', 'failed', 'canceled'])
