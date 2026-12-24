/** Anonymous Netease adapter using the public NeteaseCloudMusicApi deployment at ncmapi.bixygames.com. */

import { normalizeDurationMs } from '../duration'
import { AudioUnavailableError, CoverUnavailableError, InstrumentalError, MusicError, SongNotFoundError, TrialOnlyError } from '../errors'
import { toHttpUrl, toHttpsUrl } from '../http'
import { assertLyricallyRenderable } from '../instrumental'
import { parseLrc } from '../lrc'
import { parseYrc } from '../yrc'
import type {
  Artist,
  GetLyricsOptions,
  LyricDocument,
  MusicRequestOptions,
  ResolveAudioOptions,
  ResolvedAudio,
  ResolvedCover,
  SearchOptions,
  Song,
  SongInput,
} from '../types'
import { artistNames, firstText, isRecord, positiveNumber } from '../util'
import type { ProviderContext } from './context'

export const NETEASE_BASE_URL = 'https://ncmapi.bixygames.com'
const DEFAULT_LEVEL = 'standard'

function neteaseUrl(baseUrl: string, path: string, query: Record<string, string | number | undefined> = {}): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  return url.toString()
}

function requireNeteaseId(input: SongInput): string {
  const id = typeof input?.id === 'string' ? input.id.trim() : ''
  if (!id) throw new MusicError('invalid-input', 'Missing song id for netease', { source: 'netease' })
  return id
}

function readUpstreamCode(payload: Record<string, unknown>): number | string | undefined {
  const raw = payload.code ?? payload.status
  return typeof raw === 'number' || typeof raw === 'string' ? raw : undefined
}

function readUpstreamMessage(payload: Record<string, unknown>): string {
  return firstText(payload.message, payload.msg, payload.error)
}

function unwrapNeteasePayload(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) throw new MusicError('bad-response', 'Netease API returned a non-object payload', { source: 'netease' })
  const nested = payload.data
  if (isRecord(nested) && !payload.lrc && !payload.yrc && !payload.songs && !payload.result) return nested
  return payload
}

/** Normalizes a Netease song object (cloudsearch row, song/detail entry) into our Song shape. */
export function parseNeteaseSong(raw: unknown): Song | null {
  if (!isRecord(raw)) return null
  const rawId = raw.id
  const id = typeof rawId === 'number' && Number.isFinite(rawId) ? String(rawId) : firstText(rawId).trim()
  if (!id) return null
  const title = firstText(raw.name, raw.title).trim()
  if (!title) return null

  const artists: Artist[] = []
  const rawArtists = Array.isArray(raw.ar) ? raw.ar : Array.isArray(raw.artists) ? raw.artists : []
  for (const item of rawArtists) {
    if (typeof item === 'string') {
      if (item.trim()) artists.push({ name: item.trim() })
      continue
    }
    if (!isRecord(item)) continue
    const name = firstText(item.name).trim()
    if (!name) continue
    const rawArtistId = item.id
    const artistId = typeof rawArtistId === 'number' && Number.isFinite(rawArtistId)
      ? String(rawArtistId)
      : firstText(rawArtistId).trim()
    artists.push(artistId ? { id: artistId, name } : { name })
  }

  const rawAlbum = isRecord(raw.al) ? raw.al : isRecord(raw.album) ? raw.album : null
  let album: Song['album']
  if (rawAlbum) {
    const name = firstText(rawAlbum.name).trim()
    const cover = toHttpsUrl(firstText(rawAlbum.picUrl, rawAlbum.coverUrl))
    const rawAlbumId = rawAlbum.id
    const albumId = typeof rawAlbumId === 'number' && Number.isFinite(rawAlbumId)
      ? String(rawAlbumId)
      : firstText(rawAlbumId).trim()
    if (name || cover) {
      album = { name }
      if (albumId) album.id = albumId
      if (cover) album.coverUrl = cover
    }
  }

  const coverUrl = album?.coverUrl ?? toHttpsUrl(firstText(raw.picUrl, raw.coverUrl, raw.cover))
  const durationMs = normalizeDurationMs(raw.dt ?? raw.duration ?? raw.durationMs)
  const song: Song = { source: 'netease', id, title, artists, durationMs }
  if (album) song.album = album
  if (coverUrl) song.coverUrl = coverUrl
  const privilege = isRecord(raw.privilege) ? raw.privilege : null
  const rawFee = raw.fee ?? privilege?.fee
  const fee = typeof rawFee === 'number' ? rawFee : Number(rawFee)
  // Only fee 1 means the song itself is VIP-only. fee 8 merely gates some higher-quality
  // streams for members; the song is still freely playable/downloadable at standard quality,
  // so it must not receive the VIP cover badge (e.g. 520am（司凤版）).
  if (fee === 1) song.vip = true
  return song
}

