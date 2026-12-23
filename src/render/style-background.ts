/** Styles that need Folia's theme backdrop even when the global default is transparent. */
export function styleRequiresThemeBackground(styleMode: string): boolean {
  const mode = String(styleMode || '').toLowerCase()
  // Every local mod (including the mist/fog style) depends on a host backdrop. Nebbia is the
  // builtin mist-fog style whose particles are designed to be composited over the theme.
  return mode.startsWith('mod:') || mode === 'nebbia' || /(?:nebula|mist|fog|wufa|雾|霭|霾)/u.test(mode)
}

export function effectiveBackgroundMode(configBackground: 'theme' | 'transparent', styleMode: string): 'theme' | 'none' {
  return configBackground === 'theme' || styleRequiresThemeBackground(styleMode) ? 'theme' : 'none'
}
