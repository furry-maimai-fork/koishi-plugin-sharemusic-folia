/** Anonymous music layer entry point: Netease + QQ/Kugou search, streams, covers, metadata and Folia lyric lines. */

export * from './types'
export * from './errors'
export {
  INTERLUDE_FULL_TEXT,
  attachInterludes,
  buildTimedWords,
  estimateLrcLineEndTime,
  matchAlternateTexts,
  parseLrc,
  parseTimedAlternateEntries,
  splitLyricGraphemes,
} from './lrc'
export type { TimedTextEntry } from './lrc'
export {
  assertLyricallyRenderable,
  detectExplicitInstrumentalMarker,
  hasTimedLyrics,
  isPureMusicLyricText,
  isTimedNonEmptyLyric,
  normalizeToleranceMs,
} from './instrumental'
export type { TimedLyricCheckOptions } from './instrumental'
export { normalizeDurationMs } from './duration'
export { artistNames } from './util'
export {
  createMusicClient,
  getLyrics,
  parseLrc as parseLrcDocument,
  resolveAudio,
  resolveCover,
  resolveMetadata,
  search,
} from './client'
export { defaultFetch, systemClock } from './http'
export { NETEASE_BASE_URL } from './sources/netease'