export async function searchNetease(ctx: ProviderContext, keyword: string, options: SearchOptions): Promise<Song[]> {
  const query = keyword.trim()
  if (!query) return []
  const rawLimit = typeof options.limit === 'number' && Number.isFinite(options.limit) && options.limit > 0
    ? Math.floor(options.limit)
    : 30
  const limit = Math.min(Math.max(rawLimit, 1), 100)
  const url = neteaseUrl(ctx.neteaseBaseUrl, '/cloudsearch', { keywords: query, limit, offset: 0, type: 1 })
  const payload = await ctx.http.getJson<unknown>(url, { signal: options.signal, timeoutMs: options.timeoutMs })
  if (!isRecord(payload)) {
    throw new MusicError('bad-response', 'Netease search returned an unexpected payload', { source: 'netease' })
  }
  const code = readUpstreamCode(payload)
  if (code !== undefined && String(code) !== '200') {
    throw new MusicError('api', `Netease search failed (code ${String(code)})${readUpstreamMessage(payload) ? `: ${readUpstreamMessage(payload)}` : ''}`, {
      source: 'netease',
      upstreamCode: code,
    })
  }
  if (payload.result === undefined) return []
  const result = isRecord(payload.result) ? payload.result : null
  if (!result) {
    throw new MusicError('bad-response', 'Netease search result is malformed', { source: 'netease' })
  }
  const rows = result.songs
  if (rows === undefined) return []
  if (!Array.isArray(rows)) {
    throw new MusicError('bad-response', 'Netease search songs is malformed', { source: 'netease' })
  }

  const songs: Song[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const song = parseNeteaseSong(row)
    if (!song || seen.has(song.id)) continue
    seen.add(song.id)
    songs.push(song)
  }
  return songs
}

function mergeSongDetails(input: SongInput, mapped: Song): Song {
  const song: Song = {
    source: 'netease',
    id: mapped.id,
    title: mapped.title || input.title?.trim() || mapped.id,
    artists: mapped.artists.length > 0 ? mapped.artists : input.artists ?? [],
    durationMs: mapped.durationMs || normalizeDurationMs(input.durationMs),
  }
  const album = mapped.album ?? input.album
  if (album) song.album = album
  const coverUrl = mapped.coverUrl ?? input.coverUrl
  if (coverUrl) song.coverUrl = coverUrl
  if (mapped.vip === true || input.vip === true) song.vip = true
  return song
}

/** Netease canonical metadata from `/song/detail`. */
export async function resolveMetadataNetease(
  ctx: ProviderContext,
  input: SongInput,
  options: MusicRequestOptions,
): Promise<Song> {
  const id = requireNeteaseId(input)
  const url = neteaseUrl(ctx.neteaseBaseUrl, '/song/detail', { ids: id })
  const payload = await ctx.http.getJson<unknown>(url, { signal: options.signal, timeoutMs: options.timeoutMs })
  if (!isRecord(payload)) {
    throw new MusicError('bad-response', 'Netease song detail returned an unexpected payload', { source: 'netease', songId: id })
  }
  const code = readUpstreamCode(payload)
  if (code !== undefined && String(code) !== '200') {
    throw new MusicError('api', `Netease song detail failed (code ${String(code)})`, { source: 'netease', songId: id, upstreamCode: code })
  }
  const body = unwrapNeteasePayload(payload)
  const rows = Array.isArray(body.songs) ? body.songs : []
  const match = rows.find((row) => isRecord(row) && String(row.id) === id) ?? rows[0]
  const mapped = parseNeteaseSong(match)
  if (!mapped) {
    throw new SongNotFoundError(`Netease song ${id} was not found`, { source: 'netease', songId: id })
  }
  return mergeSongDetails(input, mapped)
}

interface NeteaseUrlEntry {
  url: string | null
  code?: number | string
  br?: number
  size?: number
  type?: string
  encodeType?: string
  level?: string
  expi?: number
  /** Present on a short audition returned for restricted tracks / anonymous sessions. */
  freeTrialInfo?: unknown
  trial?: unknown
  /** Actual duration of the returned audio URL in milliseconds. */
  time?: number
  message?: string | null
}

function readUrlEntry(raw: unknown): NeteaseUrlEntry | null {
  if (!isRecord(raw)) return null
  return {
    url: typeof raw.url === 'string' ? raw.url : null,
    code: typeof raw.code === 'number' || typeof raw.code === 'string' ? raw.code : undefined,
    br: positiveNumber(raw.br),
    size: positiveNumber(raw.size),
    type: firstText(raw.type) || undefined,
    encodeType: firstText(raw.encodeType) || undefined,
    level: firstText(raw.level) || undefined,
    expi: positiveNumber(raw.expi),
    freeTrialInfo: raw.freeTrialInfo,
    trial: raw.trial,
    time: positiveNumber(raw.time),
    message: typeof raw.message === 'string' ? raw.message : null,
  }
}

