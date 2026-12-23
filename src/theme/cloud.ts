/** Folia cloud theme lookup aligned with Folia-Lite AiCloudCache and cloud-cache-provider. */

import { createHash } from 'node:crypto'
import { createDefaultThemeSnapshot, deepFreeze } from './defaults'
import type {
  CloudThemeLookupOptions,
  CloudThemeSong,
  DualTheme,
  Theme,
  ThemeLookup,
  ThemeLookupResult,
  ThemeSnapshot,
  WordColorEntry,
} from './types'

export const CLOUD_BASE_URL = 'https://api.folia-ce.cn'
export const CACHE_SCHEMA = 'v1'
export const THEME_KIND = 'theme'
export const STAGE_KIND = 'stage'
export const DEFAULT_CLOUD_TIMEOUT_MS = 8000
export const MIN_EVIDENCE_LENGTH = 2
export const MAX_MATCHES = 5

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

/** Folia-Lite's NON_EVIDENCE list: words any song contains, so they prove nothing. */
const NON_EVIDENCE = new Set<string>([
  '我', '你', '他', '她', '它', '我们', '你们', '他们', '自己',
  '的', '了', '着', '过', '吗', '呢', '吧', '啊', '呀', '哦',
  '把', '被', '和', '与', '跟', '就', '都', '也', '还', '又', '再',
  '在', '是', '有', '没', '不', '很', '太', '最', '更', '会', '能',
  '这', '那', '这个', '那个', '什么', '怎么', '为什么', '一个', '一些',
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'is', 'are',
  'my', 'me', 'you', 'it', 'that', 'this',
])

const FONT_STYLES = new Set(['sans', 'serif', 'mono'])
const ANIMATION_INTENSITIES = new Set(['calm', 'normal', 'chaotic'])
const MD5_KEY = /^[a-f0-9]{32}$/

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

const nonEmptyString = (value: unknown): value is string => (
  typeof value === 'string' && value.trim().length > 0
)

/** MD5 as lowercase hex, over UTF-8 — the key format every Folia client writes. */
export function md5(value: string): string {
  return createHash('md5').update(value, 'utf8').digest('hex')
}

/**
 * Folia joins multiple artists with " / "; the cloud keys were written with "、".
 * Single artists pass through trimmed.
 */
export function artistKeyOf(artist: string | null | undefined): string {
  return String(artist ?? '')
    .split(/\s*\/\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .join('、')
}

/** Exact cache key: md5("v1\ntheme\n\n<title>\n<artist joined with 、>"); '' without a title. */
export function themeKey(songTitle: string | null | undefined, songArtist: string | null | undefined): string {
  const title = String(songTitle ?? '').trim()
  if (!title) return ''
  return md5(`${CACHE_SCHEMA}\n${THEME_KIND}\n\n${title}\n${artistKeyOf(songArtist)}`)
}

/** Lowercase and strip all whitespace: a stray space in LRC must not hide a keyword. */
export function flatten(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, '').toLowerCase()
}

/**
 * A candidate is this song only when every highlighted word is evidence (>=2 chars,
 * not a stopword) and every one of them occurs in the lyric text held locally.
 */
export function matchesLyric(words: readonly unknown[] | null | undefined, lyricText: string | null | undefined): boolean {
  const haystack = flatten(lyricText)
  if (!haystack) return false
  const evidence = [...new Set(
    (Array.isArray(words) ? words : [])
      .map((word) => (typeof word === 'string' ? flatten(word) : ''))
      .filter((word) => word.length >= MIN_EVIDENCE_LENGTH && !NON_EVIDENCE.has(word)),
  )]
  if (evidence.length === 0) return false
  return evidence.every((word) => haystack.includes(word))
}

/** AI-highlighted words from either payload shape: whole dual theme or payload.theme. */
export function extractHighlightWords(input: unknown): string[] {
  if (!isRecord(input)) return []
  const theme = isRecord(input.theme) ? input.theme : input
  const out: string[] = []
  const read = (value: unknown) => {
    if (!Array.isArray(value)) return
    for (const entry of value) {
      if (!isRecord(entry)) continue
      const word = typeof entry.word === 'string' ? entry.word.trim() : ''
      if (word && !out.includes(word)) out.push(word)
    }
  }
  read(theme.wordColors)
  if (isRecord(theme.light)) read(theme.light.wordColors)
  if (isRecord(theme.dark)) read(theme.dark.wordColors)
  return out
}

