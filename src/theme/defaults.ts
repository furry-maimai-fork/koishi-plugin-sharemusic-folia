/** Folia's declared default themes (folia-major src/services/baseThemes.ts) and the default snapshot. */

import type { DualTheme, Theme, ThemeSnapshot, WordColorEntry } from './types'

/** Recursively freezes plain data so a handed-out snapshot cannot be mutated by any consumer. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Reflect.ownKeys(value)) {
      deepFreeze((value as Record<PropertyKey, unknown>)[key])
    }
  }
  return value
}

// 午夜墨染 — Folia's built-in default preset.
const defaultTheme: Theme = {
  name: 'Midnight Default',
  backgroundColor: '#09090b',
  primaryColor: '#f4f4f5',
  accentColor: '#f4f4f5',
  secondaryColor: '#71717a',
  fontStyle: 'sans',
  animationIntensity: 'normal',
}

// 日光素白 — the light half of Folia's base dual theme.
const daylightTheme: Theme = {
  name: 'Daylight Default',
  backgroundColor: '#f5f5f4',
  primaryColor: '#1c1917',
  accentColor: '#ea580c',
  secondaryColor: '#44403c',
  fontStyle: 'sans',
  animationIntensity: 'normal',
}

export const DEFAULT_THEME: Theme = Object.freeze(defaultTheme)
export const DAYLIGHT_THEME: Theme = Object.freeze(daylightTheme)
export const DEFAULT_DUAL_THEME: DualTheme = Object.freeze({
  light: DAYLIGHT_THEME,
  dark: DEFAULT_THEME,
})

/** Copies a theme, cloning its arrays/entries so snapshots never share mutable state. */
export function cloneTheme(theme: Theme): Theme {
  const out: Theme = { ...theme }
  if (theme.fontFamilyStack) out.fontFamilyStack = [...theme.fontFamilyStack]
  if (theme.wordColors) out.wordColors = theme.wordColors.map((entry) => ({ ...entry }))
  if (theme.lyricsIcons) out.lyricsIcons = [...theme.lyricsIcons]
  return out
}

export interface DefaultThemeSnapshotOptions {
  songTitle?: string | null
  songArtist?: string | null
  reason?: string | null
}

/** The explicit fallback: Folia's base dual theme (two complete Theme shapes), frozen. */
export function createDefaultThemeSnapshot(options: DefaultThemeSnapshotOptions = {}): ThemeSnapshot {
  const theme: DualTheme = {
    light: cloneTheme(DAYLIGHT_THEME),
    dark: cloneTheme(DEFAULT_THEME),
  }
  const snapshot: ThemeSnapshot = {
    version: 1,
    source: 'default',
    via: 'default',
    matched: 'default',
    key: null,
    songTitle: String(options.songTitle ?? '').trim(),
    songArtist: String(options.songArtist ?? '').trim(),
    theme,
    wordColors: [] as readonly WordColorEntry[],
    reason: options.reason ?? null,
  }
  return deepFreeze(snapshot)
}