/** Netease `/song/url/v1`: anonymous tracks get a signed CDN URL; VIP-only rows return url:null and fail typed. */
export async function resolveAudioNetease(
  ctx: ProviderContext,
  input: SongInput,
  options: ResolveAudioOptions,
): Promise<ResolvedAudio> {
  const id = requireNeteaseId(input)
  const requested = typeof options.level === 'string' && options.level.trim() ? options.level.trim() : DEFAULT_LEVEL
  const levels = requested === DEFAULT_LEVEL ? [requested] : [requested, DEFAULT_LEVEL]
  let lastEntry: NeteaseUrlEntry | null = null
  let lastCode: number | string | undefined

  for (const level of levels) {
    const url = neteaseUrl(ctx.neteaseBaseUrl, '/song/url/v1', {
      id,
      level,
      randomCNIP: 'true',
      https: 'true',
    })
    const payload = await ctx.http.getJson<unknown>(url, { signal: options.signal, timeoutMs: options.timeoutMs })
    if (!isRecord(payload)) {
      throw new MusicError('bad-response', 'Netease song url returned an unexpected payload', { source: 'netease', songId: id })
    }
    const code = readUpstreamCode(payload)
    lastCode = code
    if (code !== undefined && String(code) !== '200') {
      throw new MusicError('api', `Netease song url failed (code ${String(code)})`, { source: 'netease', songId: id, upstreamCode: code })
    }
    const rows = Array.isArray(payload.data) ? payload.data : []
    const entry = readUrlEntry(rows.find((row) => isRecord(row) && (String(row.id) === id || String(row.id) === String(Number(id))))) ?? readUrlEntry(rows[0])
    lastEntry = entry
    const direct = toHttpUrl(entry?.url)
    if (!entry || !direct) continue

    // A restricted row can still have code=200 and a playable URL. Never present a 43s
    // audition as the full song (or bake it into a paid Folia render).
    const trialInfo = isRecord(entry.freeTrialInfo) ? entry.freeTrialInfo : undefined
    const expectedMs = positiveNumber(input.durationMs)
    const returnedMs = entry.time
    const truncated = Boolean(expectedMs && returnedMs && returnedMs + 1500 < expectedMs)
    if (trialInfo || entry.trial === true || truncated) {
      const seconds = returnedMs ? Math.round(returnedMs / 100) / 10 : positiveNumber(trialInfo?.end)
      const trialLabel = seconds ? `${seconds} 秒` : '短'
      const expectedLabel = expectedMs ? `，完整时长约 ${Math.round(expectedMs / 1000)} 秒` : ''
      throw new TrialOnlyError(
        `Netease returned only a ${trialLabel} trial clip${expectedLabel}. 当前登录态未生效或账号无该曲完整播放权限；请管理员检查 /smadmin status 或重新登录（不要生成试听片段）。`,
        { source: 'netease', songId: id, trialMs: returnedMs, durationMs: expectedMs, trialSeconds: seconds, upstreamCode: entry.code },
      )
    }

    const resolved: ResolvedAudio = { url: direct, source: 'netease', songId: id, quality: entry.level ?? level }
    if (entry.br) resolved.bitrate = Math.round(entry.br)
    if (entry.size) resolved.sizeBytes = Math.round(entry.size)
    const format = entry.type ?? entry.encodeType
    if (format) resolved.format = format
    if (entry.expi) resolved.expiresAt = ctx.http.now() + entry.expi * 1000
    return resolved
  }

  const detail = lastEntry?.message ? `: ${lastEntry.message}` : ''
  const entryCode = lastEntry?.code
  throw new AudioUnavailableError(
    `No anonymously playable audio for netease:${id}${entryCode !== undefined ? ` (upstream code ${String(entryCode)})` : ''}${detail}`,
    { source: 'netease', songId: id, upstreamCode: entryCode ?? lastCode },
  )
}

/** Cover for a Netease track; detail is fetched only when the input song has no cover URL. */
export async function resolveCoverNetease(
  ctx: ProviderContext,
  input: SongInput,
  options: MusicRequestOptions,
): Promise<ResolvedCover> {
  const id = requireNeteaseId(input)
  let coverUrl = toHttpsUrl(input.coverUrl)
  if (!coverUrl) {
    const details = await resolveMetadataNetease(ctx, input, options)
    coverUrl = toHttpsUrl(details.coverUrl)
  }
  if (!coverUrl) {
    throw new CoverUnavailableError(`No cover URL is known for netease:${id}`, { source: 'netease', songId: id })
  }
  return { url: coverUrl, source: 'netease', songId: id }
}