/** Valid { word, color } pairs from either payload shape (whole dual theme or payload.theme). */
export function extractWordColors(input: unknown): WordColorEntry[] {
  if (!isRecord(input)) return []
  const theme = isRecord(input.theme) ? input.theme : input
  const out: WordColorEntry[] = []
  const seen = new Set<string>()
  const read = (value: unknown) => {
    if (!Array.isArray(value)) return
    for (const entry of value) {
      if (!isRecord(entry)) continue
      if (!nonEmptyString(entry.word) || !nonEmptyString(entry.color)) continue
      const word = entry.word.trim()
      const color = entry.color.trim()
      const dedupe = `${word}\u0000${color}`
      if (seen.has(dedupe)) continue
      seen.add(dedupe)
      out.push({ word, color })
    }
  }
  read(theme.wordColors)
  if (isRecord(theme.light)) read(theme.light.wordColors)
  if (isRecord(theme.dark)) read(theme.dark.wordColors)
  return out
}

function sanitizeTheme(raw: unknown): Theme | null {
  if (!isRecord(raw)) return null
  const { name, backgroundColor, primaryColor, accentColor, secondaryColor, fontStyle, animationIntensity } = raw
  if (!nonEmptyString(name) || !nonEmptyString(backgroundColor) || !nonEmptyString(primaryColor)
    || !nonEmptyString(accentColor) || !nonEmptyString(secondaryColor)) return null
  if (typeof fontStyle !== 'string' || !FONT_STYLES.has(fontStyle)) return null
  if (typeof animationIntensity !== 'string' || !ANIMATION_INTENSITIES.has(animationIntensity)) return null

  const theme: Theme = {
    name: name.trim(),
    backgroundColor: backgroundColor.trim(),
    primaryColor: primaryColor.trim(),
    accentColor: accentColor.trim(),
    secondaryColor: secondaryColor.trim(),
    fontStyle: fontStyle as Theme['fontStyle'],
    animationIntensity: animationIntensity as Theme['animationIntensity'],
  }
  if (nonEmptyString(raw.fontFamily)) theme.fontFamily = raw.fontFamily.trim()
  if (Array.isArray(raw.fontFamilyStack)) {
    const stack = raw.fontFamilyStack.filter(nonEmptyString).map((item) => item.trim())
    if (stack.length > 0) theme.fontFamilyStack = stack
  }
  if (typeof raw.fontWeight === 'number' && Number.isFinite(raw.fontWeight)) theme.fontWeight = raw.fontWeight
  if (Array.isArray(raw.wordColors)) {
    const entries: WordColorEntry[] = []
    for (const entry of raw.wordColors) {
      if (!isRecord(entry) || !nonEmptyString(entry.word) || !nonEmptyString(entry.color)) continue
      entries.push({ word: entry.word.trim(), color: entry.color.trim() })
    }
    if (entries.length > 0) theme.wordColors = entries
  }
  if (Array.isArray(raw.lyricsIcons)) {
    const icons = raw.lyricsIcons.filter(nonEmptyString).map((icon) => icon.trim())
    if (icons.length > 0) theme.lyricsIcons = icons
  }
  if (nonEmptyString(raw.provider)) theme.provider = raw.provider.trim()
  if (nonEmptyString(raw.description)) theme.description = raw.description.trim()
  return theme
}

/** Strict DualTheme shape check; returns null (never throws) on malformed cloud input. */
export function parseDualTheme(raw: unknown): DualTheme | null {
  if (!isRecord(raw)) return null
  const light = sanitizeTheme(raw.light)
  const dark = sanitizeTheme(raw.dark)
  if (!light || !dark) return null
  return { light, dark }
}

/** Runtime guard: true when the value is a DualTheme with two complete Theme shapes. */
export function validateDualTheme(raw: unknown): raw is DualTheme {
  return parseDualTheme(raw) !== null
}

