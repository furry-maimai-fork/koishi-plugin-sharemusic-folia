/** Small normalization helpers shared by the provider adapters. */

import type { Artist, Song } from './types'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value
  }
  return ''
}

/** Splits the author strings the anonymous list APIs return ("周杰伦", "林俊杰 / 周杰伦", "A、B"). */
export function parseArtistNames(value: unknown): Artist[] {
  if (typeof value !== 'string') return []
  const seen = new Set<string>()
  const artists: Artist[] = []
  for (const part of value.split(/\s*[/、,，]\s*/)) {
    const name = part.trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    artists.push({ name })
  }
  return artists
}

export function artistNames(song: Pick<Song, 'artists'>): string[] {
  if (!Array.isArray(song.artists)) return []
  return song.artists
    .map((artist) => (artist && typeof artist.name === 'string' ? artist.name.trim() : ''))
    .filter(Boolean)
}

export function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}
