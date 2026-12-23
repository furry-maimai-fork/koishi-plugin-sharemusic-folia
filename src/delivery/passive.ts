/**
 * Serializable subset of a QQ inbound Koishi session that the qq-crack adapter uses for
 * passive replies (msg_id + monotonic msg_seq). We deliberately store no functions or tokens.
 */

export interface PassiveReplySession {
  platform: 'qq'
  selfId: string
  channelId: string
  guildId?: string
  userId: string
  isDirect: boolean
  messageId: string
  timestamp: number
  qq: { t: string; id?: string }
  /** Last allocated QQ reply sequence for this trigger message. */
  seq: number
}

const QQ_PASSIVE_WINDOW_MS = 60 * 60_000 - 2_000
const QQ_MESSAGE_EVENTS = new Set(['GROUP_MESSAGE_CREATE', 'GROUP_AT_MESSAGE_CREATE', 'C2C_MESSAGE_CREATE'])

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/** Capture a fresh passive-reply context from the user message that is invoking the bot now. */
export function capturePassiveReply(session: unknown, now = Date.now()): PassiveReplySession | null {
  if (!session || typeof session !== 'object') return null
  const s = session as Record<string, any>
  if (s.platform !== 'qq' || !nonEmpty(s.channelId) || !nonEmpty(s.userId) || !nonEmpty(s.selfId) || !nonEmpty(s.messageId)) return null
  const timestamp = Number(s.timestamp)
  if (!Number.isFinite(timestamp) || timestamp <= 0 || now - timestamp >= QQ_PASSIVE_WINDOW_MS) return null
  const raw = s.qq && typeof s.qq === 'object' ? s.qq : null
  const type = typeof raw?.t === 'string' ? raw.t : ''
  if (!QQ_MESSAGE_EVENTS.has(type)) return null
  const seq = Math.max(0, Math.trunc(Number(s.seq) || 0))
  return {
    platform: 'qq',
    selfId: s.selfId,
    channelId: s.channelId,
    ...(nonEmpty(s.guildId) ? { guildId: s.guildId } : {}),
    userId: s.userId,
    isDirect: s.isDirect === true,
    messageId: s.messageId,
    timestamp,
    qq: { t: type, ...(nonEmpty(raw?.id) ? { id: raw.id } : {}) },
    seq,
  }
}

/** Reserve the sequence the immediate confirmation reply will consume, so later replies start after it. */
export function afterImmediateConfirmation(session: unknown, snapshot: PassiveReplySession | null): PassiveReplySession | null {
  if (!snapshot) return null
  const live = Math.max(0, Math.trunc(Number((session as { seq?: unknown } | null)?.seq) || 0))
  return { ...snapshot, seq: Math.max(snapshot.seq, live) + 1 }
}

/** Whether this snapshot is still inside QQ's passive-reply window. */
export function passiveReplyUsable(snapshot: unknown, now = Date.now()): snapshot is PassiveReplySession {
  if (!snapshot || typeof snapshot !== 'object') return false
  const s = snapshot as Partial<PassiveReplySession>
  return s.platform === 'qq' && nonEmpty(s.messageId) && nonEmpty(s.channelId) && typeof s.timestamp === 'number'
    && now - s.timestamp < QQ_PASSIVE_WINDOW_MS && now - s.timestamp >= -5 * 60_000
    && typeof s.qq?.t === 'string' && QQ_MESSAGE_EVENTS.has(s.qq.t)
}

/** JSON-safe copy for persistence; seq may be updated after each adapter send attempt. */
export function clonePassiveReply(snapshot: PassiveReplySession): PassiveReplySession {
  return { ...snapshot, qq: { ...snapshot.qq } }
}

/**
 * qq-crack's MessageEncoder reads options.session.event.channel/guild and calls options.session.transform().
 * A plain JSON snapshot therefore crashes after upload; rebuild a real Koishi Session bound to the current bot,
 * then overlay only the persisted passive-reply fields. The returned object is mutable (adapter advances seq).
 */
export function revivePassiveReply(bot: any, snapshot: PassiveReplySession): any {
  const event: Record<string, any> = {
    type: 'message',
    platform: snapshot.platform,
    selfId: snapshot.selfId,
    timestamp: snapshot.timestamp,
    channel: { id: snapshot.channelId, type: snapshot.isDirect ? 1 : 0 },
    user: { id: snapshot.userId },
    message: { id: snapshot.messageId, elements: [] },
    ...(snapshot.guildId ? { guild: { id: snapshot.guildId } } : {}),
  }
  const session = bot.session(event)
  // qq-crack's replyFields reads session.qq.t (and optionally the raw event id). These were the
  // fields installed by setInternal(platform,input) on the original inbound Session.
  session.qq = { ...snapshot.qq }
  session.seq = snapshot.seq
  return session
}
