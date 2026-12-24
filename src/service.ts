/** QQ-facing orchestration: search → style → real single-frame preview → confirm (one charge) → queue. */

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { h } from 'koishi'
import type { Config, RuntimePaths } from './config'
import { renderSongCard, type SongCardInput } from './card'
import type { MusicClient, LyricDocument, ResolvedAudio, Song } from './music'
import { InstrumentalError, MusicError, TrialOnlyError } from './music'
import type { ThemeLookup, ThemeSnapshot, ThemeBranch } from './theme'
import { getThemeForMode } from './theme'
import { createDefaultThemeSnapshot } from './theme/defaults'
import {
  backCommand,
  confirmCommand,
  choosePreviewTime,
  chooseTrialWindow,
  downloadCommand,
  downloadFileCommand,
  hasRenderableLyricText,
  optionCommand,
  playCommand,
  parseSearchInput,
  scopeKeyOf,
  trialCommand,
  timelineCommand,
  parseTimelineRange,
  userKeyOf,
} from './core/selection'
import {
  FlowConflictError,
  QueueFullError,
  QuotaExceededError,
  StateStore,
  TooManyPendingError,
} from './core/store'
import type { FlowRecord, JobRecord, SubmitJobResult } from './core/types'
import type { SamplePreviewProvider } from './render/sample-preview'
import {
  buildCommandInput,
  buildSelectionText,
  escapeMarkdownCell,
  formatNoActiveJobText,
  formatProgressText,
  toPngDataUri,
} from './ui/markdown'
import { BUILTIN_STYLES as FOLIA_BUILTIN_STYLES } from './render/builtin-styles'
import { afterImmediateConfirmation, capturePassiveReply } from './delivery/passive'
import { QQ_FILE_HARD_LIMIT_BYTES } from './delivery/plan'
import { splitAudioForVoice as defaultSplitAudioForVoice } from './delivery/audio-split'
import { AUDIO_DOWNLOAD_QUALITIES, findAudioDownloadQuality, type AudioDownloadQuality } from './music/audio-quality'
import type { SelfRenderShareInput } from './self-render/share'

export interface BotSessionLike {
  platform?: string
  selfId?: string
  guildId?: string
  channelId?: string
  userId?: string
  messageId?: string
  event?: { referrer?: unknown }
  bot?: {
    deleteMessage?: (channelId: string, messageId: string) => Promise<unknown>
    /** Raw Satori sendMessage: unlike session.send it rejects on adapter errors instead of swallowing them. */
    sendMessage?: (channelId: string, content: h[], referrer?: unknown, options?: unknown) => Promise<unknown>
    /** QQ internal API exposed by adapter-qq-crack for its Markdown material library. */
    internal?: {
      getMediaImages?: (params?: { cursor?: string }) => Promise<unknown>
      deleteMediaImage?: (imageId: string) => Promise<unknown>
    }
  }
  send(content: h | string): Promise<unknown>
}

export interface StyleOption {
  /** Renderer mode, e.g. tilt or mod:<modId>:<visualizerId>. */
  mode: string
  label: string
  origin: 'builtin' | 'mod'
  modId?: string
  description?: string
}

export interface PreviewRendererInput {
  song: Song
  lyrics: LyricDocument
  styleMode: string
  theme: ReturnType<typeof getThemeForMode>
  timeSec: number
  signal?: AbortSignal
}

export interface PreviewRenderer {
  renderPreviewPng(input: PreviewRendererInput): Promise<Buffer>
}

/** Normalized row for the original ShareMusic candidate-list card (the MD table itself must not repeat these fields). */
export interface CandidateCardEntry {
  title: string
  artist: string
  album?: string
  durationMs?: number
  source: string
  cover?: Buffer
  vip?: boolean
}

export type CandidateListCardRenderer = (entries: CandidateCardEntry[], options?: { executablePath?: string; signal?: AbortSignal; keyword?: string; platform?: string }) => Promise<Buffer>

export interface ServiceLogger {
  info?(message: string): void
  warn?(message: string, error?: unknown): void
  debug?(message: string): void
}

export interface BotServiceDeps {
  store: StateStore
  config: Config
  paths: RuntimePaths
  music: MusicClient
  themeLookup: Pick<ThemeLookup, 'lookup'>
  previewRenderer: PreviewRenderer
  cardRenderer?: (input: SongCardInput, options?: { executablePath?: string; signal?: AbortSignal }) => Promise<Buffer>
  candidateCardRenderer?: CandidateListCardRenderer
  getStyles?: () => StyleOption[]
  getModSources?: () => Record<string, string>
  getModFingerprint?: () => Record<string, string>
  /** Bundled/cached real Folia demo frames (fixed text with translation + harmony). */
  samplePreviews?: SamplePreviewProvider
  /** Test seam for splitting long direct-play audio into QQ voice segments. */
  splitAudioForVoice?: typeof defaultSplitAudioForVoice
  wakeScheduler?: () => void
  onJobCreated?: (job: JobRecord) => void
  /** Enabled only when the public browser self-render service is configured. */
  createSelfRenderLink?: (input: SelfRenderShareInput) => string | Promise<string>
  logger?: ServiceLogger
  random?: () => number
  now?: () => number
  fetch?: typeof fetch
  userIsOwner?: (session: BotSessionLike) => boolean
}

/** Every selectable builtin lyric style actually registered by the vendored Folia runtime (18 in 0.8.3). */
export const BUILTIN_STYLES: readonly StyleOption[] = Object.freeze(FOLIA_BUILTIN_STYLES.map(style => ({
  mode: style.mode,
  label: `${style.zhLabel} ${style.englishLabel}`,
  origin: 'builtin' as const,
})))

function sentMessageId(sent: unknown): string | undefined {
  if (Array.isArray(sent)) return typeof sent[0] === 'string' ? sent[0] : undefined
  return typeof sent === 'string' ? sent : undefined
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--:--'
  const total = Math.round(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function artistTextOf(song: Song): string {
  return song.artists.map(artist => artist.name).filter(Boolean).join(' / ') || '未知歌手'
}

function safeFileStem(value: string): string {
  return value.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 70) || 'sharemusic-folia'
}

/** QQ 官方机器人语音条（含 MP3/WAV）最长 5 分钟。 */
export const QQ_VOICE_MAX_DURATION_MS = 5 * 60 * 1000
/** Leave headroom under QQ's 300-second voice limit for container/frame rounding. */
export const QQ_VOICE_SEGMENT_SECONDS = 295
class QqMarkdownMediaFallbackSignal extends Error {}

function directAudioDurationMs(song: Pick<Song, 'durationMs'>, audio?: Pick<ResolvedAudio, 'sizeBytes' | 'bitrate'>): number {
  const declared = Number(song.durationMs)
  const estimated = audio && Number(audio.sizeBytes) > 0 && Number(audio.bitrate) > 0
    ? Number(audio.sizeBytes) * 8000 / Number(audio.bitrate) : 0
  return Math.max(Number.isFinite(declared) && declared > 0 ? declared : 0, Number.isFinite(estimated) ? estimated : 0)
}

export function shouldSplitDirectAudio(
  session: Pick<BotSessionLike, 'platform'>,
  song: Pick<Song, 'durationMs'>,
  audio?: Pick<ResolvedAudio, 'sizeBytes' | 'bitrate'>,
): boolean {
  if (String(session.platform ?? '').toLowerCase() !== 'qq') return false
  return directAudioDurationMs(song, audio) > QQ_VOICE_MAX_DURATION_MS
}

function audioFileExtension(audio: ResolvedAudio): string {
  const declared = String(audio.format ?? '').trim().toLowerCase().replace(/^\./, '')
  let extension = /^[a-z0-9]{1,5}$/.test(declared) ? declared : ''
  if (!extension) {
    try { extension = /\.([a-z0-9]{1,5})$/i.exec(new URL(audio.url).pathname)?.[1]?.toLowerCase() ?? '' } catch { /* fall through */ }
  }
  return extension || 'mp3'
}

function audioDownloadFilename(song: Song, audio: ResolvedAudio, qualityTag = ''): string {
  const base = [song.title, artistTextOf(song)].filter(Boolean).join(' - ')
  const stem = qualityTag ? `${base} [${qualityTag}]` : base
  return `${safeFileStem(stem)}.${audioFileExtension(audio)}`
}

function audioDataMime(audio: ResolvedAudio): string {
  const extension = audioFileExtension(audio)
  return extension === 'wav' ? 'audio/wav'
    : extension === 'ogg' ? 'audio/ogg'
      : extension === 'flac' ? 'audio/flac'
        : extension === 'm4a' ? 'audio/mp4'
          : 'audio/mpeg'
}

function describeDownloadedQuality(audio: ResolvedAudio, requested: AudioDownloadQuality) {
  const actualId = String(audio.quality ?? '').trim().toLowerCase()
  const actual = AUDIO_DOWNLOAD_QUALITIES.find(quality => quality.id === actualId) ?? requested
  const kbps = Number(audio.bitrate) > 0 ? `${Math.round(Number(audio.bitrate) / 1000)}kbps` : ''
  const format = String(audio.format ?? '').trim().toUpperCase()
  const summary = [actual.label, kbps, format].filter(Boolean).join(' ')
  const tag = [actual.label, Number(audio.bitrate) > 0 ? `${Math.round(Number(audio.bitrate) / 1000)}K` : ''].filter(Boolean).join(' ')
  return { actual, summary, tag, fallback: Boolean(actualId) && actual.id !== requested.id }
}

function stripKeywordColors(snapshot: ThemeSnapshot): ThemeSnapshot {
  const light = { ...snapshot.theme.light, wordColors: [] }
  const dark = { ...snapshot.theme.dark, wordColors: [] }
  return { ...snapshot, theme: { light, dark }, wordColors: [] }
}

function previewBranch(prefer: Config['theme']['preferMode'], now: number, timezone: string): ThemeBranch {
  if (prefer === 'light' || prefer === 'dark') return prefer
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(now)))
  return hour >= 7 && hour < 19 ? 'light' : 'dark'
}

