/** Styles that need Folia's theme backdrop even when the global default is transparent. */
export function styleRequiresThemeBackground(styleMode: string): boolean {
  const mode = String(styleMode || '').toLowerCase()
  // Every local mod (including the mist/fog style) depends on a host backdrop. Nebbia is the
  // builtin mist-fog style whose particles are designed to be composited over the theme.
  return mode.startsWith('mod:') || mode === 'nebbia' || /(?:nebula|mist|fog|wufa|雾|霭|霾)/u.test(mode)
}

/** Dedicated readable mist backdrop for Nebbia (it is intentionally almost transparent on its own). */
export const NEBBIA_BACKDROP_CSS = 'radial-gradient(ellipse at 22% 28%, rgba(255,255,255,.96) 0%, rgba(232,244,252,.78) 31%, rgba(232,244,252,0) 66%), radial-gradient(ellipse at 82% 75%, rgba(222,207,242,.76) 0%, rgba(213,205,238,.45) 36%, rgba(213,205,238,0) 69%), linear-gradient(135deg, #bed2e4 0%, #e7f0f7 47%, #cfcbe3 100%)'

export function isNebbiaStyle(styleMode: string): boolean {
  return String(styleMode || '').toLowerCase() === 'nebbia'
}

export function effectiveBackgroundMode(configBackground: 'theme' | 'transparent', styleMode: string): 'theme' | 'none' {
  if (isNebbiaStyle(styleMode)) return 'none'
  return configBackground === 'theme' || styleRequiresThemeBackground(styleMode) ? 'theme' : 'none'
}
