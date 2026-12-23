/** Music client facade: validates inputs, dispatches by source, and exposes lazy default-runtime wrappers. */

import { MusicError } from './errors'
import { HttpTransport, defaultFetch, systemClock } from './http'
import { parseLrc } from './lrc'
import type { ProviderContext } from './sources/context'
import {
  NETEASE_BASE_URL,
  getLyricsNetease,
  resolveAudioNetease,
  resolveCoverNetease,
  resolveMetadataNetease,
  searchNetease,
} from './sources/netease'
import {
  DEFAULT_TIMEOUT_MS,
  isMusicSource,
} from './types'
import type {
  GetLyricsOptions,
  LyricDocument,
  MusicClient,
  MusicRequestOptions,
  MusicRuntimeOptions,
  MusicSource,
  ParseLrcOptions,
  ResolveAudioOptions,
  ResolvedAudio,
  ResolvedCover,
  SearchOptions,
  Song,
  SongInput,
} from './types'

function assertSource(source: unknown): asserts source is MusicSource {
  if (!isMusicSource(source)) {
    throw new MusicError('invalid-input', `Unsupported music source: ${String(source)}`)
  }
}

function normalizeSongInput(song: SongInput): SongInput {
  if (!song || typeof song !== 'object') {
    throw new MusicError('invalid-input', 'song must be an object with source and id')
  }
  assertSource(song.source)
  const rawId: unknown = (song as { id?: unknown }).id
  const id = typeof rawId === 'number' && Number.isFinite(rawId)
    ? String(rawId)
    : typeof rawId === 'string' ? rawId.trim() : ''
  if (!id) throw new MusicError('invalid-input', `song.id is required for ${song.source}`, { source: song.source })
  return { ...song, id }
}

/** Builds a client bound to the given fetch/clock; no module-level mutable state is shared between clients. */
export function createMusicClient(runtime: MusicRuntimeOptions = {}): MusicClient {
  const clock = runtime.clock ?? systemClock
  const timeoutMs = typeof runtime.timeoutMs === 'number' && Number.isFinite(runtime.timeoutMs) && runtime.timeoutMs >= 0
    ? runtime.timeoutMs
    : DEFAULT_TIMEOUT_MS
  const neteaseBaseUrl = runtime.neteaseBaseUrl ?? NETEASE_BASE_URL
  const baseFetch = runtime.fetch ?? defaultFetch
  const neteaseOrigin = new URL(neteaseBaseUrl).origin
  const cookieScopedFetch = (rawUrl: string, init?: Parameters<typeof baseFetch>[1]) => {
    const cookie = runtime.getNeteaseCookie?.()
    if (!cookie || /[\r\n]/.test(cookie)) return baseFetch(rawUrl, init)
    try {
      if (new URL(rawUrl, neteaseBaseUrl).origin !== neteaseOrigin) return baseFetch(rawUrl, init)
    } catch {
      return baseFetch(rawUrl, init)
    }
    return baseFetch(rawUrl, { ...init, headers: { ...(init?.headers ?? {}), cookie } })
  }
  const http = new HttpTransport({
    fetch: cookieScopedFetch,
    clock,
    timeoutMs,
    maxRetries: runtime.maxRetries,
    retryDelayMs: runtime.retryDelayMs,
  })
  const ctx: ProviderContext = {
    http,
    neteaseBaseUrl,
  }

  const client: MusicClient = {
    async search(source, keyword, options: SearchOptions = {}) {
      assertSource(source)
      const query = typeof keyword === 'string' ? keyword.trim() : ''
      if (!query) return []
      return searchNetease(ctx, query, options)
    },

    async resolveMetadata(song, options: MusicRequestOptions = {}) {
      const input = normalizeSongInput(song)
      return resolveMetadataNetease(ctx, input, options)
    },

    async resolveAudio(song, options: ResolveAudioOptions = {}) {
      const input = normalizeSongInput(song)
      return resolveAudioNetease(ctx, input, options)
    },

    async resolveCover(song, options: MusicRequestOptions = {}) {
      const input = normalizeSongInput(song)
      return resolveCoverNetease(ctx, input, options)
    },

    async getLyrics(song, options: GetLyricsOptions = {}) {
      const input = normalizeSongInput(song)
      return getLyricsNetease(ctx, input, options)
    },

    parseLrc(text: string, options?: ParseLrcOptions) {
      return parseLrc(text, options)
    },
  }
  return client
}

let defaultClient: MusicClient | null = null

function getDefaultClient(): MusicClient {
  if (!defaultClient) defaultClient = createMusicClient()
  return defaultClient
}

/** Search one anonymous provider. Blank keywords return an empty list without a request. */
export function search(source: MusicSource, keyword: string, options?: SearchOptions): Promise<Song[]> {
  return getDefaultClient().search(source, keyword, options)
}

/** Resolve canonical metadata (Netease `/song/detail`; Meting fills gaps from the LRC header). */
export function resolveMetadata(song: SongInput, options?: MusicRequestOptions): Promise<Song> {
  return getDefaultClient().resolveMetadata(song, options)
}

/** Resolve a directly playable audio URL. */
export function resolveAudio(song: SongInput, options?: ResolveAudioOptions): Promise<ResolvedAudio> {
  return getDefaultClient().resolveAudio(song, options)
}

/** Resolve a final cover image URL. */
export function resolveCover(song: SongInput, options?: MusicRequestOptions): Promise<ResolvedCover> {
  return getDefaultClient().resolveCover(song, options)
}

/** Fetch lyrics as Folia-compatible lines; throws InstrumentalError for pure music / no timed lyric. */
export function getLyrics(song: SongInput, options?: GetLyricsOptions): Promise<LyricDocument> {
  return getDefaultClient().getLyrics(song, options)
}

export { parseLrc }
