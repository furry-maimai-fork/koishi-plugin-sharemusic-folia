/** Theme data model shared by the cloud lookup, the default fallback and the renderer handoff. */

export type ThemeFontStyle = 'sans' | 'serif' | 'mono'
export type ThemeAnimationIntensity = 'calm' | 'normal' | 'chaotic'

export interface WordColorEntry {
  word: string
  color: string
}

/** Folia's Theme shape (src/types.ts in folia-major). */
export interface Theme {
  name: string
  backgroundColor: string
  primaryColor: string
  accentColor: string
  secondaryColor: string
  fontStyle: ThemeFontStyle
  fontFamily?: string
  fontFamilyStack?: string[]
  fontWeight?: number
  animationIntensity: ThemeAnimationIntensity
  wordColors?: WordColorEntry[]
  lyricsIcons?: string[]
  provider?: string
  description?: string
}

export interface DualTheme {
  light: Theme
  dark: Theme
}

export type ThemeBranch = 'light' | 'dark'
export type ThemeSource = 'cloud' | 'default'
export type ThemeResolvedVia = 'exact' | 'stage' | 'theme' | 'default'
export type ThemeMatchKind = 'exact' | 'words' | 'default'
export type ThemeLookupStatus = 'hit' | 'miss' | 'unavailable' | 'disabled'

/**
 * Immutable, JSON-serializable theme decided once per song/render (never per frame).
 * `theme` always holds both branches with the full Folia Theme shape, including on
 * the default fallback. `wordColors` is the de-duplicated light+dark union for
 * inspection/evidence; renderers should color with `theme[light|dark].wordColors`.
 */
export interface ThemeSnapshot {
  readonly version: 1
  readonly source: ThemeSource
  readonly via: ThemeResolvedVia
  readonly matched: ThemeMatchKind
  readonly key: string | null
  readonly songTitle: string
  readonly songArtist: string
  readonly theme: DualTheme
  readonly wordColors: readonly WordColorEntry[]
  readonly reason: string | null
  readonly candidates?: number
}

export interface CloudThemeSong {
  title?: string | null
  artist?: string | null
  lyricText?: string | null
}

export interface CloudThemeLookupOptions {
  /** `false` skips all network work and returns the default snapshot with reason 'disabled'. */
  enabled?: boolean
  /** Defaults to https://api.folia-ce.cn. */
  baseUrl?: string
  /** Per-request timeout; defaults to 8000 ms. */
  timeoutMs?: number
  /** Injectable fetch for offline tests. */
  fetch?: typeof fetch
  signal?: AbortSignal
  /** Only used by createThemeLookup. */
  now?: () => number
  cacheTtlMs?: number
  cache?: boolean
}

export interface ThemeLookupResult {
  status: ThemeLookupStatus
  /** Always a valid, frozen snapshot: cloud theme on a hit, declared Folia default otherwise. */
  snapshot: ThemeSnapshot
  via: ThemeResolvedVia
  key: string | null
  reason: string | null
  candidates: number
  error?: string
}

export interface ThemeLookup {
  lookup(song: CloudThemeSong): Promise<ThemeLookupResult>
  clearCache(): void
}