/** A cloud theme is only usable when at least one branch carries valid wordColors. */
export function hasWordColors(theme: DualTheme | null | undefined): boolean {
  if (!theme) return false
  return extractWordColors(theme).length > 0
}

/**
 * Extracts a DualTheme from an ai-cache payload.
 * `stage` keeps its theme on payload.theme; `theme` rows are either the dual theme
 * itself or wrapped in `.theme` (older rows wrap it too).
 */
export function themeFromPayload(payload: unknown, kind?: string): DualTheme | null {
  let value = payload
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (!isRecord(value)) return null
  if (kind === STAGE_KIND) {
    return parseDualTheme(value.theme)
  }
  if (isRecord(value.light) && isRecord(value.dark)) return parseDualTheme(value)
  if (isRecord(value.theme)) return parseDualTheme(value.theme)
  return null
}

function themeWordsOnly(theme: DualTheme): string[] {
  return extractHighlightWords(theme)
}

/** Lite's passesWordsCheck: an exact hit still has to pass evidence when lyrics exist. */
function passesWordsCheck(theme: DualTheme, lyricText: string): boolean {
  if (!lyricText.trim()) return true
  const words = themeWordsOnly(theme)
  if (words.length === 0) return true
  return matchesLyric(words, lyricText)
}

function snapshotWordColors(theme: DualTheme): WordColorEntry[] {
  const out: WordColorEntry[] = []
  const seen = new Set<string>()
  for (const entry of [...(theme.light.wordColors ?? []), ...(theme.dark.wordColors ?? [])]) {
    if (seen.has(entry.word)) continue
    seen.add(entry.word)
    out.push({ word: entry.word, color: entry.color })
  }
  return out
}

interface CloudSnapshotMeta {
  title: string
  artist: string
  via: 'exact' | 'stage' | 'theme'
  matched: 'exact' | 'words'
  key: string
  candidates: number
}

function createCloudSnapshot(theme: DualTheme, meta: CloudSnapshotMeta): ThemeSnapshot {
  const snapshot: ThemeSnapshot = {
    version: 1,
    source: 'cloud',
    via: meta.via,
    matched: meta.matched,
    key: meta.key,
    songTitle: meta.title,
    songArtist: meta.artist,
    theme,
    wordColors: snapshotWordColors(theme),
    reason: null,
    candidates: meta.candidates,
  }
  return deepFreeze(snapshot)
}

function defaultResult(
  status: ThemeLookupResult['status'],
  reason: string,
  title: string,
  artist: string,
  candidates: number,
  error?: string,
): ThemeLookupResult {
  return {
    status,
    snapshot: createDefaultThemeSnapshot({ songTitle: title, songArtist: artist, reason }),
    via: 'default',
    key: null,
    reason,
    candidates,
    ...(error ? { error } : {}),
  }
}

interface ResolvedOptions {
  enabled: boolean
  baseUrl: string
  timeoutMs: number
  fetchImpl: typeof fetch | undefined
  signal?: AbortSignal
}

function resolveOptions(options: CloudThemeLookupOptions): ResolvedOptions {
  const baseUrl = typeof options.baseUrl === 'string' && options.baseUrl.trim()
    ? options.baseUrl.trim().replace(/\/+$/, '')
    : CLOUD_BASE_URL
  const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_CLOUD_TIMEOUT_MS
  return {
    enabled: options.enabled !== false,
    baseUrl,
    timeoutMs,
    fetchImpl: options.fetch ?? (typeof fetch === 'function' ? fetch : undefined),
    signal: options.signal,
  }
}

type JsonReply =
  | { kind: 'data'; data: unknown }
  | { kind: 'http'; status: number }
  | { kind: 'network'; error: string }
  | { kind: 'invalid-json' }

async function requestJson(
  url: string,
  init: { method?: string; body?: string },
  opts: ResolvedOptions,
): Promise<JsonReply> {
  if (!opts.fetchImpl) return { kind: 'network', error: 'fetch is not available' }
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort()
    else opts.signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs)
  timer.unref?.()
  try {
    const response = await opts.fetchImpl(url, {
      method: init.method ?? 'GET',
      headers: init.body !== undefined
        ? { accept: 'application/json', 'content-type': 'application/json; charset=utf-8' }
        : { accept: 'application/json' },
      body: init.body,
      signal: controller.signal,
    })
    if (!response.ok) return { kind: 'http', status: response.status }
    const text = await response.text()
    if (text.length > MAX_RESPONSE_BYTES) return { kind: 'invalid-json' }
    try {
      return { kind: 'data', data: JSON.parse(text) }
    } catch {
      return { kind: 'invalid-json' }
    }
  } catch (error) {
    return { kind: 'network', error: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
  }
}