function parsePositiveInt(raw: string | number, name: string): number {
  const text = String(raw).trim()
  if (!/^\d+$/.test(text)) throw new RangeError(`${name} 必须是正整数`)
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} 必须是正整数`)
  return value
}

function describeMusicFailure(error: unknown): string {
  if (error instanceof TrialOnlyError) {
    const got = error.trialSeconds ? `${error.trialSeconds} 秒` : '短'
    const full = error.durationMs ? `，全曲约 ${Math.round(error.durationMs / 1000)} 秒` : ''
    return `第三方接口只返回了 ${got}试听片段${full}，不是完整音频。通常是管理员登录态无效/过期，或该账号没有此曲完整播放权限；已拒绝生成/播放，不扣次数。请管理员用 /smadmin status 检查并重新扫码。`
  }
  if (error instanceof InstrumentalError) {
    return error.reason === 'explicit-marker'
      ? '这首歌被音源标记为纯音乐，已拒绝；不进入预览/生成，不扣次数。'
      : '未找到可用的带时间歌词，疑似纯音乐或无歌词，已拒绝；不进入生成、不扣次数。'
  }
  if (error instanceof MusicError) {
    const map: Record<string, string> = {
      'audio-unavailable': '第三方音源没有返回可播放音频（可能受限、付费或无版权），本次未扣次数。',
      'not-found': '第三方音源找不到这首歌，请换一首或换关键词。',
      timeout: '第三方音源查询超时，请稍后再试。',
      network: '连接第三方音源失败，请稍后再试。',
      'bad-response': '第三方音源返回了无法识别的数据，请稍后再试。',
    }
    return map[error.code] ?? `获取歌曲信息失败（${error.code}），本次未扣次数。`
  }
  return `处理失败：${error instanceof Error ? error.message : String(error)}。本次未扣次数。`
}

export class FlowConflictNotice extends Error {}

/** Picker-only label: keep CJK display names, drop trailing English names/English ids. */
export function styleButtonLabel(label: string): string {
  const original = String(label ?? '').trim()
  const stripped = original
    .replace(/\s*[（(][A-Za-z][A-Za-z0-9 ._&+'\-]*[）)]\s*$/u, '')
    .replace(/\s*[·•|/\-–—]?\s*[A-Za-z][A-Za-z0-9 ._&+'\-]*$/u, '')
    .replace(/[·•|/\-–—]\s*$/u, '')
    .trim()
  return stripped || original
}

export const STYLE_GRID_COLUMNS = 4
/** Free preview render length (real Folia frames + the real opening audio); never touches quota. */
export const TRIAL_RENDER_SECONDS = 5

export class ShareMusicBotService {
  readonly store: StateStore
  readonly config: Config
  readonly paths: RuntimePaths
  readonly music: MusicClient
  readonly themeLookup: Pick<ThemeLookup, 'lookup'>
  readonly previewRenderer: PreviewRenderer
  private readonly cardRenderer: NonNullable<BotServiceDeps['cardRenderer']>
  private readonly candidateCardRenderer: CandidateListCardRenderer
  private readonly deps: BotServiceDeps
  private readonly now: () => number
  private readonly random: () => number
  private readonly fetchImpl: typeof fetch
  private readonly splitAudioForVoice: typeof defaultSplitAudioForVoice

  constructor(deps: BotServiceDeps) {
    this.deps = deps
    this.store = deps.store
    this.config = deps.config
    this.paths = deps.paths
    this.music = deps.music
    this.themeLookup = deps.themeLookup
    this.previewRenderer = deps.previewRenderer
    this.cardRenderer = deps.cardRenderer ?? renderSongCard
    this.candidateCardRenderer = deps.candidateCardRenderer ?? (async () => { throw new Error('候选歌曲卡渲染器尚未配置') })
    this.now = deps.now ?? Date.now
    this.random = deps.random ?? Math.random
    this.fetchImpl = deps.fetch ?? fetch
    this.splitAudioForVoice = deps.splitAudioForVoice ?? defaultSplitAudioForVoice
    for (const dir of [this.paths.dataDir, this.paths.cardsDir, this.paths.coversDir, this.paths.artifactsDir, path.join(this.paths.artifactsDir, 'previews'), this.paths.tempDir]) {
      fs.mkdirSync(dir, { recursive: true })
    }
  }

  private scopeOf(session: BotSessionLike): string {
    return scopeKeyOf({
      platform: session.platform ?? 'qq',
      selfId: session.selfId,
      channelId: session.channelId ?? session.guildId ?? session.userId ?? 'unknown',
      userId: session.userId ?? 'unknown',
    })
  }

  private async fetchAudioBytes(audio: ResolvedAudio): Promise<Buffer> {
    const response = await this.fetchImpl(audio.url, {
      signal: AbortSignal.timeout(Math.max(30_000, this.config.music.timeoutMs)),
      redirect: 'follow',
    })
    if (!response.ok) throw new Error(`音频下载失败（HTTP ${response.status}），无法转成文件发送`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (!bytes.length) throw new Error('音源返回了空音频，无法发送')
    if (bytes.length > QQ_FILE_HARD_LIMIT_BYTES) throw new Error('音频文件超过 QQ 200MB 文件上限，无法直接发送')
    return bytes
  }

  private async prepareDirectAudio(session: BotSessionLike, song: Song, audio: ResolvedAudio): Promise<h[]> {
    if (!shouldSplitDirectAudio(session, song, audio)) return [h('audio', { src: audio.url })]
    const bytes = await this.fetchAudioBytes(audio)
    const parts = await this.splitAudioForVoice({
      input: bytes,
      inputFormat: audioFileExtension(audio),
      ffmpegPath: this.config.render.ffmpegPath || 'ffmpeg',
      tempDir: this.paths.tempDir,
      segmentSeconds: QQ_VOICE_SEGMENT_SECONDS,
    })
    return parts.map(part => h('audio', { src: `data:audio/mpeg;base64,${part.toString('base64')}` }))
  }

  private userOf(session: BotSessionLike): string {
    return userKeyOf({ platform: session.platform ?? 'qq', selfId: session.selfId, userId: session.userId ?? 'unknown' })
  }

  /** QQ's inline Markdown image path uses the media-images material API; recognize only its failures. */
  private isQqMarkdownMediaUploadFailure(error: unknown): boolean {
    const queue: unknown[] = [error]
    const seen = new Set<unknown>()
    while (queue.length) {
      const current = queue.shift()
      if (!current || typeof current !== 'object' || seen.has(current)) continue
      seen.add(current)
      const value = current as { stack?: unknown; message?: unknown; errors?: unknown; cause?: unknown; response?: { data?: { code?: unknown; err_code?: unknown } } }
      const text = `${String(value.message ?? '')}\n${String(value.stack ?? '')}`
      if (/uploadMaterial|prepareMediaImage|\/v2\/media-images|media-images\/prepare/i.test(text)) return true
      const code = String(value.response?.data?.code ?? value.response?.data?.err_code ?? '')
      if (/^(4003500[1-9]|40035010)$/.test(code)) return true
      if (Array.isArray(value.errors)) queue.push(...value.errors)
      if (value.cause) queue.push(value.cause)
    }
    return false
  }

  private async sendMarkdownElement(session: BotSessionLike, element: h): Promise<string | undefined> {
    const rawSend = async () => {
      if (String(session.platform ?? '').toLowerCase() === 'qq' && typeof session.bot?.sendMessage === 'function') {
        // Koishi's session.send catches adapter errors, logs [W] session and returns []. Calling the
        // bot directly lets us inspect the rejection; pass the same referrer/session options as session.send.
        const sent = await session.bot.sendMessage(session.channelId ?? session.guildId ?? '', [element], session.event?.referrer, { session })
        return sentMessageId(sent)
      }
      return sentMessageId(await session.send(element))
    }
    try {
      // QQ keeps only 100 Markdown image materials per bot. The adapter's in-memory cleanup list
      // is empty after a restart, so preflight the real server-side library and recycle old images.
      if (String(session.platform ?? '').toLowerCase() === 'qq') await this.ensureQqMaterialCapacity(session)
      return await rawSend()
    } catch (error) {
      if (!this.isQqMarkdownMediaUploadFailure(error)) throw error
      if (this.qqMediaErrorCode(error) === '40035007') {
        const removed = await this.reclaimQqMarkdownMaterials(session)
        if (removed > 0) {
          try {
            return await rawSend()
          } catch (retryError) {
            if (!this.isQqMarkdownMediaUploadFailure(retryError)) throw retryError
            return this.fallbackAfterQqMediaFailure(retryError)
          }
        }
      }
      return this.fallbackAfterQqMediaFailure(error)
    }
  }

  private fallbackAfterQqMediaFailure(error: unknown): never {
      const responseData = (error as { response?: { data?: unknown } })?.response?.data
      let upstream = ''
      if (responseData !== undefined) {
        try { upstream = typeof responseData === 'string' ? responseData : JSON.stringify(responseData) } catch { /* ignore */ }
      }
      const detail = `${error instanceof Error ? error.message : String(error)}${upstream ? ` / upstream=${upstream.slice(0, 300)}` : ''}`
      this.deps.logger?.warn?.(`QQ Markdown 内联图片上传失败（${detail}），本次动态回退为图片消息+Markdown操作消息`, error)
      throw new QqMarkdownMediaFallbackSignal()
  }

  private qqMediaErrorCode(error: unknown): string | undefined {
    const queue: unknown[] = [error]
    const seen = new Set<unknown>()
    while (queue.length) {
      const current = queue.shift()
      if (!current || typeof current !== 'object' || seen.has(current)) continue
      seen.add(current)
      const value = current as { message?: unknown; errors?: unknown; cause?: unknown; response?: { data?: { code?: unknown; err_code?: unknown } } }
      const code = String(value.response?.data?.err_code ?? value.response?.data?.code ?? '')
      if (/^\d+$/.test(code)) return code
      if (Array.isArray(value.errors)) queue.push(...value.errors)
      if (value.cause) queue.push(value.cause)
    }
    return undefined
  }

  private async listQqMarkdownMaterials(session: BotSessionLike): Promise<{ items: Array<{ image_id?: string; created_at?: number }>; total: number }> {
    const internal = session.bot?.internal
    if (!internal || typeof internal.getMediaImages !== 'function') return { items: [], total: 0 }
    const items: Array<{ image_id?: string; created_at?: number }> = []
    let cursor: string | undefined
    let total = 0
    for (let page = 0; page < 20; page += 1) {
      const response = await internal.getMediaImages(cursor ? { cursor } : {}) as { images?: unknown; next_cursor?: unknown; total?: unknown; data?: { images?: unknown; next_cursor?: unknown; total?: unknown } }
      const payload = response?.data ?? response
      const rows = Array.isArray(payload?.images) ? payload.images : []
      for (const row of rows) {
        if (row && typeof row === 'object') items.push(row as { image_id?: string; created_at?: number })
      }
      if (Number.isFinite(Number(payload?.total))) total = Number(payload.total)
      const next = typeof payload?.next_cursor === 'string' ? payload.next_cursor : ''
      if (!next || next === cursor || !rows.length) break
      cursor = next
    }
    return { items, total: Math.max(total, items.length) }
  }

  /** Delete old server-side QQ Markdown materials, which is safe: already-sent messages own copies. */
  private async reclaimQqMarkdownMaterials(session: BotSessionLike, target = 80, limit = 20): Promise<number> {
    const internal = session.bot?.internal
    if (!internal || typeof internal.deleteMediaImage !== 'function') return 0
    try {
      const { items, total } = await this.listQqMarkdownMaterials(session)
      if (!items.length) return 0
      const oldest = [...items]
        .filter(item => typeof item.image_id === 'string' && item.image_id)
        .sort((a, b) => Number(a.created_at ?? 0) - Number(b.created_at ?? 0))
      const count = Math.min(limit, Math.max(1, total - target), oldest.length)
      const picks = oldest.slice(0, count)
      let removed = 0
      for (let offset = 0; offset < picks.length; offset += 5) {
        const batch = picks.slice(offset, offset + 5)
        const results = await Promise.allSettled(batch.map(item => internal.deleteMediaImage!(item.image_id!)))
        for (const result of results) {
          if (result.status === 'fulfilled') { removed += 1; continue }
          const code = this.qqMediaErrorCode(result.reason)
          if (code === '40035008' || code === '40035009') removed += 1 // already deleted/expired: quota is free too
          else this.deps.logger?.debug?.(`QQ 旧图片素材清理失败：${result.reason instanceof Error ? result.reason.message : String(result.reason)}`)
        }
      }
      return removed
    } catch (error) {
      this.deps.logger?.debug?.(`QQ 图片素材配额预检失败：${error instanceof Error ? error.message : String(error)}`)
      return 0
    }
  }

  private async ensureQqMaterialCapacity(session: BotSessionLike): Promise<void> {
    if (typeof session.bot?.internal?.getMediaImages !== 'function') return
    try {
      const { total } = await this.listQqMarkdownMaterials(session)
      if (total < 95) return
      const removed = await this.reclaimQqMarkdownMaterials(session)
      if (removed > 0) this.deps.logger?.info?.(`QQ Markdown 素材库已用 ${total}/100，已清理 ${removed} 张旧素材（已发消息不受影响）`)
    } catch (error) {
      this.deps.logger?.debug?.(`QQ 图片素材配额预检失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async sendMarkdown(session: BotSessionLike, content: string, images: Array<{ png: Uint8Array | Buffer; alt: string }>): Promise<string | undefined> {
    const children: h[] = [h.text(`${content.trimEnd()}\n\n`)]
    for (const image of images) {
      children.push(h.image(toPngDataUri(image.png), { alt: image.alt }))
      children.push(h.text('\n\n'))
    }
    if (String(session.platform ?? '').toLowerCase() === 'qq') {
      try { return await this.sendMarkdownElement(session, h('markdown', {}, ...children)) }
      catch (error) { if (!(error instanceof QqMarkdownMediaFallbackSignal)) throw error }
      return this.sendSplitMarkdownImages(session, content, images)
    }
    return sentMessageId(await session.send(h('markdown', {}, ...children)))
  }

  private async recallMessage(session: BotSessionLike, messageId: string | null | undefined): Promise<void> {
    if (!messageId) return
    // A dynamically fallen-back QQ card is stored as "imageId,markdownId": recall both parts.
    for (const id of String(messageId).split(',').map(value => value.trim()).filter(Boolean)) {
      try {
        await session.bot?.deleteMessage?.(session.channelId ?? session.guildId ?? '', id)
      } catch (error) {
        // The flow was already invalidated by CAS. Failure to recall is non-fatal and never retries a selection.
        this.deps.logger?.debug?.(`撤回消息失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  private async recallPrevious(session: BotSessionLike, messageId: string | null | undefined): Promise<void> {
    if (!this.config.qq.recallPrevious) return
    await this.recallMessage(session, messageId)
  }

  /** Show a temporary loading line while a card bitmap is being produced, then always recall it. */
  private async withCardLoading<T>(session: BotSessionLike, render: () => Promise<T>): Promise<T> {
    const loadingId = sentMessageId(await session.send('加载中…'))
    try {
      return await render()
    } finally {
      await this.recallMessage(session, loadingId)
    }
  }

  /** Put the original ShareMusic picture on top and the compact numeric action table below it. */
  private async sendImagesThenMarkdown(session: BotSessionLike, content: string, images: Array<{ png: Uint8Array | Buffer; alt: string }>): Promise<string | undefined> {
    const children: h[] = []
    for (const image of images) {
      children.push(h.image(toPngDataUri(image.png), { alt: image.alt }))
      children.push(h.text('\n\n'))
    }
    children.push(h.text(content.trimEnd()))
    if (String(session.platform ?? '').toLowerCase() === 'qq') {
      try { return await this.sendMarkdownElement(session, h('markdown', {}, ...children)) }
      catch (error) { if (!(error instanceof QqMarkdownMediaFallbackSignal)) throw error }
      return this.sendSplitMarkdownImages(session, content, images)
    }
    return sentMessageId(await session.send(h('markdown', {}, ...children)))
  }

  /** Fallback only after QQ rejected Markdown inline-image material upload: bitmap first, text controls second. */
  private async sendSplitMarkdownImages(
    session: BotSessionLike,
    content: string,
    images: Array<{ png: Uint8Array | Buffer; alt: string }>,
  ): Promise<string | undefined> {
    const ids: string[] = []
    for (const image of images) {
      const id = sentMessageId(await session.send(h.image(toPngDataUri(image.png), { alt: image.alt })))
      if (id) ids.push(id)
    }
    const textId = sentMessageId(await session.send(h('markdown', content.trimEnd())))
    if (textId) ids.push(textId)
    return ids.length ? ids.join(',') : undefined
  }

  private candidateCardPathOf(source: string, keyword: string, results: Song[]): string {
    const key = createHash('sha256').update(JSON.stringify({ v: 3, source, keyword, ids: results.map(song => `${song.source}:${song.id}:${song.title}:${artistTextOf(song)}:${song.vip === true ? 'vip' : 'regular'}`) })).digest('hex').slice(0, 24)
    return path.join(this.paths.cardsDir, `candidates-${key}.png`)
  }

  private async makeOrLoadCandidateCard(source: string, keyword: string, results: Song[]): Promise<{ path: string; png: Buffer }> {
    const dest = this.candidateCardPathOf(source, keyword, results)
    if (fs.existsSync(dest)) return { path: dest, png: fs.readFileSync(dest) }
    const covers = await Promise.all(results.map(async song => {
      try { return await this.fetchCover(song) } catch { return undefined }
    }))
    const entries: CandidateCardEntry[] = results.map((song, index) => ({
      title: song.title,
      artist: artistTextOf(song),
      album: song.album?.name ?? '',
      durationMs: song.durationMs,
      source: song.source,
      cover: covers[index],
      vip: song.vip === true,
    }))
    const png = await this.candidateCardRenderer(entries, { executablePath: this.config.render.browserPath || undefined, keyword, platform: source })
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, png)
    return { path: dest, png }
  }

  private async sendSongSelection(session: BotSessionLike, flow: FlowRecord, results: Song[], candidatePng: Buffer, source: string, keyword: string): Promise<string | undefined> {
    const rows = results.map((_song, index) => [
      index + 1,
      { command: optionCommand(flow.id, flow.version, index + 1), label: '渲染视频' },
      { command: playCommand(flow.id, flow.version, index + 1), label: '直接播放' },
      { command: downloadCommand(flow.id, flow.version, index + 1), label: '下载' },
    ])
    // Deliberately no song title / artist columns here: all heavy metadata is shown by the original list card above.
    const body = buildSelectionText({
      title: `点歌 · ${keyword}`,
      columns: ['序号', '渲染', '播放', '下载'],
      rows,
      hint: null,
    })
    return this.sendImagesThenMarkdown(session, body, [{ png: candidatePng, alt: 'ShareMusic 原版候选歌曲选择卡' }])
  }

  /** A fresh Markdown-only card for choosing the file-download quality. */
  private async sendDownloadQuality(session: BotSessionLike, flow: FlowRecord, song: Song, option: number): Promise<string | undefined> {
    let body = buildSelectionText({
      title: `下载 · ${song.title}`,
      description: `${artistTextOf(song)} · ${formatDuration(song.durationMs)} · 全部以文件发送，不占 Folia 生成次数`,
      // Each column header is the quality tier itself; the row beneath only has download buttons.
      columns: AUDIO_DOWNLOAD_QUALITIES.map(quality => quality.label),
      rows: [AUDIO_DOWNLOAD_QUALITIES.map(quality => ({
        command: downloadFileCommand(flow.id, flow.version, option, quality.id),
        label: '下载',
      }))],
      hint: '点选只会填入指令，请再发送；所选档位不可用时按音源实际返回并在文件说明中注明。',
    })
    body += `\n\n${buildCommandInput(backCommand(flow.id, flow.version), '↩ 返回上一步')}`
    return sentMessageId(await session.send(h('markdown', body)))
  }

  private async selfRenderLinkFor(flow: FlowRecord, song: Song, styles: StyleOption[], cover?: Buffer): Promise<string | undefined> {
    if (!this.deps.createSelfRenderLink) return undefined
    try {
      const lyrics = flow.payload.lyrics as LyricDocument | undefined
      if (!Array.isArray(lyrics?.lines) || !lyrics.lines.length) return undefined
      const browserStyles = styles
        .filter(style => style.origin === 'builtin' && !style.mode.startsWith('mod:'))
        .map(style => ({ mode: style.mode, label: styleButtonLabel(style.label) }))
      if (!browserStyles.length) return undefined
      const snapshot = flow.payload.themeSnapshot as ThemeSnapshot | undefined
      const theme = snapshot?.theme?.light && snapshot?.theme?.dark
        ? snapshot.theme as unknown as { light: Record<string, unknown>; dark: Record<string, unknown> }
        : undefined
      return await this.deps.createSelfRenderLink({ song, lyrics: lyrics.lines, styles: browserStyles, cover, theme })
    } catch (error) {
      this.deps.logger?.warn?.('self-render link creation failed', error)
      return undefined
    }
  }

  private async sendStyleSelection(session: BotSessionLike, flow: FlowRecord, song: Song, styles: StyleOption[], cardPng: Buffer, postLyricCard = false, cover?: Buffer): Promise<string | undefined> {
    const buttons = styles.map((style, index) => {
      return { command: optionCommand(flow.id, flow.version, index + 1), label: styleButtonLabel(style.label) }
    })
    // All styles are visible at once: 4 columns, pure Chinese labels, no pagination/nav row.
    const rows: Array<Array<unknown>> = []
    for (let offset = 0; offset < buttons.length; offset += STYLE_GRID_COLUMNS) {
      rows.push(Array.from({ length: STYLE_GRID_COLUMNS }, (_, column) => buttons[offset + column] ?? ''))
    }
    // The original ShareMusic lyric card is its own plain-image message. It has no buttons/state
    // and is never tracked for recall, so MD panels can be withdrawn without removing it.
    if (postLyricCard) await session.send(h.image(toPngDataUri(cardPng), { alt: 'ShareMusic 原版歌词卡（独立保留）' }))
    let body = buildSelectionText({
      title: `已选歌曲 · ${song.title}`,
      columns: ['样式', '样式', '样式', '样式'],
      rows: rows as any,
      hint: null,
    })
    const browserLink = await this.selfRenderLinkFor(flow, song, styles, cover)
    const standaloneActions = [buildCommandInput(backCommand(flow.id, flow.version), '↩ 返回上一步')]
    if (browserLink) {
      standaloneActions.push(`[在自己的浏览器中渲染](${browserLink})`)
      // The text directly after the opening fence is the Markdown info string. QQ uses it
      // as the code-block action label and places the copy affordance automatically.
      standaloneActions.push(`\`\`\`点击复制使用浏览器打开→\n${browserLink}\n\`\`\``)
    }
    body += `\n\n${standaloneActions.join('\n\n')}`
    return sentMessageId(await session.send(h('markdown', body)))
  }

  /** Public entry used by the sharemusic root command. */
  async searchAndOffer(session: BotSessionLike, rawInput: string): Promise<void> {
    try {
      const { source, keyword } = parseSearchInput(rawInput, 'netease')
      if (!keyword) {
        await session.send('/sharemusic 歌名（仅支持网易云音乐）')
        return
      }
      const now = this.now()
      const scopeKey = this.scopeOf(session)
      const previous = this.store.getActiveFlow(scopeKey, now)
      const results = await this.music.search(source as 'netease', keyword, { limit: this.config.music.maxResults, timeoutMs: this.config.music.timeoutMs })
      if (!results.length) {
        await session.send(`没有在网易云音乐找到「${keyword}」，换个关键词试试。`)
        return
      }
      const candidateCard = await this.withCardLoading(session, () => this.makeOrLoadCandidateCard(source, keyword, results))
      const flow = this.store.createFlow({
        scopeKey,
        userKey: this.userOf(session),
        platform: session.platform ?? 'qq',
        selfId: session.selfId ?? null,
        channelId: session.channelId ?? session.guildId ?? session.userId ?? 'unknown',
        userId: session.userId ?? 'unknown',
        stage: 'song',
        payload: { source, keyword, results, candidateCardPath: candidateCard.path },
        now,
        ttlMs: this.config.qq.cardTtlMs,
      })
      if (previous?.cardMessageId) await this.recallPrevious(session, previous.cardMessageId)

      const messageId = await this.sendSongSelection(session, flow, results, candidateCard.png, source, keyword)
      if (messageId) this.store.setFlowCard(flow.id, messageId, this.now())
    } catch (error) {
      this.deps.logger?.warn?.('search failed', error)
      await session.send(`点歌失败：${describeMusicFailure(error)}`)
    }
  }

  /** Ordinary anonymous 点歌 branch: sends the third-party audio directly and never touches quota/renderer. */
  async playDirect(session: BotSessionLike, flowId: string, versionRaw: string | number, optionRaw: string | number): Promise<void> {
    let version: number
    let option: number
    try {
      version = parsePositiveInt(versionRaw, 'version')
      option = parsePositiveInt(optionRaw, 'option')
    } catch {
      await session.send('点歌指令无效。')
      return
    }
    try {
      const flow = this.store.getFlow(flowId)
      if (!flow || flow.scopeKey !== this.scopeOf(session) || flow.stage !== 'song') throw new FlowConflictError()
      const results = Array.isArray(flow.payload.results) ? flow.payload.results as Song[] : []
      const selected = results[option - 1]
      if (!selected) {
        await session.send(`序号超出范围，请输入 1–${results.length}。`)
        return
      }
      const oldCardId = flow.cardMessageId
      // A direct play consumes the same search card, preventing replay or a later second choice from it.
      this.store.transitionFlow({
        flowId: flow.id, expectedVersion: version, scopeKey: flow.scopeKey, stage: 'expired',
        payloadPatch: { directPlay: true, selectedSong: selected }, now: this.now(),
      })
      await this.recallPrevious(session, oldCardId)
      const song = flow.payload.results && selected
        ? await this.music.resolveMetadata(selected, { timeoutMs: this.config.music.timeoutMs })
        : selected
      const audio = await this.music.resolveAudio(song, { timeoutMs: this.config.music.timeoutMs })
      const audioElements = await this.prepareDirectAudio(session, song, audio)
      const splitNote = audioElements.length > 1 ? `；QQ 语音最长 5 分钟，已切成 ${audioElements.length} 段发送` : ''
      await session.send(`直接点歌：${song.title} — ${artistTextOf(song)}（网易云音乐；不占用 Folia 生成次数${splitNote}）`)
      for (const element of audioElements) await session.send(element)
    } catch (error) {
      if (error instanceof FlowConflictError) {
        await session.send('这张点歌卡已过期或已处理过，不会重复点歌。')
        return
      }
      this.deps.logger?.warn?.('direct play failed', error)
      await session.send(describeMusicFailure(error))
    }
  }

  /** Candidate-card 下载 action: replace the search card with a fresh Markdown quality picker. */
  async openDownload(session: BotSessionLike, flowId: string, versionRaw: string | number, optionRaw: string | number): Promise<void> {
    let version: number
    let option: number
    try {
      version = parsePositiveInt(versionRaw, 'version')
      option = parsePositiveInt(optionRaw, 'option')
    } catch {
      await session.send('下载指令无效，请重新点击下载按钮。')
      return
    }
    try {
      const flow = this.store.getFlow(flowId)
      if (!flow || flow.scopeKey !== this.scopeOf(session) || flow.stage !== 'song') throw new FlowConflictError()
      const results = Array.isArray(flow.payload.results) ? flow.payload.results as Song[] : []
      const selected = results[option - 1]
      if (!selected) {
        await session.send(`序号超出范围，请输入 1–${results.length}。`)
        return
      }
      const oldCardId = flow.cardMessageId
      const ready = this.store.transitionFlow({
        flowId: flow.id, expectedVersion: version, scopeKey: flow.scopeKey, stage: 'download',
        payloadPatch: { downloadOption: option, selectedSong: selected, pending: null },
        now: this.now(), ttlMs: this.config.qq.cardTtlMs,
      })
      await this.recallPrevious(session, oldCardId)
      const sent = await this.sendDownloadQuality(session, ready, selected, option)
      if (sent) this.store.setFlowCard(flow.id, sent, this.now())
    } catch (error) {
      if (error instanceof FlowConflictError) {
        await session.send('这张点歌卡已过期或已处理过，请重新 /点歌 搜索。')
        return
      }
      this.deps.logger?.warn?.('open download failed', error)
      await session.send(`打开音质选择失败：${error instanceof Error ? error.message : String(error)}。不会扣次。`)
    }
  }

  /** `smget`: resolve the chosen quality and always deliver the song as a downloadable file. */
  async downloadAudio(session: BotSessionLike, flowId: string, versionRaw: string | number, optionRaw: string | number, qualityRaw: string): Promise<void> {
    let version: number
    let option: number
    const quality = findAudioDownloadQuality(qualityRaw)
    try {
      version = parsePositiveInt(versionRaw, 'version')
      option = parsePositiveInt(optionRaw, 'option')
      if (!quality) throw new RangeError('unknown quality')
    } catch {
      await session.send('下载指令无效，请重新点击下载按钮选择音质。')
      return
    }
    try {
      const flow = this.store.getFlow(flowId)
      if (!flow || flow.scopeKey !== this.scopeOf(session) || flow.stage !== 'download'
        || Number(flow.payload.downloadOption) !== option) throw new FlowConflictError()
      const results = Array.isArray(flow.payload.results) ? flow.payload.results as Song[] : []
      const selected = results[option - 1]
      if (!selected) {
        await session.send(`序号超出范围，请输入 1–${results.length}。`)
        return
      }
      const oldCardId = flow.cardMessageId
      this.store.transitionFlow({
        flowId: flow.id, expectedVersion: version, scopeKey: flow.scopeKey, stage: 'expired',
        payloadPatch: { download: true, downloadedQuality: quality.id, selectedSong: selected, directPlay: false }, now: this.now(),
      })
      await this.recallPrevious(session, oldCardId)
      const song = await this.music.resolveMetadata(selected, { timeoutMs: this.config.music.timeoutMs })
      const audio = await this.music.resolveAudio(song, { level: quality.level, timeoutMs: this.config.music.timeoutMs })
      const described = describeDownloadedQuality(audio, quality)
      const filename = audioDownloadFilename(song, audio, described.tag)
      const bytes = await this.fetchAudioBytes(audio)
      const fallbackNote = described.fallback ? `；所选${quality.label}当前不可用，按实际返回的${described.summary} 发送` : ''
      await session.send(`文件下载：${song.title} — ${artistTextOf(song)}（${described.summary}；以文件发送，不占 Folia 生成次数${fallbackNote}）`)
      await session.send(h('file', { src: `data:${audioDataMime(audio)};base64,${bytes.toString('base64')}`, filename }))
    } catch (error) {
      if (error instanceof FlowConflictError) {
        await session.send('这张下载卡已过期或已经处理过，请重新 /点歌 搜索。')
        return
      }
      this.deps.logger?.warn?.('download failed', error)
      await session.send(describeMusicFailure(error))
    }
  }

  /** Koishi command `smpick`: user picked a song or style in a table by sending the filled command. */
  async pick(session: BotSessionLike, flowId: string, versionRaw: string | number, optionRaw: string | number): Promise<void> {
    let version: number
    let option: number
    try {
      version = parsePositiveInt(versionRaw, 'version')
      option = parsePositiveInt(optionRaw, 'option')
    } catch (error) {
      await session.send(`该选择无效：${error instanceof Error ? error.message : String(error)}`)
      return
    }
    try {
      const flow = this.store.getFlow(flowId)
      if (!flow || flow.scopeKey !== this.scopeOf(session)) throw new FlowConflictError()
      if (flow.stage === 'song') {
        await this.pickSong(session, flow, version, option)
      } else if (flow.stage === 'style') {
        await this.pickStyle(session, flow, version, option)
      } else {
        await session.send('这一张选择卡已失效或已经进入下一步；请按最新卡片操作。')
      }
    } catch (error) {
      if (error instanceof FlowConflictError) {
        await session.send('这一步已经过期、已处理过，或不属于你；不会重复执行。')
        return
      }
      this.deps.logger?.warn?.('pick failed', error)
      await session.send(`选择处理失败：${error instanceof Error ? error.message : String(error)}；本次不会重复扣次。`)
    }
  }

  /** Koishi command `smback`: move one level up, recall the newer card, and reissue previous choices with a new version. */
  async back(session: BotSessionLike, flowId: string, versionRaw: string | number): Promise<void> {
    let version: number
    try {
      version = parsePositiveInt(versionRaw, 'version')
    } catch {
      await session.send('返回指令无效。')
      return
    }
    try {
      const flow = this.store.getFlow(flowId)
      if (!flow || flow.scopeKey !== this.scopeOf(session)) throw new FlowConflictError()
      if (flow.stage === 'song') {
        await session.send('当前已经在第一步（选择歌曲），没有上一级。')
        return
      }
      const oldCardId = flow.cardMessageId
      if (flow.stage === 'style') {
        const results = Array.isArray(flow.payload.results) ? flow.payload.results as Song[] : []
        const candidatePath = typeof flow.payload.candidateCardPath === 'string' ? flow.payload.candidateCardPath : ''
        if (!results.length || !candidatePath || !fs.existsSync(candidatePath)) {
          await session.send('上一步的候选歌曲卡已不存在，请重新 /sharemusic 搜索。')
          return
        }
        const ready = this.store.transitionFlow({
          flowId: flow.id, expectedVersion: version, scopeKey: flow.scopeKey, stage: 'song',
          payloadPatch: {
            pending: null, returnedFrom: 'style', style: null, styleMode: null, previewPath: null,
            previewTimeSec: null, previewLineIndex: null, previewLineText: null, themeSnapshot: null, stylePage: 1, lastStyleOption: null,
          },
          now: this.now(), ttlMs: this.config.qq.cardTtlMs,
        })
        await this.recallPrevious(session, oldCardId)
        const png = fs.readFileSync(candidatePath)
        const sent = await this.sendSongSelection(
          session, ready, results, png, String(flow.payload.source ?? ''), String(flow.payload.keyword ?? ''),
        )
        if (sent) this.store.setFlowCard(flow.id, sent, this.now())
        return
      }
      if (flow.stage === 'download') {
        const results = Array.isArray(flow.payload.results) ? flow.payload.results as Song[] : []
        const candidatePath = typeof flow.payload.candidateCardPath === 'string' ? flow.payload.candidateCardPath : ''
        if (!results.length || !candidatePath || !fs.existsSync(candidatePath)) {
          await session.send('上一步的候选歌曲卡已不存在，请重新 /sharemusic 搜索。')
          return
        }
        const ready = this.store.transitionFlow({
          flowId: flow.id, expectedVersion: version, scopeKey: flow.scopeKey, stage: 'song',
          payloadPatch: { pending: null, returnedFrom: 'download', downloadOption: null },
          now: this.now(), ttlMs: this.config.qq.cardTtlMs,
        })
        await this.recallPrevious(session, oldCardId)
        const sent = await this.sendSongSelection(
          session, ready, results, fs.readFileSync(candidatePath), String(flow.payload.source ?? ''), String(flow.payload.keyword ?? ''),
        )
        if (sent) this.store.setFlowCard(flow.id, sent, this.now())
        return
      }
      if (flow.stage === 'preview') {
        const styles = Array.isArray(flow.payload.styles) ? flow.payload.styles as StyleOption[] : []
        const song = flow.payload.song as Song | undefined
        const cardPath = typeof flow.payload.cardPath === 'string' ? flow.payload.cardPath : ''
        if (!styles.length || !song || !cardPath || !fs.existsSync(cardPath)) {
          await session.send('上一步的样式数据已不存在，请重新 /sharemusic 搜索。')
          return
        }
        const ready = this.store.transitionFlow({
          flowId: flow.id, expectedVersion: version, scopeKey: flow.scopeKey, stage: 'style',
          payloadPatch: { pending: null, returnedFrom: 'preview', stylePage: 1, previewPath: null, previewTimeSec: null, previewLineIndex: null, previewLineText: null },
          now: this.now(), ttlMs: this.config.qq.cardTtlMs,
        })
        await this.recallPrevious(session, oldCardId)
        const sent = await this.sendStyleSelection(session, ready, song, styles, fs.readFileSync(cardPath))
        if (sent) this.store.setFlowCard(flow.id, sent, this.now())
        return
      }
      await session.send('当前这一步已经失效或尚在渲染中，不能返回；请按最新卡片操作。')
    } catch (error) {
      if (error instanceof FlowConflictError) {
        await session.send('这张卡已过期或已经处理过，不会重复返回；请按最新卡片操作。')
        return
      }
      this.deps.logger?.warn?.('back failed', error)
      await session.send(`返回上一步失败：${error instanceof Error ? error.message : String(error)}；不会扣次。`)
    }
  }

  /** Deprecated `smstyle` endpoint: the entire catalog is always shown in one card now. */
  async changeStylePage(session: BotSessionLike, flowId: string, versionRaw: string | number, pageRaw: string | number): Promise<void> {
    await session.send('已取消翻页：全部样式都在最新样式卡片中，请按最新卡片操作。')
  }

  private async expireAfterError(session: BotSessionLike, flowId: string, version: number, payloadPatch: Record<string, unknown>): Promise<void> {
    try {
      this.store.transitionFlow({
        flowId, expectedVersion: version, scopeKey: this.scopeOf(session), stage: 'expired', payloadPatch, now: this.now(),
      })
    } catch { /* a newer click already moved it */ }
  }

  private async pickSong(session: BotSessionLike, flow: FlowRecord, version: number, option: number): Promise<void> {
    const results = Array.isArray(flow.payload.results) ? flow.payload.results as Song[] : []
    const selected = results[option - 1]
    if (!selected) {
      await session.send(`序号超出范围，请输入 1–${results.length}。`)
      return
    }
    const oldCardId = flow.cardMessageId
    const picked = this.store.transitionFlow({
      flowId: flow.id, expectedVersion: version, scopeKey: flow.scopeKey, stage: 'style',
      payloadPatch: { option, selectedSong: selected, pending: 'resolving_song' }, now: this.now(),
      ttlMs: this.config.qq.cardTtlMs,
    })
    await this.recallPrevious(session, oldCardId)
    try {
      const prepared = await this.withCardLoading(session, async () => {
        const song = await this.music.resolveMetadata(selected, { timeoutMs: this.config.music.timeoutMs })
        const lyrics = await this.music.getLyrics(song, { durationMs: song.durationMs, timeoutMs: this.config.music.timeoutMs })
        if (!lyrics.lines.some(hasRenderableLyricText)) {
          const error = new InstrumentalError('no-timed-lyrics', 'no renderable timed lyric lines', { source: song.source, songId: song.id })
          throw error
        }
        // Resolve the cloud snapshot before the lyric-record card is drawn. Only cloud-cache
        // keyword hits are marked, using the active light/dark branch's own wordColors.
        const themeResult = await this.themeLookup.lookup({ title: song.title, artist: artistTextOf(song).replace(/ \/ /g, '、'), lyricText: lyrics.lines.map(line => line.fullText).join('\n') })
        const snapshot: ThemeSnapshot = this.config.theme.keywordColoring ? themeResult.snapshot : stripKeywordColors(themeResult.snapshot)
        const chosenTheme = getThemeForMode(snapshot, previewBranch(this.config.theme.preferMode, this.now(), this.config.limits.timezone))
        const lyricWordColors = themeResult.status === 'hit' && snapshot.source === 'cloud' && this.config.theme.keywordColoring
          ? (chosenTheme.wordColors ?? []).filter(entry => entry && typeof entry.word === 'string' && typeof entry.color === 'string')
          : []
        const wordByWord = Boolean(lyrics.isWordByWord)
        const themeHit = themeResult.status === 'hit' && snapshot.source === 'cloud'
        const themeName = themeHit ? String(chosenTheme.name ?? '').trim() : ''
        const cover = await this.fetchCover(song)
        const cardPath = this.cardPathOf(song, lyricWordColors, wordByWord, themeHit, themeName)
        const cardPng = await this.makeOrLoadCard(song, lyrics, cover, lyricWordColors, wordByWord, themeHit, themeName, cardPath)
        const styles = this.styles()
        if (!styles.length) throw new Error('没有可用的 Folia 歌词样式')
        return { song, lyrics, themeResult, snapshot, lyricWordColors, wordByWord, themeHit, themeName, cover, cardPath, cardPng, styles }
      })
      const latest = this.store.getFlow(flow.id)
      if (!latest || latest.version !== picked.version) return
      const ready = this.store.completeFlowStage({
        flowId: flow.id,
        expectedVersion: picked.version,
        scopeKey: flow.scopeKey,
        expectedStage: 'style',
        nextStage: 'style',
        payloadPatch: {
          song: prepared.song, lyrics: prepared.lyrics, coverSaved: Boolean(prepared.cover), cardPath: prepared.cardPath, styles: prepared.styles, stylePage: 1,
          lastStyleOption: null, durationMs: prepared.song.durationMs, pending: null,
          themeSnapshot: prepared.snapshot, themeStatus: prepared.themeResult.status, themeReason: prepared.themeResult.reason,
          cardWordColors: prepared.lyricWordColors,
          cardWordByWord: prepared.wordByWord, cardThemeHit: prepared.themeHit, cardThemeName: prepared.themeName,
        },
        now: this.now(),
        ttlMs: this.config.qq.cardTtlMs,
      })
      const sent = await this.sendStyleSelection(session, ready, prepared.song, prepared.styles, prepared.cardPng, true, prepared.cover)
      if (sent) this.store.setFlowCard(flow.id, sent, this.now())
    } catch (error) {
      await this.expireAfterError(session, flow.id, picked.version, { pending: null, error: error instanceof Error ? error.message : String(error) })
      this.deps.logger?.warn?.('song preparation failed', error)
      await session.send(describeMusicFailure(error))
    }
  }

  private async pickStyle(session: BotSessionLike, flow: FlowRecord, version: number, option: number): Promise<void> {
    const styles = Array.isArray(flow.payload.styles) ? flow.payload.styles as StyleOption[] : []
    const style = styles[option - 1]
    if (!style) {
      await session.send(`序号超出范围，请输入 1–${styles.length}。`)
      return
    }
    if (!flow.payload.song || !flow.payload.lyrics || !flow.payload.cardPath) {
      await session.send('歌曲数据尚未准备好，请重新点歌。')
      return
    }
    const oldCardId = flow.cardMessageId
    const picked = this.store.transitionFlow({
      flowId: flow.id, expectedVersion: version, scopeKey: flow.scopeKey, stage: 'preview_rendering',
      payloadPatch: { style, styleMode: style.mode, lastStyleOption: option, pending: 'rendering_preview' }, now: this.now(), ttlMs: this.config.qq.cardTtlMs,
    })
    await this.recallPrevious(session, oldCardId)
    try {
      const song = flow.payload.song as Song
      const lyrics = flow.payload.lyrics as LyricDocument
      const snapshot = (flow.payload.themeSnapshot as ThemeSnapshot | undefined)
        ?? stripKeywordColors(createDefaultThemeSnapshot({ songTitle: song.title, songArtist: artistTextOf(song) }))
      const themeStatus = String(flow.payload.themeStatus ?? 'default')
      const themeReason = flow.payload.themeReason == null ? null : String(flow.payload.themeReason)
      const prepared = await this.withCardLoading(session, async () => {
        const sample = await this.deps.samplePreviews?.samplePreviewFor(style)
        let previewTime: ReturnType<typeof choosePreviewTime> | null = null
        // Theme snapshot was resolved before the lyric-record card; reuse it for the actual render.
        let previewPath: string
        let previewPng: Buffer | null = null
        if (sample) {
          previewPath = sample.path
        } else {
          previewTime = choosePreviewTime(lyrics.lines, this.random)
          const chosenTheme = getThemeForMode(snapshot, previewBranch(this.config.theme.preferMode, this.now(), this.config.limits.timezone))
          previewPng = await this.previewRenderer.renderPreviewPng({ song, lyrics, styleMode: style.mode, theme: chosenTheme, timeSec: previewTime.timeSec })
          previewPath = path.join(this.paths.artifactsDir, 'previews', `${flow.id}-${picked.version}.png`)
          fs.mkdirSync(path.dirname(previewPath), { recursive: true })
          fs.writeFileSync(previewPath, previewPng)
        }
        return { sample, previewTime, previewPng, previewPath }
      })
      const { sample, previewTime, previewPng, previewPath } = prepared
      const ready = this.store.completeFlowStage({
        flowId: flow.id,
        expectedVersion: picked.version,
        scopeKey: flow.scopeKey,
        expectedStage: 'preview_rendering',
        nextStage: 'preview',
        payloadPatch: {
          themeSnapshot: snapshot,
          themeStatus,
          themeReason,
          previewPath,
          previewSample: Boolean(sample),
          previewSamplePath: sample?.path ?? null,
          previewTimeSec: previewTime?.timeSec ?? null,
          previewLineIndex: previewTime?.lineIndex ?? null,
          previewLineText: previewTime?.lineText ?? null,
          pending: null,
        },
        now: this.now(),
        ttlMs: this.config.qq.cardTtlMs,
      })
      const hh = formatDuration(song.durationMs)
      const trialBtn = buildCommandInput(trialCommand(flow.id, ready.version), '试渲染')
      const rangeBtn = buildCommandInput(timelineCommand(flow.id, ready.version), '自定义')
      const confirmBtn = buildCommandInput(confirmCommand(flow.id, ready.version), '全曲')
      const backBtn = buildCommandInput(backCommand(flow.id, ready.version), '返回上一步')
      const content = [
        `### Folia 全曲预览 · ${escapeMarkdownCell(song.title)}`,
        `> ${escapeMarkdownCell(artistTextOf(song))} · ${hh} · ${escapeMarkdownCell(style.label)}`,
        `请选择操作 ${trialBtn} ${confirmBtn} ${rangeBtn} ${backBtn}`,
      ].join('\n\n')
      const sent = await this.sendMarkdown(session, content, sample
        ? [{ png: sample.png, alt: `${style.label} Folia 示例预览（主歌词 / 翻译 / 和声）` }]
        : [{ png: previewPng!, alt: 'Folia 真实单帧预览' }])
      if (sent) this.store.setFlowCard(flow.id, sent, this.now())
    } catch (error) {
      await this.expireAfterError(session, flow.id, picked.version, { pending: null, error: error instanceof Error ? error.message : String(error) })
      this.deps.logger?.warn?.('preview failed', error)
      await session.send(`真实 Folia 预览生成失败：${error instanceof Error ? error.message : String(error)}。本次不计次；请重新点歌。`)
    }
  }

  /** Koishi command `smconfirm`: one transaction checks quota, deducts 1 and enqueues the full-song job. */
  async confirm(session: BotSessionLike, flowId: string, versionRaw: string | number, trialSeconds?: number, customRange?: { startSec: number; endSec: number }): Promise<void> {
    let version: number
    try { version = parsePositiveInt(versionRaw, 'version') } catch {
      await session.send('确认指令无效。')
      return
    }
    try {
      const flow = this.store.getFlow(flowId)
      if (!flow || flow.scopeKey !== this.scopeOf(session)) throw new FlowConflictError()
      const duplicate = this.store.getJobByFlow(flowId)
      const bypass = Boolean(this.config.limits.ownerBypass && this.deps.userIsOwner?.(session))
      const trialClip = trialSeconds !== undefined && Number.isFinite(Number(trialSeconds)) && Number(trialSeconds) > 0
        ? Math.min(30, Math.trunc(Number(trialSeconds))) : 0
      const isTrial = trialClip > 0
      const songDurationSec = Number(flow.payload.durationMs ?? (flow.payload.song as Song | undefined)?.durationMs ?? 0) / 1000
      const renderRange = !isTrial && customRange && Number.isFinite(customRange.startSec) && Number.isFinite(customRange.endSec)
        ? { startSec: customRange.startSec, endSec: customRange.endSec } : null
      if (renderRange && (renderRange.startSec < 0 || renderRange.endSec <= renderRange.startSec
        || (songDurationSec > 0 && renderRange.endSec > songDurationSec + 0.05))) {
        await session.send(`时间轴超出可渲染范围。本曲约 ${formatDuration(songDurationSec * 1000)}，请重新点时间轴按钮并替换区间；本次不扣次。`)
        return
      }
      const trialWindow = isTrial && flow.payload.lyrics
        ? chooseTrialWindow((flow.payload.lyrics as LyricDocument).lines, Number(flow.payload.durationMs ?? (flow.payload.song as Song | undefined)?.durationMs ?? 0) / 1000, trialClip)
        : null
      // The confirmation reply itself consumes the first msg_seq. Reserve it now so the eventual
      // video/failure notice can continue as a passive reply to this same user command.
      const passiveReply = afterImmediateConfirmation(session, capturePassiveReply(session, this.now()))
      const result: SubmitJobResult = this.store.submitJob({
        flowId,
        expectedVersion: version,
        scopeKey: flow.scopeKey,
        now: this.now(),
        dailyLimit: this.config.limits.dailyPerUser,
        timezone: this.config.limits.timezone,
        perUserPending: this.config.queue.perUserPending,
        queueCapacity: this.config.queue.capacity,
        bypassQuota: isTrial ? true : bypass,
        maxAttempts: isTrial ? 1 : this.config.queue.maxAttempts,
        ...(isTrial ? { trialSeconds: trialClip } : {}),
        payloadPatch: {
          styleMode: (flow.payload.style as StyleOption | undefined)?.mode ?? flow.payload.styleMode,
          cardPath: flow.payload.cardPath ?? null,
          modSources: this.deps.getModSources?.() ?? {},
          modFingerprint: this.deps.getModFingerprint?.() ?? {},
          requestedAt: this.now(),
          passiveReply,
          ...(isTrial ? { trialSeconds: trialClip, trialStartSec: trialWindow?.startSec ?? 0, trialChangeSec: trialWindow?.changeAtSec ?? null } : {}),
          ...(renderRange ? { renderRange } : {}),
        },
      })
      if (result.duplicate || duplicate) {
        await session.send(`这个任务已经提交过了（任务 ${result.job.id.slice(-8)}），不会重复扣次。发送 /进度 查看百分比。`)
        return
      }
      this.deps.wakeScheduler?.()
      this.deps.onJobCreated?.(result.job)
      const usage = this.store.getQuotaUsage(result.job.userKey, this.config.limits.dailyPerUser, this.now(), this.config.limits.timezone)
      const remain = bypass ? '主人豁免' : `今日剩余 ${usage.remaining}/${usage.limit} 次`
      if (renderRange) {
        const label = `${formatDuration(renderRange.startSec * 1000)}–${formatDuration(renderRange.endSec * 1000)}`
        await session.send(`已确认渲染时间轴 ${label}（${formatDuration((renderRange.endSec - renderRange.startSec) * 1000)}，任务 ${result.job.id.slice(-8)}）。本次已扣 1 次，生成失败会自动退回；${remain}。`)
      } else if (isTrial) {
        const where = trialWindow && trialWindow.startSec > 0 ? `从 ${trialWindow.startSec.toFixed(1)} 秒开始，包含 ${trialWindow.changeAtSec.toFixed(1)} 秒处的歌词换句` : `前 ${trialClip} 秒`
        await session.send(`已开始试渲染 ${where} 的真实 Folia 视频（任务 ${result.job.id.slice(-8)}）。试渲染不消耗次数，完成后直接发到本群；发送 /进度 查看进度。`)
      } else {
        await session.send(`已确认生成全曲 Folia 视频（任务 ${result.job.id.slice(-8)}）。本次已扣 1 次，生成失败会自动退回；${remain}。发送 /进度 查看百分比。`)
      }
    } catch (error) {
      if (error instanceof FlowConflictError) {
        const existing = this.store.getJobByFlow(flowId)
        if (existing) {
          await session.send(`这个任务已经提交过了（任务 ${existing.id.slice(-8)}），不会重复扣次。发送 /进度 查看百分比。`)
        } else {
          await session.send('确认已过期或预览尚未就绪；请重新点歌并确认，不会扣次。')
        }
      } else if (error instanceof QuotaExceededError) {
        await session.send('今日生成次数已用完；本次未扣次。明天再来，或让管理员调整 limits.dailyPerUser。')
      } else if (error instanceof QueueFullError) {
        await session.send('当前排队已满；本次未扣次，请稍后再试。')
      } else if (error instanceof TooManyPendingError) {
        await session.send('你已有排队或生成中的任务，已达到个人待处理上限；本次未扣次，可 /进度 查看。')
      } else {
        this.deps.logger?.warn?.('confirm failed', error)
        await session.send(`提交生成任务失败：${error instanceof Error ? error.message : String(error)}；本次不会扣次。`)
      }
    }
  }

  /** Free five-second real render: real frames/audio, separate from the full-song cache and daily quota. */
  async trial(session: BotSessionLike, flowId: string, versionRaw: string | number): Promise<void> {
    await this.confirm(session, flowId, versionRaw, TRIAL_RENDER_SECONDS)
  }

  /** `/smrange`: editable timeline from the preview button. Normal paid render, exact chosen range. */
  async range(session: BotSessionLike, flowId: string, versionRaw: string | number, rangeRaw: string): Promise<void> {
    const parsed = parseTimelineRange(rangeRaw)
    if (!parsed) {
      await session.send('时间轴格式应为 00:00-00:30；本次未扣次，请重新点击时间轴按钮后替换区间。')
      return
    }
    await this.confirm(session, flowId, versionRaw, undefined, parsed)
  }

  /** User-triggered /进度 command only. Never pushes progress periodically. */
  async progress(session: BotSessionLike, jobId?: string): Promise<void> {
    const userKey = this.userOf(session)
    let job: JobRecord | undefined
    if (jobId && jobId.trim()) {
      const wanted = jobId.trim()
      const all = this.store.listJobsForUser(userKey, 200)
      job = all.find(item => item.id === wanted || item.id.endsWith(wanted))
    } else {
      job = this.store.listJobsForUser(userKey, 5).find(item => ['queued', 'running', 'ready'].includes(item.status))
        ?? this.store.listJobsForUser(userKey, 1)[0]
    }
    if (!job) {
      await session.send(formatNoActiveJobText())
      return
    }
    const snapshot = this.store.getProgress(job.id, this.now())
    if (!snapshot) {
      await session.send(formatNoActiveJobText())
      return
    }
    await session.send(formatProgressText({
      status: snapshot.status === 'running' ? 'rendering' : snapshot.status,
      percent: snapshot.percent,
      queuedPosition: snapshot.queuedPosition,
      error: snapshot.error,
    }))
  }

  private styles(): StyleOption[] {
    const fromDeps = this.deps.getStyles?.() ?? []
    const all = [...BUILTIN_STYLES, ...fromDeps.filter(style => style.origin === 'mod')]
    const seen = new Set<string>()
    const output: StyleOption[] = []
    for (const style of all) {
      if (seen.has(style.mode)) continue
      seen.add(style.mode)
      output.push(style)
    }
    if (!seen.has(this.config.render.style)) {
      output.unshift({ mode: this.config.render.style, label: this.config.render.style, origin: this.config.render.style.startsWith('mod:') ? 'mod' : 'builtin' })
    }
    return output
  }

  private cardPathOf(song: Song, wordColors: ReadonlyArray<{ word: string; color: string }> = [], wordByWord = false, themeHit = false, themeName = ''): string {
    const key = createHash('sha256').update(`${song.source}\n${song.id}\n${song.title}\n${artistTextOf(song)}\n${song.vip === true ? 'vip' : 'regular'}\n${JSON.stringify(wordColors)}\n${wordByWord}\n${themeHit}\n${themeName}\nv3`).digest('hex').slice(0, 24)
    return path.join(this.paths.cardsDir, `${key}.png`)
  }

  private async fetchCover(song: Song): Promise<Buffer | undefined> {
    try {
      let url = song.coverUrl
      if (!url) {
        const resolved = await this.music.resolveCover(song, { timeoutMs: this.config.music.timeoutMs })
        url = resolved.url
      }
      if (!url) return undefined
      const response = await this.fetchImpl(url, { signal: AbortSignal.timeout(Math.min(8000, this.config.music.timeoutMs)), redirect: 'follow' })
      if (!response.ok) return undefined
      const length = Number(response.headers.get('content-length') || 0)
      if (length > 8 * 1024 * 1024) return undefined
      const bytes = Buffer.from(await response.arrayBuffer())
      return bytes.length > 0 && bytes.length <= 8 * 1024 * 1024 ? bytes : undefined
    } catch (error) {
      this.deps.logger?.debug?.(`封面获取失败，将使用原版占位封面：${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  private async makeOrLoadCard(song: Song, lyrics: LyricDocument, cover: Buffer | undefined, wordColors: ReadonlyArray<{ word: string; color: string }> = [], wordByWord = false, themeHit = false, themeName = '', dest = this.cardPathOf(song, wordColors, wordByWord, themeHit, themeName)): Promise<Buffer> {
    if (fs.existsSync(dest)) return fs.readFileSync(dest)
    const input: SongCardInput = {
      title: song.title,
      artist: artistTextOf(song),
      album: song.album?.name ?? '',
      duration: Math.round(song.durationMs / 1000),
      source: song.source,
      lyrics: lyrics.lines.map(line => line.fullText).filter(text => text && !/^[.…\s]+$/u.test(text)),
      timedLyrics: lyrics.lines
        .filter(line => line.fullText && !/^[.…\s]+$/u.test(line.fullText))
        .map(line => ({
          text: line.fullText, startTime: line.startTime, endTime: line.endTime, translation: line.translation,
          words: Array.isArray(line.words) ? line.words.map(word => ({ text: word.text, startTime: word.startTime, endTime: word.endTime })) : [],
          wordSegments: (line as any).wordSegments, autoWordSegments: (line as any).autoWordSegments,
        })),
      wordColors,
      wordByWord,
      themeHit,
      themeName,
      cover,
      vip: song.vip === true,
    }
    const png = await this.cardRenderer(input, { executablePath: this.config.render.browserPath || undefined })
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, png)
    return png
  }
}
