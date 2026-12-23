/** Public API of the Folia cloud theme lookup, declared default fallback and keyword word coloring. */

export * from './types'
export {
  DEFAULT_THEME,
  DAYLIGHT_THEME,
  DEFAULT_DUAL_THEME,
  cloneTheme,
  createDefaultThemeSnapshot,
  deepFreeze,
  type DefaultThemeSnapshotOptions,
} from './defaults'
export {
  CLOUD_BASE_URL,
  CACHE_SCHEMA,
  THEME_KIND,
  STAGE_KIND,
  DEFAULT_CLOUD_TIMEOUT_MS,
  MIN_EVIDENCE_LENGTH,
  MAX_MATCHES,
  md5,
  artistKeyOf,
  themeKey,
  flatten,
  matchesLyric,
  extractHighlightWords,
  extractWordColors,
  parseDualTheme,
  validateDualTheme,
  hasWordColors,
  themeFromPayload,
  lookupCloudTheme,
  createThemeLookup,
} from './cloud'
export {
  prepareWordColorMatchers,
  buildWordColorRangesFromMatchers,
  buildWordColorRanges,
  resolveWordColor,
  resolveTokenColorMap,
  type WordColorToken,
  type WordColorRange,
  type WordColorMatcher,
  type WordColorCjkMatchMode,
} from './wordColoring'

import type { Theme, ThemeBranch, ThemeSnapshot } from './types'

/** The frozen Theme for the chosen light/dark branch; always a full Folia Theme shape. */
export function getThemeForMode(snapshot: ThemeSnapshot, mode: ThemeBranch): Theme {
  return snapshot.theme[mode]
}