type ThemeFetch =
  | { kind: 'hit'; theme: DualTheme }
  | { kind: 'miss' }
  | { kind: 'invalid-theme' }
  | { kind: 'no-word-colors' }
  | { kind: 'http'; status: number }
  | { kind: 'network'; error: string }

async function fetchTheme(kind: 'theme' | 'stage', key: string, opts: ResolvedOptions): Promise<ThemeFetch> {
  if (!MD5_KEY.test(key)) return { kind: 'miss' }
  const reply = await requestJson(`${opts.baseUrl}/api/ai-cache/${kind}/${key}`, {}, opts)
  if (reply.kind === 'network') return reply
  if (reply.kind === 'invalid-json') return { kind: 'invalid-theme' }
  if (reply.kind === 'http') return reply.status >= 500 ? reply : { kind: 'miss' }
  const data = reply.data
  if (!isRecord(data)) return { kind: 'invalid-theme' }
  if (data.hit !== true) return { kind: 'miss' }
  if (!isRecord(data.entry)) return { kind: 'invalid-theme' }
  const theme = themeFromPayload(data.entry.payload, kind)
  if (!theme) return { kind: 'invalid-theme' }
  if (!hasWordColors(theme)) return { kind: 'no-word-colors' }
  return { kind: 'hit', theme }
}

interface Candidate {
  key: string
  words: string[]
}

type CandidateReply =
  | { kind: 'ok'; candidates: Candidate[] }
  | { kind: 'network'; error: string }
  | { kind: 'http'; status: number }
  | { kind: 'invalid' }

async function resolveCandidates(
  kind: 'theme' | 'stage',
  title: string,
  opts: ResolvedOptions,
): Promise<CandidateReply> {
  const reply = await requestJson(
    `${opts.baseUrl}/api/ai-cache/resolve`,
    { method: 'POST', body: JSON.stringify({ kind, songTitle: title }) },
    opts,
  )
  if (reply.kind === 'network') return reply
  if (reply.kind === 'http') return reply
  if (reply.kind === 'invalid-json') return { kind: 'invalid' }
  const data = reply.data
  if (!isRecord(data)) return { kind: 'invalid' }
  const list = Array.isArray(data.candidates) ? data.candidates : []
  const candidates: Candidate[] = []
  for (const raw of list) {
    if (!isRecord(raw)) continue
    const key = typeof raw.key === 'string' ? raw.key.trim().toLowerCase() : ''
    if (!MD5_KEY.test(key)) continue
    const words: string[] = []
    if (Array.isArray(raw.words)) {
      for (const item of raw.words) {
        const word = typeof item === 'string' ? item.trim() : ''
        if (word && !words.includes(word)) words.push(word)
      }
    }
    candidates.push({ key, words })
  }
  return { kind: 'ok', candidates }
}

