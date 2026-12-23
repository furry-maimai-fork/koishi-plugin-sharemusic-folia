/**
 * Typed facade over the verbatim upstream ShareMusic theme port in legacy-theme.ts.
 * The port keeps upstream's OKLCH palette selection, glass material math, edge palette,
 * contrast checks and generated SVG flow/bridge gradients unchanged.
 */
import {
  catalogThemeFromPixels as upstreamCatalogThemeFromPixels,
  edgePaletteFromPixels as upstreamEdgePaletteFromPixels,
  hue as upstreamHue,
  musicTheme as upstreamMusicTheme,
  paletteFromPixels as upstreamPaletteFromPixels,
  themeFromPalette as upstreamThemeFromPalette,
} from './legacy-theme'

export type Rgb = [number, number, number]

export interface RegionMetrics {
  avgRgb: Rgb
  avgLum: number
  avgChroma: number
  texture: number
  darkestRgb: Rgb
  brightestRgb: Rgb
}

export interface ThemeFromPaletteOptions {
  edges?: Rgb[]
  tabPalette?: [Rgb, Rgb]
  regionMetrics?: { body?: RegionMetrics | null } | null
}

export interface GlassMaterial {
  density: number
  satPct: number
  brightness: number
  frameAlpha: number
  cardAlpha: number
  elevatedAlpha: number
  tabAlpha: number
  recessedAlpha: number
}

/** The fields consumed by the original templates and useful to callers for inspection. */
export interface MusicTheme {
  [key: string]: unknown
  background: string
  backgroundSecondary: string
  backgroundEnd: string
  backgroundFlow: string
  backgroundBridge: string
  bridge: string
  surface: string
  tone: 'light' | 'dark'
  text: string
  accent: string
  detail: string
  cardAccent: string
  cardDetail: string
  lyricInk: string
  lyricAlt: string
  glass: GlassMaterial
  catalog: { title: string; detail: string; text: string; header: string; tab: string; card: string }
}

export const hue = (color: readonly number[]): number => upstreamHue(color as number[]) as number

export const paletteFromPixels = (pixels: Uint8Array | readonly number[], ...backgrounds: Rgb[]): [Rgb, Rgb] =>
  upstreamPaletteFromPixels(pixels, ...backgrounds) as [Rgb, Rgb]

export const edgePaletteFromPixels = (pixels: Uint8Array | readonly number[], width = 48): Rgb[] =>
  upstreamEdgePaletteFromPixels(pixels, width) as Rgb[]

export const catalogThemeFromPixels = (pixels: Uint8Array | readonly number[]): MusicTheme['catalog'] =>
  upstreamCatalogThemeFromPixels(pixels) as MusicTheme['catalog']

export const themeFromPalette = (
  palette: [Rgb, Rgb] = [[112, 145, 130], [112, 145, 130]],
  edge: Rgb = palette[0],
  headingPalette: [Rgb, Rgb] = [[18, 32, 27], [27, 29, 41]],
  cardPalette: [Rgb, Rgb] = [[246, 245, 240], [246, 245, 240]],
  selectedOpacity?: number,
  options: ThemeFromPaletteOptions = {},
): MusicTheme => upstreamThemeFromPalette(
  palette as any,
  edge as any,
  headingPalette as any,
  cardPalette as any,
  selectedOpacity,
  options as any,
) as MusicTheme

/**
 * Extract ShareMusic's palette from cover bytes with FFmpeg (upstream algorithm).
 * Missing/invalid cover or unavailable FFmpeg uses ShareMusic's original gray-green fallback.
 */
export const musicTheme = async (image?: Buffer | string): Promise<MusicTheme> =>
  upstreamMusicTheme(image) as Promise<MusicTheme>