function readNeteasePureMusicFlag(payload: Record<string, unknown>): string | null {
  const check = (value: unknown): boolean => isRecord(value) && value.pureMusic === true
  if (payload.pureMusic === true) return 'pureMusic'
  for (const key of ['lrc', 'yrc', 'tlyric', 'ytlrc', 'romalrc', 'yromalrc']) {
    if (check(payload[key])) return `${key}.pureMusic`
  }
  const nested = isRecord(payload.data) ? payload.data : null
  if (nested) {
    if (nested.pureMusic === true) return 'pureMusic'
    for (const key of ['lrc', 'yrc', 'tlyric', 'ytlrc', 'romalrc', 'yromalrc']) {
      if (check(nested[key])) return `${key}.pureMusic`
    }
  }
  return null
}

function lyricText(value: unknown): string {
  if (typeof value === 'string') return value
  if (isRecord(value)) return firstText(value.lyric)
  return ''
}

/** `/lyric`: line-timed LRC with optional translation/romanization; explicit pure-music flags win immediately. */
export async function getLyricsNetease(
  ctx: ProviderContext,
  input: SongInput,
  options: GetLyricsOptions,
): Promise<LyricDocument> {
  const id = requireNeteaseId(input)
  const url = neteaseUrl(ctx.neteaseBaseUrl, '/lyric/new', { id })
  let rawPayload: unknown
  try {
    rawPayload = await ctx.http.getJson<unknown>(url, { signal: options.signal, timeoutMs: options.timeoutMs })
  } catch (primaryError) {
    // Older self-hosted implementations only expose /lyric. Keep them working line-by-line.
    const legacyUrl = neteaseUrl(ctx.neteaseBaseUrl, '/lyric', { id })
    rawPayload = await ctx.http.getJson<unknown>(legacyUrl, { signal: options.signal, timeoutMs: options.timeoutMs }).catch(() => { throw primaryError })
  }
  if (!isRecord(rawPayload)) {
    throw new MusicError('bad-response', 'Netease lyric returned an unexpected payload', { source: 'netease', songId: id })
  }
  const rawCode = readUpstreamCode(rawPayload)
  if (rawCode !== undefined && String(rawCode) !== '200') {
    throw new MusicError('api', `Netease lyric failed (code ${String(rawCode)})${readUpstreamMessage(rawPayload) ? `: ${readUpstreamMessage(rawPayload)}` : ''}`, {
      source: 'netease',
      songId: id,
      upstreamCode: rawCode,
    })
  }

  const flag = readNeteasePureMusicFlag(rawPayload)
  if (flag) {
    throw new InstrumentalError('explicit-marker', `Track is marked as pure music by Netease (${flag})`, {
      source: 'netease',
      songId: id,
      marker: flag,
    })
  }

  const payload = unwrapNeteasePayload(rawPayload)
  const mainText = lyricText(payload.lrc) || lyricText(payload.lyric) || lyricText(payload.data)
  const translationText = lyricText(payload.tlyric) || lyricText(payload.ytlrc)
  const romanizationText = lyricText(payload.romalrc) || lyricText(payload.yromalrc)
  const artists = Array.isArray(input.artists) ? artistNames({ artists: input.artists }) : []
  const durationMs = positiveNumber(options.durationMs) ?? positiveNumber(input.durationMs)

  const document = parseLrc(mainText, {
    source: 'netease',
    songId: id,
    title: input.title,
    artist: artists.length > 0 ? artists.join(' / ') : undefined,
    album: input.album?.name,
    durationMs,
    translations: translationText || undefined,
    romanization: romanizationText || undefined,
    includeInterludes: options.includeInterludes,
  })

  // `/lyric/new` adds YRC word-level timing. Use its real per-word start/duration when present;
  // plain LRC's synthesized uniform words must remain line-timed (isWordByWord stays false).
  const yrcLines = parseYrc(lyricText(payload.yrc))
  if (yrcLines.length) {
    document.lines = yrcLines.map(line => {
      let closest = document.lines[0]
      for (const base of document.lines) if (Math.abs(base.startTime - line.startTime) < Math.abs((closest?.startTime ?? Infinity) - line.startTime)) closest = base
      const aligned = closest && Math.abs(closest.startTime - line.startTime) <= 0.35 ? closest : undefined
      return {
        words: line.words, startTime: line.startTime, endTime: Math.max(line.endTime, line.startTime + 0.001), fullText: line.fullText,
        ...(aligned?.translation ? { translation: aligned.translation } : {}),
        ...(aligned?.romanization ? { romanization: aligned.romanization } : {}),
      }
    })
    document.isWordByWord = true
    document.format = 'enhanced-lrc'
  }

  const effectiveDuration = durationMs ?? (normalizeDurationMs(document.metadata?.total) || undefined)
  if (durationMs && durationMs > 0) document.durationMs = Math.round(durationMs)
  assertLyricallyRenderable(document, { durationMs: effectiveDuration, toleranceMs: options.toleranceMs })
  return document
}