/** Queries the public Folia AI cache: exact theme key, then stage/theme candidates guarded by lyric evidence. */
export async function lookupCloudTheme(
  song: CloudThemeSong,
  options: CloudThemeLookupOptions = {},
): Promise<ThemeLookupResult> {
  const opts = resolveOptions(options)
  const title = String(song?.title ?? '').trim()
  const artist = String(song?.artist ?? '').trim()
  const lyricText = String(song?.lyricText ?? '')

  if (!opts.enabled) return defaultResult('disabled', 'disabled', title, artist, 0)
  if (!title) return defaultResult('miss', 'no-title', title, artist, 0)

  try {
    const exactKey = themeKey(title, artist)
    let networkError: string | null = null
    let sawHttpFailure = false
    let exactRejected: string | null = null
    let evidenceRejected = false

    // 1) exact key — only `theme` kind is keyed this way.
    const exact = await fetchTheme('theme', exactKey, opts)
    if (exact.kind === 'hit') {
      if (passesWordsCheck(exact.theme, lyricText)) {
        const snapshot = createCloudSnapshot(exact.theme, {
          title, artist, via: 'exact', matched: 'exact', key: exactKey, candidates: 1,
        })
        return { status: 'hit', snapshot, via: 'exact', key: exactKey, reason: null, candidates: 1 }
      }
      exactRejected = 'evidence-mismatch'
    } else if (exact.kind === 'no-word-colors') {
      exactRejected = 'no-word-colors'
    } else if (exact.kind === 'invalid-theme') {
      exactRejected = 'invalid-theme'
    } else if (exact.kind === 'network') {
      networkError = exact.error
    } else if (exact.kind === 'http') {
      sawHttpFailure = true
    }

    // 2) title candidates: stage first (most cloud rows live there), then theme.
    // The first evidence-backed candidate with a usable theme wins and returns at once
    // (the same short-circuit cloud-cache-provider uses); MAX_MATCHES bounds the attempts.
    let matchedAttempts = 0
    for (const kind of [STAGE_KIND, THEME_KIND] as const) {
      if (matchedAttempts >= MAX_MATCHES) break
      const resolved = await resolveCandidates(kind, title, opts)
      if (resolved.kind === 'network') {
        networkError ??= resolved.error
        continue
      }
      if (resolved.kind === 'http') {
        if (resolved.status >= 500) sawHttpFailure = true
        continue
      }
      if (resolved.kind !== 'ok') continue
      for (const candidate of resolved.candidates) {
        if (matchedAttempts >= MAX_MATCHES) break
        if (!matchesLyric(candidate.words, lyricText)) {
          evidenceRejected = true
          continue
        }
        matchedAttempts += 1
        const fetched = await fetchTheme(kind, candidate.key, opts)
        if (fetched.kind === 'hit') {
          const snapshot = createCloudSnapshot(fetched.theme, {
            title, artist, via: kind, matched: 'words', key: candidate.key, candidates: 1,
          })
          return {
            status: 'hit', snapshot, via: kind, key: candidate.key, reason: null, candidates: 1,
          }
        } else if (fetched.kind === 'network') {
          networkError ??= fetched.error
        } else if (fetched.kind === 'http') {
          if (fetched.status >= 500) sawHttpFailure = true
        }
      }
    }

    if (networkError) return defaultResult('unavailable', 'network', title, artist, 0, networkError)
    if (sawHttpFailure) return defaultResult('unavailable', 'http-error', title, artist, 0)
    return defaultResult('miss', exactRejected ?? (evidenceRejected ? 'evidence-mismatch' : 'miss'), title, artist, 0)
  } catch (error) {
    return defaultResult(
      'unavailable', 'error', title, artist, 0,
      error instanceof Error ? error.message : String(error),
    )
  }
}

/** Cached lookup helper: 2-minute TTL, at most 50 songs; unavailable results are never cached. */
export function createThemeLookup(options: CloudThemeLookupOptions = {}): ThemeLookup {
  const ttl = typeof options.cacheTtlMs === 'number' && Number.isFinite(options.cacheTtlMs) ? options.cacheTtlMs : 120_000
  const now = options.now ?? Date.now
  const cache = new Map<string, { at: number; result: ThemeLookupResult }>()
  const lookupKeyOf = (song: CloudThemeSong) => {
    const lyric = String(song?.lyricText ?? '')
    return `${String(song?.title ?? '').trim()}|${String(song?.artist ?? '').trim()}|${lyric.length}|${md5(lyric.slice(0, 512))}`
  }
  return {
    async lookup(song) {
      if (options.cache === false || ttl <= 0) return lookupCloudTheme(song, options)
      const cacheKey = lookupKeyOf(song)
      const cached = cache.get(cacheKey)
      if (cached && now() - cached.at < ttl) return cached.result
      const result = await lookupCloudTheme(song, options)
      if (result.status !== 'unavailable') {
        if (cache.size >= 50) {
          const oldest = cache.keys().next().value
          if (oldest !== undefined) cache.delete(oldest)
        }
        cache.set(cacheKey, { at: now(), result })
      }
      return result
    },
    clearCache() {
      cache.clear()
    },
  }
}
