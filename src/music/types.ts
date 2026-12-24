/** Public types for the anonymous music layer: songs, Folia-compatible lyric lines, results and injectable I/O. */

export const MUSIC_SOURCES = ['netease'] as const
export type MusicSource = (typeof MUSIC_SOURCES)[number]

export function isMusicSource(value: unknown): value is MusicSource {
  return typeof value === 'string' && (MUSIC_SOURCES as readonly string[]).includes(value)
}

export interface Artist {
  id?: string
  name: string
}

export interface Album {
  id?: string
  name: string
  coverUrl?: string
}

export interface SongRef {
  source: MusicSource
  id: string
}

/** A normalized track from one of the anonymous providers. */
export interface Song extends SongRef {
  title: string
  artists: Artist[]
  album?: Album
  /** Milliseconds; 0 when the provider does not disclose a duration. */
  durationMs: number
  coverUrl?: string
  /** Provider reports VIP membership required for full/high-quality playback (Netease fee 1 or 8). */
  vip?: boolean
}

/** A search hit. Alias of Song so callers can name the candidate type explicitly. */
export type SongCandidate = Song
/** A resolved track. Alias of Song. */
export type Track = Song

/** Accepts a full Song or just `{ source, id }`; providers fill missing details when they can. */
export type SongInput = SongRef & Partial<Pick<Song, 'title' | 'artists' | 'album' | 'durationMs' | 'coverUrl' | 'vip'>>

/** Same shape as Folia's Word (times in seconds). */
export interface Word {
  text: string
  startTime: number
  endTime: number
}

/** Folia-compatible Line subset: every line carries words, seconds and the displayed text. */
export interface Line {
  words: Word[]
  startTime: number
  endTime: number
  fullText: string
  translation?: string
  romanization?: string
}

export type LyricFormat = 'lrc' | 'enhanced-lrc' | 'netease-json'

export interface LyricDocument {
  lines: Line[]
  isWordByWord: boolean
  format: LyricFormat
  source?: MusicSource
  songId?: string
  title?: string
  artist?: string
  album?: string
  durationMs?: number
  /** Lower-cased LRC header fields, e.g. `ti`, `ar`, `al`, `by`, `offset`, `total`. */
  metadata?: Record<string, string>
  /** Set when the payload itself carries an explicit pure-music / instrumental notice. */
  explicitInstrumentalMarker?: string
}

export interface ParseLrcOptions {
  source?: MusicSource
  songId?: string
  title?: string
  artist?: string
  album?: string
  durationMs?: number
  /** Raw line-timed translation track (Netease `tlyric`). */
  translations?: string
  /** Raw line-timed romanization track (Netease `romalrc`). */
  romanization?: string
  /** Default true: attach Folia's `......` interlude lines for gaps longer than 3s. */
  includeInterludes?: boolean
}

export interface ResolvedAudio {
  url: string
  source: MusicSource
  songId: string
  bitrate?: number
  sizeBytes?: number
  format?: string
  quality?: string
  /** Epoch milliseconds; set when the provider states how long the URL stays valid. */
  expiresAt?: number
}

export interface ResolvedCover {
  url: string
  source: MusicSource
  songId: string
}

export interface MusicRequestOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

export interface SearchOptions extends MusicRequestOptions {
  limit?: number
}

export interface ResolveAudioOptions extends MusicRequestOptions {
  /** Netease `/song/url/v1` level; anonymous availability may still force `standard`. */
  level?: string
}

export interface GetLyricsOptions extends MusicRequestOptions {
  /** Overrides Song.durationMs for the timed-lyric validity window. */
  durationMs?: number
  /** How far past the track duration a timed line may start and still count. Default 1500ms. */
  toleranceMs?: number
  includeInterludes?: boolean
}

export interface MusicClock {
  now(): number
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface FetchInitLike {
  method?: string
  headers?: Record<string, string>
  signal?: AbortSignal | null
  redirect?: 'follow' | 'manual' | 'error'
}

export interface FetchResponseLike {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
  url?: string
}

export type FetchLike = (url: string, init?: FetchInitLike) => Promise<FetchResponseLike>

export interface MusicRuntimeOptions {
  /** Defaults to globalThis.fetch, resolved at call time. Never sends credentials or cookies. */
  fetch?: FetchLike
  /** Defaults to Date.now/setTimeout; tests inject a manual clock for timeout and expiry checks. */
  clock?: MusicClock
  timeoutMs?: number
  /** Extra retries for transient network/timeout failures on idempotent GET requests. Default 0 at low-level API. */
  maxRetries?: number
  /** Base retry backoff in milliseconds (doubles each attempt). */
  retryDelayMs?: number
  /** Dynamic login cookie, sent only to the configured self-hosted API origin. */
  getNeteaseCookie?: () => string | undefined
  neteaseBaseUrl?: string
}

export const DEFAULT_TIMEOUT_MS = 15000
export const DEFAULT_TIMING_TOLERANCE_MS = 1500

export interface MusicClient {
  search(source: MusicSource, keyword: string, options?: SearchOptions): Promise<Song[]>
  resolveMetadata(song: SongInput, options?: MusicRequestOptions): Promise<Song>
  resolveAudio(song: SongInput, options?: ResolveAudioOptions): Promise<ResolvedAudio>
  resolveCover(song: SongInput, options?: MusicRequestOptions): Promise<ResolvedCover>
  getLyrics(song: SongInput, options?: GetLyricsOptions): Promise<LyricDocument>
  parseLrc(text: string, options?: ParseLrcOptions): LyricDocument
}
