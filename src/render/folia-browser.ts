/**
 * Real Folia offline renderer: drives Folia's own vendored export runtime
 * (vendor/folia-runtime/dist/mod-export.html) in a headless Chromium/Edge on CPU.
 *
 * One renderer owns a localhost static server plus one browser page. Callers
 * normalize their lyrics/theme/mod descriptors, `configure` the page once,
 * then ask for real frames (`captureFramePng(tSec)` for the FFmpeg pipeline or
 * `captureFrame` for PNG / raw RGBA). `capturePreview` picks one random lyric
 * line, warms the real animations up at that timestamp and captures one frame.
 */

import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { unzipSync } from 'fflate'
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core'

declare global {
  interface Window {
    __foliaExportClock?: { realNow(): number; now(): number; advance(ms: number): void; setTime(seconds: number): void }
    __foliaModExport?: {
      configure(config: unknown): Promise<{ ok: boolean; error?: string }>
    renderFrame(tSec: number, audio?: FoliaAudioFrame | null): Promise<void>
    armOpeningFlight?: () => void
      dispose?: () => void
    }
  }
}

/** Real audio-reactive values passed to the export page for one video frame. */
export interface FoliaAudioFrame {
  power: number
  bass: number
  lowMid: number
  mid: number
  vocal: number
  treble: number
  /** Base64-encoded 1024 analyser magnitude bins (Uint8). */
  spectrum: string
}

// ---------------------------------------------------------------------------
// Types (structurally compatible with Folia's Line / Theme / ModRuntimeInfo)
// ---------------------------------------------------------------------------

export interface FoliaWord {
  text: string
  startTime: number
  endTime: number
  [key: string]: unknown
}

export interface FoliaLine {
  words: FoliaWord[]
  startTime: number
  endTime: number
  fullText: string
  translation?: string
  romanization?: string
  id?: string
  isChorus?: boolean
  [key: string]: unknown
}

export interface FoliaTheme {
  name: string
  backgroundColor: string
  primaryColor: string
  accentColor: string
  secondaryColor: string
  fontStyle: 'sans' | 'serif' | 'mono'
  fontFamily?: string
  fontFamilyStack?: string[]
  fontWeight?: number
  animationIntensity: 'calm' | 'normal' | 'chaotic'
  wordColors?: Array<{ word: string; color: string }>
  lyricsIcons?: string[]
  provider?: string
  description?: string
}

export type FoliaBackgroundMode = 'none' | 'theme'

export interface FoliaSongMeta {
  title?: string | null
  artist?: string | null
  duration?: number | null
  [key: string]: unknown
}

/** Shape accepted by the vendored export page's `configure`. */
export interface FoliaExportConfig {
  lyricData: { lines: FoliaLine[] } | null
  visualizerMode: string
  visualizerTunings?: Record<string, unknown> | null
  theme: FoliaTheme | null
  songMeta: FoliaSongMeta | null
  /** Stable song identity for styles whose timeline is keyed on a song change (Diorama). */
  seed: string | number | null
  coverUrl?: string | null
  startSec: number
  backgroundMode: FoliaBackgroundMode
  transparent: boolean
  modClients: FoliaModClientDescriptor[]
  foliumParams: Record<string, Record<string, unknown>>
}

/** What a caller passes to `renderer.configure(...)`. */
export interface FoliaRenderRequest {
  /** Folia Line[] or simplified timed lines; `lyricData.lines` is also accepted. */
  lines?: ReadonlyArray<LyricLineInput>
  lyricData?: { lines?: ReadonlyArray<LyricLineInput> } | null
  visualizerMode?: string
  theme?: Partial<FoliaTheme> | { light?: Partial<FoliaTheme> | null; dark?: Partial<FoliaTheme> | null } | null
  songMeta?: FoliaSongMeta | null
  /** Stable song identity; changing it starts the style's song-change transition. */
  seed?: string | number | null
  /** Downloaded song artwork as a data URL; some visualizers draw it as their background/avatar. */
  coverUrl?: string | null
  startSec?: number
  /** 'theme' paints the theme's opaque background; 'none' keeps alpha transparent. Defaults to 'theme'. */
  backgroundMode?: FoliaBackgroundMode
  transparent?: boolean
  visualizerTunings?: Record<string, unknown> | null
  foliumParams?: Record<string, Record<string, unknown>> | null
  modClients?: ReadonlyArray<FoliaModClientSource> | null
}

export interface LyricWordInput {
  text?: unknown
  startTime?: unknown
  endTime?: unknown
  [key: string]: unknown
}

export interface LyricLineInput {
  startTime?: unknown
  endTime?: unknown
  fullText?: unknown
  text?: unknown
  words?: ReadonlyArray<LyricWordInput> | null
  translation?: unknown
  romanization?: unknown
  [key: string]: unknown
}

export interface FoliaModClientSource {
  id: string
  name?: string | null
  version?: string | null
  author?: string | null
  description?: string | null
  client?: string | null
  clientUrl?: string | null
  dir?: string | null
  status?: string | null
  loadOrder?: number | null
  contexts?: string[] | null
  kind?: string | null
  folium?: 1 | 2 | null
  permissions?: string[] | null
  experimental?: string[] | null
  embedOrigins?: string[] | null
  folia?: string | null
  hasMain?: boolean
  [key: string]: unknown
}

/** Descriptor the export runtime consumes in `modClients` (subset of Folia's ModRuntimeInfo). */
export interface FoliaModClientDescriptor {
  id: string
  name: string
  version: string | null
  author: string | null
  description: string | null
  permissions: string[]
  status: 'loaded'
  error: null
  enabled: boolean
  trustStale: boolean
  signature: Record<string, unknown>
  devSource: boolean
  experimental: string[]
  embedOrigins: string[]
  folia: string | null
  hasMain: boolean
  clientUrl: string
  loadOrder?: number | null
  contexts?: string[]
  kind?: string
  folium: 1 | 2
  tier: 'user'
  mainState: 'none'
  uninstallable: boolean
  warnings?: string[]
}

export class FoliaRenderError extends Error {
  readonly code: string
  readonly detail?: unknown

  constructor(code: string, message: string, detail?: unknown) {
    super(message)
    this.name = 'FoliaRenderError'
    this.code = code
    this.detail = detail
  }
}

// ---------------------------------------------------------------------------
// Pure normalization helpers
// ---------------------------------------------------------------------------

export const DEFAULT_FOLIA_THEME: FoliaTheme = {
  name: 'Midnight Default',
  backgroundColor: '#09090b',
  primaryColor: '#f4f4f5',
  accentColor: '#f4f4f5',
  secondaryColor: '#71717a',
  fontStyle: 'sans',
  animationIntensity: 'normal',
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const asFiniteNumber = (value: unknown): number | null => {
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : null
}

const nonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

/** Merge a partial or dual (light/dark) theme into a complete theme for the runtime. */
export function normalizeTheme(input?: unknown): FoliaTheme {
  let source: Record<string, unknown> = {}
  if (isRecord(input)) {
    const dual = input as { light?: unknown; dark?: unknown }
    if (!('primaryColor' in input) && (isRecord(dual.dark) || isRecord(dual.light))) {
      source = isRecord(dual.dark) ? dual.dark : (dual.light as Record<string, unknown>)
    } else {
      source = input
    }
  }
  const pick = (key: 'name' | 'backgroundColor' | 'primaryColor' | 'accentColor' | 'secondaryColor'): string =>
    nonEmptyString(source[key]) ?? DEFAULT_FOLIA_THEME[key]
  const fontStyle = source.fontStyle === 'serif' || source.fontStyle === 'mono' || source.fontStyle === 'sans'
    ? source.fontStyle
    : DEFAULT_FOLIA_THEME.fontStyle
  const animationIntensity = source.animationIntensity === 'calm' || source.animationIntensity === 'chaotic' || source.animationIntensity === 'normal'
    ? source.animationIntensity
    : DEFAULT_FOLIA_THEME.animationIntensity
  const theme: FoliaTheme = {
    name: pick('name'),
    backgroundColor: pick('backgroundColor'),
    primaryColor: pick('primaryColor'),
    accentColor: pick('accentColor'),
    secondaryColor: pick('secondaryColor'),
    fontStyle,
    animationIntensity,
  }
  const fontFamily = nonEmptyString(source.fontFamily)
  if (fontFamily) theme.fontFamily = fontFamily
  if (Array.isArray(source.fontFamilyStack)) {
    theme.fontFamilyStack = source.fontFamilyStack.filter((item): item is string => typeof item === 'string')
  }
  const fontWeight = asFiniteNumber(source.fontWeight)
  if (fontWeight !== null) theme.fontWeight = Math.min(900, Math.max(100, Math.round(fontWeight)))
  if (Array.isArray(source.wordColors)) {
    const wordColors = source.wordColors.flatMap((entry) => {
      if (!isRecord(entry)) return []
      const word = nonEmptyString(entry.word)
      const color = nonEmptyString(entry.color)
      return word && color ? [{ word, color }] : []
    })
    if (wordColors.length > 0) theme.wordColors = wordColors
  }
  if (Array.isArray(source.lyricsIcons)) {
    theme.lyricsIcons = source.lyricsIcons.filter((item): item is string => typeof item === 'string')
  }
  const provider = nonEmptyString(source.provider)
  if (provider) theme.provider = provider
  const description = nonEmptyString(source.description)
  if (description) theme.description = description
  return theme
}

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/**
 * Split lyric text into Folia word tokens without dropping anything: runs of
 * letters/numbers stay one word (trailing whitespace attaches to the word),
 * CJK characters and punctuation become their own tokens.
 * `tokens.join('') === text` always holds.
 */
export function segmentLyricText(text: string): string[] {
  const tokens: string[] = []
  let buffer = ''
  const flush = () => {
    if (buffer) {
      tokens.push(buffer)
      buffer = ''
    }
  }
  for (const char of text) {
    if (/\s/u.test(char)) {
      buffer += char
      flush()
    } else if (CJK_CHAR.test(char)) {
      flush()
      tokens.push(char)
    } else if (/[\p{L}\p{N}\p{M}]/u.test(char)) {
      buffer += char
    } else {
      flush()
      tokens.push(char)
    }
  }
  flush()
  return tokens
}

const tokenWeight = (text: string): number => Math.max(1, Array.from(text).length)

const buildProportionalWords = (tokens: string[], startTime: number, endTime: number): FoliaWord[] => {
  const weights = tokens.map(tokenWeight)
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1
  const span = Math.max(0, endTime - startTime)
  let cursor = startTime
  return tokens.map((text, index) => {
    const wordStart = cursor
    const isLast = index === tokens.length - 1
    const wordEnd = isLast ? endTime : Math.min(endTime, wordStart + (span * weights[index]) / total)
    cursor = wordEnd
    return { text, startTime: wordStart, endTime: Math.max(wordStart, wordEnd) }
  })
}

/**
 * Normalize caller lines into real Folia Line[]: finite sorted time windows,
 * word-level timings (derived proportionally when missing) and a fullText that
 * is always a string. Invalid or zero-length lines are dropped.
 */
export function normalizeLyricLines(input: ReadonlyArray<LyricLineInput> | null | undefined): FoliaLine[] {
  if (!Array.isArray(input)) return []
  const indexed: Array<{ line: FoliaLine; order: number }> = []
  input.forEach((raw, order) => {
    if (!isRecord(raw)) return
    const rawStart = asFiniteNumber(raw.startTime)
    const rawEnd = asFiniteNumber(raw.endTime)
    if (rawStart === null || rawEnd === null) return
    const startTime = Math.max(0, rawStart)
    const endTime = rawEnd
    if (!(endTime > startTime)) return

    const rawWords = Array.isArray(raw.words) ? raw.words : []
    let words: FoliaWord[] = rawWords.flatMap((word) => {
      if (!isRecord(word) || typeof word.text !== 'string' || word.text.length === 0) return []
      const wordStart = asFiniteNumber(word.startTime)
      const wordEnd = asFiniteNumber(word.endTime)
      return [{
        ...word,
        text: word.text,
        startTime: wordStart === null ? Number.NaN : wordStart,
        endTime: wordEnd === null ? Number.NaN : wordEnd,
      }]
    })

    let fullText = typeof raw.fullText === 'string'
      ? raw.fullText
      : typeof raw.text === 'string'
        ? raw.text
        : words.map((word) => word.text).join('')

    if (words.length === 0) {
      const tokens = segmentLyricText(fullText)
      words = tokens.length > 0 ? buildProportionalWords(tokens, startTime, endTime) : [{ text: fullText, startTime, endTime }]
    }

    // Fill missing word timings proportionally over the line window; clamp to it.
    const weights = words.map((word) => tokenWeight(word.text))
    const total = weights.reduce((sum, weight) => sum + weight, 0) || 1
    const span = endTime - startTime
    let cursor = startTime
    words = words.map((word, index) => {
      const slotStart = cursor
      const slotEnd = index === words.length - 1 ? endTime : Math.min(endTime, slotStart + (span * weights[index]) / total)
      cursor = slotEnd
      const valid = Number.isFinite(word.startTime) && Number.isFinite(word.endTime) && word.endTime >= word.startTime
      const wordStart = valid ? Math.min(endTime, Math.max(startTime, word.startTime)) : slotStart
      const wordEnd = valid ? Math.min(endTime, Math.max(wordStart, word.endTime)) : Math.max(slotStart, slotEnd)
      return { ...word, startTime: wordStart, endTime: wordEnd }
    })

    if (typeof raw.fullText !== 'string' && typeof raw.text === 'string') fullText = raw.text
    const line: FoliaLine = {
      ...raw,
      words,
      startTime,
      endTime,
      fullText,
    }
    if (typeof raw.translation === 'string') line.translation = raw.translation
    indexed.push({ line, order })
  })
  indexed.sort((left, right) => left.line.startTime - right.line.startTime || left.order - right.order)
  return indexed.map((entry) => entry.line)
}

/** Index of the active line at a timestamp, mirroring the export page's rule [startTime, endTime). */
export function findActiveLineIndex(lines: ReadonlyArray<FoliaLine>, tSec: number): number {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (tSec >= line.startTime && tSec < line.endTime) return index
  }
  return -1
}

export interface PreviewFramePick {
  lineIndex: number
  timeSec: number
  fraction: number
  line: FoliaLine
}

/**
 * Choose one real lyric line with `random` (default Math.random) and return a
 * timestamp inside it. The default point is the middle of the line; callers
 * can pass `fraction` or a seeded `random` for deterministic previews.
 */
export function pickPreviewFrame(
  lines: ReadonlyArray<LyricLineInput>,
  options: { random?: () => number; fraction?: number } = {},
): PreviewFramePick {
  const normalized = normalizeLyricLines(lines)
  if (normalized.length === 0) throw new FoliaRenderError('no-lyrics', 'No timed lyric lines are available for a preview frame')
  const random = options.random ?? Math.random
  const rawRandom = Number(random())
  const boundedRandom = Number.isFinite(rawRandom) ? Math.min(0.999999999, Math.max(0, rawRandom)) : 0
  const lineIndex = Math.floor(boundedRandom * normalized.length)
  const line = normalized[lineIndex]
  const rawFraction = options.fraction ?? 0.5
  const fraction = Number.isFinite(rawFraction) ? Math.min(0.999, Math.max(0, rawFraction)) : 0.5
  const span = line.endTime - line.startTime
  const timeSec = Math.min(line.endTime - 0.001, Math.max(line.startTime, line.startTime + span * fraction))
  return { lineIndex, timeSec, fraction, line }
}

// ---------------------------------------------------------------------------
// Mod directories, descriptors and zip extraction
// ---------------------------------------------------------------------------

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/
const SAFE_RELATIVE_ENTRY = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*:).+$/

const encodeRelativeUrl = (relative: string): string =>
  relative.replace(/\\/g, '/').split('/').filter(Boolean).map(encodeURIComponent).join('/')

const safeModId = (id: string): string => {
  if (!SAFE_ID.test(id)) throw new FoliaRenderError('invalid-mod-id', `Invalid mod id: ${id}`)
  return id
}

/** Build a runtime mod descriptor whose clientUrl is reachable from our localhost server. */
export function createModClientDescriptor(mod: FoliaModClientSource, origin: string): FoliaModClientDescriptor {
  const id = safeModId(String(mod.id))
  const rawUrl = typeof mod.clientUrl === 'string' ? mod.clientUrl.trim() : ''
  let clientUrl: string
  if (/^(?:https?:|data:|blob:)/i.test(rawUrl)) {
    clientUrl = rawUrl
  } else if (rawUrl.startsWith('/mods/')) {
    clientUrl = `${origin}${rawUrl}`
  } else if (rawUrl.startsWith('folia-mod://')) {
    // folia-mod://<modid>/<relative entry> -> local server URL for the same mod folder.
    const withoutScheme = rawUrl.slice('folia-mod://'.length)
    const slash = withoutScheme.indexOf('/')
    const rest = slash >= 0 ? withoutScheme.slice(slash + 1) : (mod.client ?? 'client.mjs')
    clientUrl = `${origin}/mods/${encodeURIComponent(id)}/${encodeRelativeUrl(rest.split(/[?#]/)[0])}`
  } else if (rawUrl) {
    clientUrl = `${origin}/mods/${encodeURIComponent(id)}/${encodeRelativeUrl(rawUrl.replace(/^\.?\//, ''))}`
  } else {
    const entry = typeof mod.client === 'string' && mod.client.trim() ? mod.client.trim() : 'client.mjs'
    clientUrl = `${origin}/mods/${encodeURIComponent(id)}/${encodeRelativeUrl(entry)}`
  }
  const descriptor: FoliaModClientDescriptor = {
    id,
    name: nonEmptyString(mod.name) ?? id,
    version: nonEmptyString(mod.version),
    author: nonEmptyString(mod.author),
    description: nonEmptyString(mod.description),
    permissions: Array.isArray(mod.permissions) ? mod.permissions.filter((item): item is string => typeof item === 'string') : [],
    status: 'loaded',
    error: null,
    enabled: true,
    trustStale: false,
    signature: {},
    devSource: false,
    experimental: Array.isArray(mod.experimental) ? mod.experimental.filter((item): item is string => typeof item === 'string') : [],
    embedOrigins: Array.isArray(mod.embedOrigins) ? mod.embedOrigins.filter((item): item is string => typeof item === 'string') : [],
    folia: nonEmptyString(mod.folia),
    hasMain: mod.hasMain === true,
    clientUrl,
    folium: mod.folium === 2 ? 2 : 1,
    tier: 'user',
    mainState: 'none',
    uninstallable: true,
  }
  if (typeof mod.loadOrder === 'number' && Number.isFinite(mod.loadOrder)) descriptor.loadOrder = mod.loadOrder
  if (Array.isArray(mod.contexts)) descriptor.contexts = mod.contexts.filter((item): item is string => typeof item === 'string')
  if (typeof mod.kind === 'string') descriptor.kind = mod.kind
  return descriptor
}

/** Read mod.json from an extracted mod folder and produce its client descriptor. */
export function describeModDirectory(
  modDir: string,
  origin: string,
  options: { id?: string; loadOrder?: number | null } = {},
): FoliaModClientDescriptor {
  const dir = path.resolve(modDir)
  const manifestPath = path.join(dir, 'mod.json')
  let manifest: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (!isRecord(parsed)) throw new Error('mod.json is not an object')
    manifest = parsed
  } catch (error) {
    throw new FoliaRenderError('mod-manifest-invalid', `Cannot read mod manifest at ${manifestPath}: ${errorMessage(error)}`, error)
  }
  const fallbackId = path.basename(dir)
  const manifestId = nonEmptyString(manifest.id) ?? fallbackId
  const id = options.id ?? manifestId
  const client = nonEmptyString(manifest.client) ?? 'client.mjs'
  if (!SAFE_RELATIVE_ENTRY.test(client) || client.includes('..')) {
    throw new FoliaRenderError('mod-entry-invalid', `Mod ${id} has an unsafe client entry: ${client}`)
  }
  const descriptor = createModClientDescriptor({
    id,
    name: nonEmptyString(manifest.name) ?? id,
    version: nonEmptyString(manifest.version),
    author: nonEmptyString(manifest.author),
    description: nonEmptyString(manifest.description),
    client,
    permissions: Array.isArray(manifest.permissions) ? manifest.permissions.filter((item): item is string => typeof item === 'string') : [],
    experimental: Array.isArray(manifest.experimental) ? manifest.experimental.filter((item): item is string => typeof item === 'string') : [],
    embedOrigins: Array.isArray(manifest.embedOrigins) ? manifest.embedOrigins.filter((item): item is string => typeof item === 'string') : [],
    folia: nonEmptyString(manifest.folia),
    contexts: Array.isArray(manifest.contexts) ? manifest.contexts.filter((item): item is string => item === 'main' || item === 'export') : null,
    folium: manifest.folium === 2 ? 2 : 1,
    hasMain: Boolean(nonEmptyString(manifest.main)),
    loadOrder: options.loadOrder ?? null,
  }, origin)
  if (!fs.existsSync(path.join(dir, client))) {
    throw new FoliaRenderError('mod-entry-missing', `Mod ${id} declares client entry "${client}" but ${path.join(dir, client)} does not exist`)
  }
  return descriptor
}

/** Describe a map of mod id -> extracted mod directory, skipping broken mods with a warning. */
export function describeModDirectories(
  mods: Record<string, string> | undefined,
  origin: string,
  onWarning?: (message: string) => void,
): FoliaModClientDescriptor[] {
  if (!mods) return []
  const descriptors: FoliaModClientDescriptor[] = []
  const ids = Object.keys(mods).sort()
  ids.forEach((id, index) => {
    try {
      descriptors.push(describeModDirectory(mods[id], origin, { id: safeModId(id), loadOrder: index + 1 }))
    } catch (error) {
      onWarning?.(`Skipping mod "${id}": ${errorMessage(error)}`)
    }
  })
  return descriptors
}

export interface ExtractedMod {
  id: string
  dir: string
  client: string
  manifest: Record<string, unknown>
  files: number
}

/**
 * Extract a Folia mod zip into `<targetDir>/<manifest.id>` (the single top-level
 * folder used by the sample archives is stripped). Synchronous; paths are
 * checked so archive entries can never escape the target folder.
 */
export function extractModZip(zipPath: string, targetDir: string): ExtractedMod {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(new Uint8Array(fs.readFileSync(zipPath)))
  } catch (error) {
    throw new FoliaRenderError('mod-zip-invalid', `Cannot read mod archive ${zipPath}: ${errorMessage(error)}`, error)
  }
  const names = Object.keys(entries).map((name) => name.replace(/\\/g, '/'))
  const manifestName = names
    .filter((name) => name === 'mod.json' || name.endsWith('/mod.json'))
    .sort((left, right) => left.split('/').length - right.split('/').length)[0]
  if (!manifestName) throw new FoliaRenderError('mod-manifest-missing', `No mod.json found inside ${zipPath}`)
  const rootPrefix = manifestName.slice(0, Math.max(0, manifestName.length - 'mod.json'.length))
  let manifest: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(entries[names[names.indexOf(manifestName)]]))
    if (!isRecord(parsed)) throw new Error('mod.json is not an object')
    manifest = parsed
  } catch (error) {
    throw new FoliaRenderError('mod-manifest-invalid', `Invalid mod.json in ${zipPath}: ${errorMessage(error)}`, error)
  }
  const rawId = nonEmptyString(manifest.id) ?? path.basename(zipPath, path.extname(zipPath))
  const id = safeModId(rawId)
  const client = nonEmptyString(manifest.client) ?? 'client.mjs'
  if (!SAFE_RELATIVE_ENTRY.test(client) || client.includes('..')) {
    throw new FoliaRenderError('mod-entry-invalid', `Mod ${id} has an unsafe client entry: ${client}`)
  }
  const root = path.resolve(targetDir)
  const destination = path.join(root, id)
  fs.rmSync(destination, { recursive: true, force: true })
  fs.mkdirSync(destination, { recursive: true })
  const originalNames = Object.keys(entries)
  let files = 0
  for (let index = 0; index < originalNames.length; index += 1) {
    const normalized = names[index]
    if (rootPrefix && !normalized.startsWith(rootPrefix)) continue
    const relative = rootPrefix ? normalized.slice(rootPrefix.length) : normalized
    if (!relative || relative.startsWith('/') || relative.split('/').some((segment) => segment === '..' || segment === '')) continue
    const output = path.resolve(destination, relative.split('/').join(path.sep))
    if (output !== destination && !output.startsWith(destination + path.sep)) continue
    if (relative.endsWith('/')) {
      fs.mkdirSync(output, { recursive: true })
      continue
    }
    fs.mkdirSync(path.dirname(output), { recursive: true })
    fs.writeFileSync(output, entries[originalNames[index]])
    files += 1
  }
  if (!fs.existsSync(path.join(destination, client))) {
    throw new FoliaRenderError('mod-entry-missing', `Mod ${id} did not contain its declared client "${client}"`)
  }
  return { id, dir: destination, client, manifest, files }
}

/** Convert a render request into the exact JSON config the vendored export page consumes. */
export function normalizeExportConfig(
  request: FoliaRenderRequest,
  options: { origin: string; modClients?: ReadonlyArray<FoliaModClientDescriptor> },
): FoliaExportConfig {
  if (!request || typeof request !== 'object') throw new FoliaRenderError('invalid-request', 'Folia render request must be an object')
  const req = request as FoliaRenderRequest
  const rawLines = req.lines ?? req.lyricData?.lines ?? []
  const lines = normalizeLyricLines(rawLines)
  const visualizerMode = nonEmptyString(req.visualizerMode) ?? 'classic'
  const backgroundMode: FoliaBackgroundMode = req.backgroundMode === 'none' || req.backgroundMode === 'theme'
    ? req.backgroundMode
    : req.transparent === true ? 'none' : 'theme'
  const startSecRaw = asFiniteNumber(req.startSec)
  const startSec = startSecRaw === null ? 0 : Math.max(0, startSecRaw)

  const merged = new Map<string, FoliaModClientDescriptor>()
  for (const source of options.modClients ?? []) if (source && typeof source.id === 'string') merged.set(source.id, source)
  for (const source of req.modClients ?? []) {
    if (!source || typeof source !== 'object' || !nonEmptyString(source.id)) continue
    const descriptor = createModClientDescriptor(source, options.origin)
    merged.set(descriptor.id, descriptor)
  }

  let songMeta: FoliaSongMeta | null = null
  if (isRecord(req.songMeta)) {
    const source = req.songMeta
    const duration = asFiniteNumber(source.duration)
    songMeta = {
      ...source,
      title: nonEmptyString(source.title) ?? null,
      artist: nonEmptyString(source.artist) ?? null,
      duration: duration !== null && duration >= 0 ? duration : 0,
    }
  }

  const seedText = typeof req.seed === 'string' ? req.seed.trim() : ''
  const seed = seedText
    ? seedText.slice(0, 200)
    : typeof req.seed === 'number' && Number.isFinite(req.seed) ? req.seed : null

  const foliumParams: Record<string, Record<string, unknown>> = {}
  if (isRecord(req.foliumParams)) {
    for (const [scope, value] of Object.entries(req.foliumParams)) {
      if (isRecord(value)) foliumParams[scope] = value
    }
  }

  return {
    lyricData: lines.length > 0 ? { lines } : { lines: [] },
    visualizerMode,
    visualizerTunings: isRecord(req.visualizerTunings) ? req.visualizerTunings : null,
    theme: normalizeTheme(req.theme),
    songMeta,
    seed,
    coverUrl: typeof req.coverUrl === 'string' && /^data:image\/(?:png|jpe?g|webp);base64,/i.test(req.coverUrl) && req.coverUrl.length <= 16 * 1024 * 1024
      ? req.coverUrl : null,
    startSec,
    backgroundMode,
    transparent: backgroundMode === 'none',
    modClients: Array.from(merged.values()),
    foliumParams,
  }
}

// ---------------------------------------------------------------------------
// PNG decoding (for raw RGBA frames + dimension checks)
// ---------------------------------------------------------------------------

export interface DecodedPng {
  width: number
  height: number
  /** Tightly packed 8-bit RGBA, row-major. */
  data: Buffer
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

export function readPngDimensions(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new FoliaRenderError('invalid-png', 'Capture is not a PNG image')
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

/** Decode an 8-bit RGB/RGBA non-interlaced PNG (what Chromium screenshots produce) into RGBA. */
export function decodePngToRgba(png: Buffer): DecodedPng {
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new FoliaRenderError('invalid-png', 'Capture is not a PNG image')
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat: Buffer[] = []
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > png.length) throw new FoliaRenderError('invalid-png', 'Truncated PNG chunk')
    if (type === 'IHDR') {
      width = png.readUInt32BE(dataStart)
      height = png.readUInt32BE(dataStart + 4)
      bitDepth = png[dataStart + 8]
      colorType = png[dataStart + 9]
      interlace = png[dataStart + 12]
    } else if (type === 'IDAT') {
      idat.push(png.subarray(dataStart, dataEnd))
    } else if (type === 'IEND') {
      break
    }
    offset = dataEnd + 4
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new FoliaRenderError('unsupported-png', `Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`)
  }
  if (width <= 0 || height <= 0 || idat.length === 0) throw new FoliaRenderError('invalid-png', 'PNG has no pixels')
  const bytesPerPixel = colorType === 6 ? 4 : 3
  const stride = width * bytesPerPixel
  const inflated = zlib.inflateSync(Buffer.concat(idat))
  if (inflated.length < (stride + 1) * height) throw new FoliaRenderError('invalid-png', 'PNG pixel data is shorter than its header')
  const pixels = Buffer.alloc(stride * height)
  const paeth = (a: number, b: number, c: number): number => {
    const p = a + b - c
    const pa = Math.abs(p - a)
    const pb = Math.abs(p - b)
    const pc = Math.abs(p - c)
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
  }
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[y * (stride + 1)]
    const rowStart = y * (stride + 1) + 1
    const outStart = y * stride
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[rowStart + x]
      const left = x >= bytesPerPixel ? pixels[outStart + x - bytesPerPixel] : 0
      const up = y > 0 ? pixels[outStart + x - stride] : 0
      const upLeft = y > 0 && x >= bytesPerPixel ? pixels[outStart + x - stride - bytesPerPixel] : 0
      let value: number
      switch (filter) {
        case 0: value = raw; break
        case 1: value = raw + left; break
        case 2: value = raw + up; break
        case 3: value = raw + ((left + up) >> 1); break
        case 4: value = raw + paeth(left, up, upLeft); break
        default: throw new FoliaRenderError('invalid-png', `Unknown PNG filter ${filter}`)
      }
      pixels[outStart + x] = value & 0xff
    }
  }
  if (bytesPerPixel === 4) return { width, height, data: pixels }
  const rgba = Buffer.alloc(width * height * 4)
  for (let index = 0, source = 0; index < width * height; index += 1, source += 3) {
    rgba[index * 4] = pixels[source]
    rgba[index * 4 + 1] = pixels[source + 1]
    rgba[index * 4 + 2] = pixels[source + 2]
    rgba[index * 4 + 3] = 255
  }
  return { width, height, data: rgba }
}

/** Alpha statistics over an RGBA buffer; used to prove `backgroundMode: 'none'` really keeps transparency. */
export function analyzeRgbaAlpha(rgba: Buffer): { transparent: number; opaque: number; total: number; minAlpha: number; maxAlpha: number } {
  if (rgba.length % 4 !== 0) throw new FoliaRenderError('invalid-rgba', 'RGBA buffer length must be a multiple of 4')
  const total = rgba.length / 4
  let transparent = 0
  let opaque = 0
  let minAlpha = 255
  let maxAlpha = 0
  for (let index = 3; index < rgba.length; index += 4) {
    const alpha = rgba[index]
    if (alpha === 0) transparent += 1
    if (alpha === 255) opaque += 1
    if (alpha < minAlpha) minAlpha = alpha
    if (alpha > maxAlpha) maxAlpha = alpha
  }
  return { transparent, opaque, total, minAlpha: total > 0 ? minAlpha : 0, maxAlpha }
}

// ---------------------------------------------------------------------------
// Localhost static server: runtime dist at `/`, extracted mods at `/mods/<id>/...`
// ---------------------------------------------------------------------------

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
}

export interface FoliaStaticServerOptions {
  /** Directory containing mod-export.html and its assets (vendor/folia-runtime/dist). */
  runtimeDir: string
  /** Map of mod id -> extracted mod directory; served at /mods/<id>/<relative file>. */
  mods?: Record<string, string>
  host?: string
  port?: number
}

export interface FoliaStaticServer {
  origin: string
  port: number
  url(relativePath?: string): string
  close(): Promise<void>
}

const isInside = (root: string, target: string): boolean => {
  const relative = path.relative(root, target)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export async function startFoliaStaticServer(options: FoliaStaticServerOptions): Promise<FoliaStaticServer> {
  const runtimeDir = path.resolve(options.runtimeDir)
  if (!fs.existsSync(path.join(runtimeDir, 'mod-export.html'))) {
    throw new FoliaRenderError('runtime-missing', `Folia export runtime not found: ${path.join(runtimeDir, 'mod-export.html')}`)
  }
  const modRoots = new Map<string, string>()
  for (const [id, dir] of Object.entries(options.mods ?? {})) {
    modRoots.set(id, path.resolve(dir))
  }
  const host = options.host ?? '127.0.0.1'
  const server = http.createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { allow: 'GET, HEAD' }).end('method not allowed')
        return
      }
      const rawUrl = req.url ?? '/'
      let pathname: string
      try {
        pathname = decodeURIComponent(new URL(rawUrl, 'http://localhost').pathname)
      } catch {
        res.writeHead(400).end('bad request')
        return
      }
      if (pathname === '/favicon.ico') {
        res.writeHead(204).end()
        return
      }
      let filePath: string | null = null
      if (pathname.startsWith('/mods/')) {
        const rest = pathname.slice('/mods/'.length)
        const slash = rest.indexOf('/')
        const id = slash >= 0 ? rest.slice(0, slash) : rest
        const relative = slash >= 0 ? rest.slice(slash + 1) : ''
        const root = modRoots.get(id)
        if (!root || !relative) {
          res.writeHead(404).end('mod not found')
          return
        }
        const resolved = path.resolve(root, relative.split('/').join(path.sep))
        if (!isInside(root, resolved)) {
          res.writeHead(403).end('forbidden')
          return
        }
        filePath = resolved
      } else {
        const relative = pathname === '/' ? 'mod-export.html' : pathname.replace(/^\/+/, '')
        const resolved = path.resolve(runtimeDir, relative.split('/').join(path.sep))
        if (!isInside(runtimeDir, resolved)) {
          res.writeHead(403).end('forbidden')
          return
        }
        filePath = resolved
      }
      let stat: fs.Stats
      try {
        stat = fs.statSync(filePath)
        if (stat.isDirectory()) filePath = path.join(filePath, 'index.html')
        stat = fs.statSync(filePath)
        if (!stat.isFile()) throw new Error('not a file')
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
        return
      }
      const mime = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
      res.writeHead(200, {
        'content-type': mime,
        'content-length': stat.size,
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      const stream = fs.createReadStream(filePath)
      stream.on('error', () => res.destroy())
      stream.pipe(res)
    } catch (error) {
      res.writeHead(500).end('server error')
    }
  })
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(new FoliaRenderError('server-listen-failed', `Cannot start static server: ${error.message}`, error))
    server.once('error', onError)
    server.listen(options.port ?? 0, host, () => {
      server.off('error', onError)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new FoliaRenderError('server-listen-failed', 'Static server did not report a TCP port')
  const origin = `http://${host}:${address.port}`
  let closed = false
  return {
    origin,
    port: address.port,
    url: (relativePath = '/mod-export.html') => `${origin}${relativePath.startsWith('/') ? relativePath : `/${relativePath}`}`,
    close: async () => {
      if (closed) return
      closed = true
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

// ---------------------------------------------------------------------------
// Browser discovery + renderer
// ---------------------------------------------------------------------------

/** Default CPU-only headless flags: SwiftShader WebGL, no GPU compositing, no throttling. */
export const DEFAULT_CHROMIUM_ARGS: readonly string[] = [
  '--disable-gpu',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-features=CalculateNativeWinOcclusion,Translate,BackForwardCache,msEdgeTranslate',
  '--hide-scrollbars',
  '--mute-audio',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-component-update',
  '--disable-sync',
  '--metrics-recording-only',
  '--disable-dev-shm-usage',
  '--force-color-profile=srgb',
  '--force-device-scale-factor=1',
]

/**
 * Hardware/WebGPU-preferred flags. Folia's builtin stages still draw with WebGL2,
 * but this lets Chromium use the real GPU (ANGLE/D3D11 on Windows) and exposes
 * WebGPU to mods that support it. SwiftShader remains allowed as fallback so a
 * truly CPU-only host can keep rendering.
 */
export const WEBGPU_CHROMIUM_ARGS: readonly string[] = [
  '--enable-unsafe-webgpu',
  '--enable-features=WebGPU',
  '--ignore-gpu-blocklist',
  '--enable-unsafe-swiftshader',
  '--enable-gpu-rasterization',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-features=CalculateNativeWinOcclusion,Translate,BackForwardCache,msEdgeTranslate',
  '--hide-scrollbars',
  '--mute-audio',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-component-update',
  '--disable-sync',
  '--metrics-recording-only',
  '--disable-dev-shm-usage',
  '--force-color-profile=srgb',
  '--force-device-scale-factor=1',
]

/** Locate an installed Chromium-based browser; explicit path and env vars win. */
export function resolveBrowserExecutable(browserPath?: string): string {
  const explicit = browserPath ?? process.env.FOLIA_BROWSER_PATH ?? process.env.FOLIA_CHROMIUM_PATH ?? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  if (explicit) {
    if (!fs.existsSync(explicit)) throw new FoliaRenderError('browser-not-found', `Browser executable does not exist: ${explicit}`)
    return explicit
  }
  const candidates: string[] = []
  if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES, process.env.LOCALAPPDATA].filter((item): item is string => Boolean(item))
    for (const root of roots) {
      candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
      candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      candidates.push(path.join(root, 'Chromium', 'Application', 'chrome.exe'))
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    )
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/snap/bin/chromium')
  }
  try {
    const bundled = chromium.executablePath()
    if (bundled) candidates.push(bundled)
  } catch { /* playwright-core without a bundled browser is expected */ }
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  throw new FoliaRenderError(
    'browser-not-found',
    `No Chromium/Edge executable found (platform ${process.platform}, home ${os.homedir()}). Pass browserPath or set FOLIA_BROWSER_PATH. Searched:\n${candidates.join('\n')}`,
  )
}

export interface FoliaBrowserRendererOptions {
  /** Runtime dist dir; defaults to <package>/vendor/folia-runtime/dist. */
  runtimeDir?: string
  /** Map of mod id -> extracted mod directory (each contains mod.json + client entry). */
  mods?: Record<string, string>
  /** Chromium/Edge executable; defaults to FOLIA_BROWSER_PATH or an installed Edge/Chrome. */
  browserPath?: string
  width?: number
  height?: number
  defaultBackgroundMode?: FoliaBackgroundMode
  /** With backgroundMode:'none', composite transparent pixels onto opaque black instead of keeping PNG alpha. */
  opaqueBackdrop?: boolean
  headless?: boolean
  /** Extra browser args appended after DEFAULT_CHROMIUM_ARGS. */
  args?: string[]
  /** software = deterministic SwiftShader CPU; webgpu = hardware GPU + WebGPU flags. Default software for compatibility. */
  backend?: RenderBackend
  /** How long configure waits for the visualizer DOM to actually mount. Default 12000ms. */
  readyTimeoutMs?: number
  /** How long configure waits for mods to import. Default 60000ms. */
  configureTimeoutMs?: number
  captureTimeoutMs?: number
  /** Real-time animation warm-up for capturePreview; 0 disables. Default 1800ms. */
  defaultPreviewWarmupMs?: number
  locale?: string
  onWarning?: (message: string, detail?: unknown) => void
  onLog?: (message: string) => void
}

export interface CapturedFrameBase {
  timeSec: number
  lineIndex: number
  width: number
  height: number
}

export interface CapturedPngFrame extends CapturedFrameBase {
  format: 'png'
  mime: 'image/png'
  data: Buffer
}

export interface CapturedRawFrame extends CapturedFrameBase {
  format: 'raw'
  pixelFormat: 'rgba'
  bytesPerRow: number
  data: Buffer
}

export type CapturedFrame = CapturedPngFrame | CapturedRawFrame

export interface PreviewCaptureOptions {
  random?: () => number
  fraction?: number
  warmupMs?: number
  format?: 'png' | 'raw'
}

export type PreviewFrameCapture = CapturedFrame & {
  fraction: number
  line: FoliaLine
  warmupMs: number
}

export interface FoliaRendererDiagnostics {
  origin: string | null
  pageUrl: string | null
  browserVersion: string | null
  configuredMode: string | null
  readyMs: number | null
  mounted: boolean | null
  framesRendered: number
  captures: number
  consoleErrors: string[]
  warnings: string[]
  backendRequested?: RenderBackend
  webglRenderer?: string | null
  webglVendor?: string | null
  webgpuAvailable?: boolean
  webgpuAdapterVendor?: string | null
  webgpuAdapterArchitecture?: string | null
  hardwareAccelerated?: boolean
}

export type RenderBackend = 'software' | 'webgpu'

interface MountedResult {
  ready: boolean
  waitedMs: number
  canvases: number
  textLength: number
  hadShadowContent: boolean
}

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new FoliaRenderError('timeout', `Folia renderer ${label} timed out after ${Math.round(timeoutMs)}ms`))
    }, timeoutMs)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

/** Headless Chromium renderer for Folia's vendored mod-export runtime. */
export class FoliaBrowserRenderer {
  readonly width: number
  readonly height: number
  private readonly options: FoliaBrowserRendererOptions
  private readonly runtimeDir: string
  private readonly mods: Record<string, string>
  private state: 'new' | 'starting' | 'started' | 'closed' = 'new'
  /** Page-level dedicated backdrop used by styles that require a host background (Nebbia). */
  async setBackdropCss(background: string): Promise<void> {
    if (this.state !== 'started') throw new FoliaRenderError('not-configured', 'configure() must be called before setting a backdrop')
    await this.requirePage().evaluate((value: string) => {
      let style = document.getElementById('sharemusic-dedicated-backdrop') as HTMLStyleElement | null
      if (!style) { style = document.createElement('style'); style.id = 'sharemusic-dedicated-backdrop'; document.head.appendChild(style) }
      style.textContent = `html,body,#root,#app{background:${value}!important;background-attachment:fixed!important}canvas{background:transparent!important}`
    }, background)
  }
  private startPromise: Promise<void> | null = null
  private server: FoliaStaticServer | null = null
  private browser: Browser | null = null
  private context: BrowserContext | null = null
  private page: Page | null = null
  private cdp: CDPSession | null = null
  private baseModClients: FoliaModClientDescriptor[] = []
  private lastConfig: FoliaExportConfig | null = null
  private lastLines: FoliaLine[] = []
  private lastRenderedLineIndex = -1
  private backgroundMode: FoliaBackgroundMode = 'theme'
  private readonly diagnosticsState: FoliaRendererDiagnostics = {
    origin: null,
    pageUrl: null,
    browserVersion: null,
    configuredMode: null,
    readyMs: null,
    mounted: null,
    framesRendered: 0,
    captures: 0,
    consoleErrors: [],
    warnings: [],
  }

  constructor(options: FoliaBrowserRendererOptions = {}) {
    this.options = options
    this.width = Math.max(16, Math.round(options.width ?? 1280))
    this.height = Math.max(16, Math.round(options.height ?? 720))
    this.runtimeDir = path.resolve(options.runtimeDir ?? path.resolve(__dirname, '../../vendor/folia-runtime/dist'))
    this.mods = options.mods ?? {}
  }

  get origin(): string | null { return this.server?.origin ?? null }
  get pageUrl(): string | null { return this.server ? this.server.url('/mod-export.html') : null }
  get lastExportConfig(): FoliaExportConfig | null { return this.lastConfig }
  get diagnostics(): FoliaRendererDiagnostics {
    return { ...this.diagnosticsState, consoleErrors: [...this.diagnosticsState.consoleErrors], warnings: [...this.diagnosticsState.warnings] }
  }

  /** Start the static server + headless browser and wait for the export page API. Idempotent. */
  async start(): Promise<this> {
    if (this.state === 'closed') throw new FoliaRenderError('closed', 'Renderer was closed')
    if (this.state === 'started') return this
    if (!this.startPromise) {
      this.state = 'starting'
      this.startPromise = this.doStart().then(() => {
        this.state = 'started'
      }, (error) => {
        this.state = 'new'
        this.startPromise = null
        throw error
      })
    }
    await this.startPromise
    return this
  }

  private warn(message: string, detail?: unknown): void {
    this.diagnosticsState.warnings.push(message)
    if (this.diagnosticsState.warnings.length > 100) this.diagnosticsState.warnings.shift()
    try { this.options.onWarning?.(message, detail) } catch { /* listener errors must not break rendering */ }
  }

  private log(message: string): void {
    try { this.options.onLog?.(message) } catch { /* ignore */ }
  }

  private async doStart(): Promise<void> {
    const server = await startFoliaStaticServer({ runtimeDir: this.runtimeDir, mods: this.mods })
    this.server = server
    this.diagnosticsState.origin = server.origin
    try {
      this.baseModClients = describeModDirectories(this.mods, server.origin, (message) => this.warn(message))
      const browserPath = resolveBrowserExecutable(this.options.browserPath)
      const backend: RenderBackend = this.options.backend === 'webgpu' ? 'webgpu' : 'software'
      this.diagnosticsState.backendRequested = backend
      const browser = await chromium.launch({
        executablePath: browserPath,
        headless: this.options.headless !== false,
        args: [...(backend === 'webgpu' ? WEBGPU_CHROMIUM_ARGS : DEFAULT_CHROMIUM_ARGS), ...(this.options.args ?? [])],
        timeout: 60000,
      })
      this.browser = browser
      this.diagnosticsState.browserVersion = browser.version()
      const context = await browser.newContext({
        viewport: { width: this.width, height: this.height },
        deviceScaleFactor: 1,
        locale: this.options.locale ?? 'zh-CN',
      })
      this.context = context
      const page = await context.newPage()
      this.page = page
      page.on('pageerror', (error) => this.recordConsoleError(`pageerror: ${errorMessage(error)}`))
      page.on('console', (message) => {
        if (message.type() === 'error') this.recordConsoleError(`console.error: ${message.text()}`)
      })
      page.on('crash', () => this.recordConsoleError('page crashed'))
      const pageUrl = server.url('/mod-export.html')
      this.diagnosticsState.pageUrl = pageUrl
      await page.goto(pageUrl, { waitUntil: 'load', timeout: this.options.configureTimeoutMs ?? 60000 })
      await page.waitForFunction(() => Boolean(window.__foliaModExport), undefined, { timeout: this.options.configureTimeoutMs ?? 60000 })
      try {
        const environment = await page.evaluate(async () => {
          const canvas = document.createElement('canvas')
          const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
          let webglVendor: string | null = null
          let webglRenderer: string | null = null
          if (gl) {
            const debug = (gl as WebGLRenderingContext).getExtension('WEBGL_debug_renderer_info')
            webglVendor = String((gl as WebGLRenderingContext).getParameter(debug ? debug.UNMASKED_VENDOR_WEBGL : (gl as WebGLRenderingContext).VENDOR))
            webglRenderer = String((gl as WebGLRenderingContext).getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : (gl as WebGLRenderingContext).RENDERER))
          }
          let webgpuAvailable = false
          let vendor: string | null = null
          let architecture: string | null = null
          try {
            const gpu = (navigator as Navigator & { gpu?: { requestAdapter(options?: Record<string, unknown>): Promise<any> } }).gpu
            const adapter = gpu ? await gpu.requestAdapter() : null
            if (adapter) {
              const info = adapter.info ?? {}
              webgpuAvailable = true
              vendor = info.vendor == null ? null : String(info.vendor)
              architecture = info.architecture == null ? null : String(info.architecture)
            }
          } catch { /* WebGPU optional */ }
          return { webglVendor, webglRenderer, webgpuAvailable, vendor, architecture }
        })
        this.diagnosticsState.webglVendor = environment.webglVendor
        this.diagnosticsState.webglRenderer = environment.webglRenderer
        this.diagnosticsState.webgpuAvailable = environment.webgpuAvailable
        this.diagnosticsState.webgpuAdapterVendor = environment.vendor
        this.diagnosticsState.webgpuAdapterArchitecture = environment.architecture
        this.diagnosticsState.hardwareAccelerated = Boolean(environment.webglRenderer && !/swiftshader|llvmpipe|software/i.test(environment.webglRenderer))
      } catch (error) {
        this.warn(`renderer environment probe failed: ${errorMessage(error)}`)
      }
      // tsx/esbuild transpiles our evaluated callbacks with a `__name(...)`
      // keepNames helper that the browser global does not have. Define a
      // no-op shim so evaluate callbacks work both from tsx and compiled lib/.
      await page.evaluate(() => {
        const globalScope = globalThis as unknown as { __name?: (target: unknown) => unknown }
        if (typeof globalScope.__name !== 'function') globalScope.__name = (target: unknown) => target
      })
      try {
        this.cdp = await context.newCDPSession(page)
        await this.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
      } catch (error) {
        this.warn(`CDP focus emulation unavailable: ${errorMessage(error)}`)
      }
      this.log(`[folia-browser] ready origin=${server.origin} browser=${browser.version()} viewport=${this.width}x${this.height}`)
    } catch (error) {
      await this.disposeResources()
      throw error
    }
  }

  private recordConsoleError(message: string): void {
    this.diagnosticsState.consoleErrors.push(message.slice(0, 1000))
    if (this.diagnosticsState.consoleErrors.length > 50) this.diagnosticsState.consoleErrors.shift()
  }

  private requirePage(): Page {
    if (!this.page) throw new FoliaRenderError('not-started', 'Renderer has not been started; call start() first')
    return this.page
  }

  private async waitForMounted(startSec: number): Promise<MountedResult> {
    const page = this.requirePage()
    const timeoutMs = this.options.readyTimeoutMs ?? 12000
    // Runs inside the page: jitters the motion value so newly mounted words
    // receive a change event (GlowWord only updates its word status on change),
    // and waits until the lazy visualizer has produced visible DOM/canvas.
    return page.evaluate(async ({ startSec, timeoutMs }) => {
      const api = window.__foliaModExport
      const root = () => document.getElementById('mod-export-root')
      const inspect = () => {
        const element = root()
        if (!element) return { domReady: false, canvases: 0, textLength: 0, hadShadowContent: false }
        const canvases = Array.from(element.querySelectorAll('canvas'))
        const textLength = (element.innerText ?? '').trim().length
        const canvasReady = canvases.length > 0 && canvases.some((canvas) => canvas.width > 0 && canvas.height > 0)
        const hasSvg = element.querySelector('svg') !== null
        let hadShadowContent = false
        for (const node of Array.from(element.querySelectorAll('*'))) {
          const shadow = (node as HTMLElement).shadowRoot
          if (shadow && shadow.childElementCount > 0) { hadShadowContent = true; break }
        }
        const first = element.firstElementChild
        const domReady = Boolean(first && first.childElementCount > 0) && (textLength > 0 || hasSvg || canvasReady || hadShadowContent)
        return { domReady, canvases: canvasReady ? canvases.length : 0, textLength, hadShadowContent }
      }
    const realNow = () => window.__foliaExportClock?.realNow() ?? performance.now()
    const started = realNow()
      const jitter = 0.0005
      let last = { domReady: false, canvases: 0, textLength: 0, hadShadowContent: false }
      let consecutiveReady = 0
      let iteration = 0
      try { await document.fonts.ready } catch { /* fonts API is optional */ }
    while (realNow() - started < timeoutMs) {
        const time = iteration % 2 === 0 ? startSec : startSec + jitter
        iteration += 1
        if (api) await api.renderFrame(time)
        last = inspect()
        if (last.domReady) {
          consecutiveReady += 1
          if (consecutiveReady >= 2) break
        } else {
          consecutiveReady = 0
        }
        await new Promise((resolve) => setTimeout(resolve, 12))
      }
    return { ready: last.domReady, waitedMs: Math.round(realNow() - started), canvases: last.canvases, textLength: last.textLength, hadShadowContent: last.hadShadowContent }
    }, { startSec, timeoutMs }).catch((error) => {
      throw new FoliaRenderError('mount-failed', `Waiting for the visualizer to mount failed: ${errorMessage(error)}`, error)
    })
  }

  /**
   * Configure the export page with real lyric lines, theme, mode and mod
   * clients, then wait until the visualizer is really mounted. Resolves with
   * the normalized config that was sent; rejects with FoliaRenderError.
   */
  async configure(request: FoliaRenderRequest): Promise<FoliaExportConfig> {
    await this.start()
    const page = this.requirePage()
    const origin = this.server!.origin
    const buildRequest = (): FoliaRenderRequest => ({
      ...request,
      backgroundMode: request.backgroundMode ?? this.options.defaultBackgroundMode,
    })
    let normalized = normalizeExportConfig(buildRequest(), { origin, modClients: this.baseModClients })
    if (normalized.lyricData && normalized.lyricData.lines.length === 0 && request.lines !== undefined) {
      this.warn('configure received no usable timed lyric lines; the runtime will draw its empty-lyrics state')
    }
    return this.applyConfig(normalized, page)
  }

  private async applyConfig(normalized: FoliaExportConfig, page: Page): Promise<FoliaExportConfig> {
    // Transparency is controlled at the CDP level: 'none' removes the default
    // white canvas behind the page so the screenshot keeps a real alpha channel.
    try {
      if (normalized.backgroundMode === 'none') {
        await this.cdp?.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: this.options.opaqueBackdrop === true ? 1 : 0 } })
      } else {
        await this.cdp?.send('Emulation.setDefaultBackgroundColorOverride', {})
      }
    } catch (error) {
      this.warn(`Could not set default background override: ${errorMessage(error)}`)
    }
    const configureTimeout = this.options.configureTimeoutMs ?? 60000
    const result = await withTimeout(
      page.evaluate((config) => window.__foliaModExport!.configure(config as unknown as Record<string, unknown>), normalized as unknown as Record<string, unknown>),
      configureTimeout,
      'configure',
    )
    if (result && result.ok === false) {
      throw new FoliaRenderError('configure-failed', `Folia runtime rejected the config: ${result.error ?? 'unknown error'}`, result)
    }
    this.lastConfig = normalized
    this.lastLines = normalized.lyricData?.lines ?? []
    this.lastRenderedLineIndex = findActiveLineIndex(this.lastLines, normalized.startSec)
    this.backgroundMode = normalized.backgroundMode
    this.diagnosticsState.configuredMode = normalized.visualizerMode

    const startSec = normalized.startSec
    const mounted = await this.waitForMounted(startSec)
    this.diagnosticsState.readyMs = mounted.waitedMs
    this.diagnosticsState.mounted = mounted.ready
    if (!mounted.ready) {
      this.warn(`Visualizer "${normalized.visualizerMode}" did not meet the mount readiness probe within ${this.options.readyTimeoutMs ?? 12000}ms; rendering anyway`)
    }
    // Final nudge: change the time value once so already-mounted words get a
    // status event, give React a beat, then land exactly on startSec.
    await page.evaluate(async ({ startSec }) => {
      const api = window.__foliaModExport
      if (!api) return
      await api.renderFrame(startSec + 0.0005)
      await new Promise((resolve) => setTimeout(resolve, 80))
      await api.renderFrame(startSec)
      try { await document.fonts.ready } catch { /* optional */ }
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    }, { startSec }).catch((error) => { this.warn(`Final configure settle failed: ${errorMessage(error)}`) })
    this.log(`[folia-browser] configured mode=${normalized.visualizerMode} mounted=${mounted.ready} readyMs=${mounted.waitedMs} lines=${this.lastLines.length}`)
    return normalized
  }

  /** Advance Folia's synthetic clock to `tSec` and wait for one settled animation frame. */
  async renderFrame(tSec: number, audio?: FoliaAudioFrame | null): Promise<void> {
    if (this.state !== 'started') throw new FoliaRenderError(this.state === 'closed' ? 'closed' : 'not-ready', 'Renderer is not ready; call configure() first')
    if (!this.lastConfig) throw new FoliaRenderError('not-configured', 'configure() must be called before renderFrame()')
    if (!Number.isFinite(tSec)) throw new FoliaRenderError('invalid-time', `renderFrame time must be finite, got ${tSec}`)
    const page = this.requirePage()
    await withTimeout(
      page.evaluate(({ time, audio }) => window.__foliaModExport!.renderFrame(time, audio), { time: tSec, audio: audio ?? null }),
      this.options.captureTimeoutMs ?? 30000,
      `renderFrame(${tSec})`,
    )
    this.diagnosticsState.framesRendered += 1
    this.lastRenderedLineIndex = findActiveLineIndex(this.lastLines, tSec)
  }

  /**
   * Pixi-based stages (Lumiere/Sonnet/…) compile and upload their text/scene asynchronously
   * over real animation frames. The synthetic clock can already sit inside a lyric while only
   * the background and DOM subtitle exist. Keep rendering that exact time for a real-time
   * settle window so previews and the first video frames include the main visualizer layer.
   */
  async settleAt(tSec: number, warmupMs = 4500): Promise<void> {
    if (this.state !== 'started' || !this.lastConfig) throw new FoliaRenderError('not-configured', 'configure() must be called before settling')
    if (!Number.isFinite(tSec)) throw new FoliaRenderError('invalid-time', `settleAt time must be finite, got ${tSec}`)
    const page = this.requirePage()
    const waitMs = Math.max(0, Math.round(warmupMs))
    if (waitMs === 0) return
    await page.evaluate(async ({ timeSec, waitMs }) => {
      const api = window.__foliaModExport
      if (!api) return
      await api.renderFrame(timeSec)
      await new Promise((resolve) => setTimeout(resolve, 40))
      const clock = (window as any).__foliaExportClock as Window['__foliaExportClock']
      const realNow = () => clock?.realNow() ?? performance.now()
      const end = realNow() + waitMs
      let iteration = 0
      while (realNow() < end) {
        iteration += 1
        // Advance the virtual animation clock while lyric time stays pinned. Real screenshot speed
        // no longer influences springs, camera smoothing or compiled-text timers.
        clock?.advance(16)
        await api.renderFrame(timeSec)
        await new Promise((resolve) => setTimeout(resolve, clock ? 16 : 20))
      }
      await api.renderFrame(timeSec + (clock ? 0 : 0.0005))
      await new Promise((resolve) => setTimeout(resolve, 40))
      if (!clock) await api.renderFrame(timeSec)
    }, { timeSec: tSec, waitMs })
    this.diagnosticsState.framesRendered += 1
    this.lastRenderedLineIndex = findActiveLineIndex(this.lastLines, tSec)
  }

  /**
   * Render a frame for capture. Word-level visualizers (classic/partita) only
   * update a word's status when the time MotionValue changes after the word
   * mounted, so a newly-entered line gets a forward-only +0.5ms nudge and a
   * React commit beat. Never advance the virtual animation clock here: doing so
   * skips the first part of Diorama's camera move and shows a jump on the first
   * frame of the new line.
   */
  private async renderForCapture(tSec: number, audio?: FoliaAudioFrame | null): Promise<void> {
    if (this.state !== 'started' || !this.lastConfig) throw new FoliaRenderError('not-configured', 'configure() must be called before capturing')
    const targetLine = findActiveLineIndex(this.lastLines, tSec)
    const enteredNewLine = targetLine !== this.lastRenderedLineIndex
    await this.renderFrame(tSec, audio)
    if (!enteredNewLine || targetLine < 0) return
    const page = this.requirePage()
    await page.evaluate(async ({ timeSec, audio }) => {
      const api = window.__foliaModExport
      if (!api) return
      await new Promise((resolve) => setTimeout(resolve, 30))
      await api.renderFrame(timeSec + 0.0005, audio)
      await new Promise((resolve) => setTimeout(resolve, 40))
    }, { timeSec: tSec, audio: audio ?? null })
  }

  /** Low-level capture of the current page without advancing the clock. */
  async screenshot(format: 'png'): Promise<Buffer>
  async screenshot(format: 'raw'): Promise<DecodedPng>
  async screenshot(format: 'png' | 'raw' = 'png'): Promise<Buffer | DecodedPng> {
    if (this.state !== 'started' || !this.lastConfig) throw new FoliaRenderError('not-configured', 'configure() must be called before capturing')
    const page = this.requirePage()
    const png = await this.captureScreenshotPng()
    if (format === 'png') return png
    const decoded = decodePngToRgba(png)
    return decoded
  }

  private async captureScreenshotPng(): Promise<Buffer> {
    const timeout = this.options.captureTimeoutMs ?? 30000
    const send = async (optimize: boolean): Promise<Buffer> => {
      const cdp = this.cdp
      if (cdp) {
        const params: Record<string, unknown> = { format: 'png', fromSurface: true, captureBeyondViewport: false }
        if (optimize) params.optimizeForSpeed = true
        const shot = await withTimeout(cdp.send('Page.captureScreenshot', params as never), timeout, 'Page.captureScreenshot')
        return Buffer.from(shot.data, 'base64')
      }
      const buffer = await withTimeout(this.requirePage().screenshot({ type: 'png', animations: 'allow', caret: 'initial' }), timeout, 'screenshot')
      return Buffer.from(buffer)
    }
    let png: Buffer
    try {
      png = await send(true)
    } catch (error) {
      if (error instanceof FoliaRenderError && error.code === 'timeout') throw error
      this.log(`[folia-browser] captureScreenshot(optimizeForSpeed) failed, retrying default: ${errorMessage(error)}`)
      png = await send(false)
    }
    if (!png || png.length < 24) throw new FoliaRenderError('capture-empty', 'Screenshot returned no PNG data')
    this.diagnosticsState.captures += 1
    return png
  }

  /** Render at tSec and return the frame as a PNG Buffer (implements FrameCaptureSource). */
  async captureFramePng(tSec: number, audio?: FoliaAudioFrame | null): Promise<Buffer> {
    await this.renderForCapture(tSec, audio)
    return this.rawPngCapture()
  }

  /** Arm Diorama's export-only opening push-in after warm-up, right before recording starts. */
  async armOpeningFlight(): Promise<void> {
    if (this.state !== 'started') return
    await this.requirePage().evaluate(() => window.__foliaModExport?.armOpeningFlight?.())
  }

  private async rawPngCapture(): Promise<Buffer> {
    const result = await this.screenshot('png')
    return result as Buffer
  }

  /** Alias of captureFramePng for callers that use the shorter name. */
  async capturePng(tSec?: number): Promise<Buffer> {
    if (tSec !== undefined) return this.captureFramePng(tSec)
    return this.rawPngCapture()
  }

  /** Render at tSec (optional) and return a tightly packed RGBA buffer decoded from the screenshot. */
  async captureRaw(tSec?: number): Promise<Buffer> {
    if (tSec !== undefined) await this.renderForCapture(tSec)
    const decoded = await this.screenshot('raw')
    return (decoded as DecodedPng).data
  }

  /** Render at tSec and capture PNG or raw RGBA plus metadata about the active lyric line. */
  async captureFrame(tSec: number, options: { format?: 'png' | 'raw' } = {}): Promise<CapturedFrame> {
    const format = options.format ?? 'png'
    await this.renderForCapture(tSec)
    if (format === 'raw') {
      const decoded = await this.screenshot('raw') as DecodedPng
      return {
        format: 'raw',
        pixelFormat: 'rgba',
        data: decoded.data,
        width: decoded.width,
        height: decoded.height,
        bytesPerRow: decoded.width * 4,
        timeSec: tSec,
        lineIndex: findActiveLineIndex(this.lastLines, tSec),
      }
    }
    const png = await this.rawPngCapture()
    const { width, height } = readPngDimensions(png)
    return {
      format: 'png',
      mime: 'image/png',
      data: png,
      width,
      height,
      timeSec: tSec,
      lineIndex: findActiveLineIndex(this.lastLines, tSec),
    }
  }

  /**
   * Real single-frame preview: pick a random line from the configured lyrics,
   * warm the live animations up at that timestamp (so entrance transitions are
   * visible), then capture one PNG (default) or raw RGBA frame.
   */
  async capturePreview(options: PreviewCaptureOptions = {}): Promise<PreviewFrameCapture> {
    if (this.state !== 'started' || !this.lastConfig) throw new FoliaRenderError('not-configured', 'configure() must be called before capturePreview()')
    const pick = pickPreviewFrame(this.lastLines, { random: options.random, fraction: options.fraction })
    const warmupMs = Math.max(0, Math.round(options.warmupMs ?? this.options.defaultPreviewWarmupMs ?? 1800))
    const page = this.requirePage()
    if (warmupMs > 0) {
      await page.evaluate(async ({ timeSec, warmupMs }) => {
        const api = window.__foliaModExport
        if (!api) return
        await api.renderFrame(timeSec)
        // Let React commit the selected line before driving status changes.
        await new Promise((resolve) => setTimeout(resolve, 40))
        const clock = (window as any).__foliaExportClock as Window['__foliaExportClock']
        const realNow = () => clock?.realNow() ?? performance.now()
        const end = realNow() + warmupMs
        while (realNow() < end) {
          clock?.advance(16)
          await api.renderFrame(timeSec)
          await new Promise((resolve) => setTimeout(resolve, clock ? 16 : 16))
        }
        if (!clock) {
          await api.renderFrame(timeSec + 0.0005)
          await new Promise((resolve) => setTimeout(resolve, 40))
          await api.renderFrame(timeSec)
        }
      }, { timeSec: pick.timeSec, warmupMs })
    }
    const format = options.format ?? 'png'
    this.lastRenderedLineIndex = pick.lineIndex
    if (format === 'raw') {
      const decoded = await this.screenshot('raw') as DecodedPng
      return {
        format: 'raw',
        pixelFormat: 'rgba',
        data: decoded.data,
        width: decoded.width,
        height: decoded.height,
        bytesPerRow: decoded.width * 4,
        timeSec: pick.timeSec,
        lineIndex: pick.lineIndex,
        fraction: pick.fraction,
        line: pick.line,
        warmupMs,
      }
    }
    const png = await this.rawPngCapture()
    const { width, height } = readPngDimensions(png)
    return {
      format: 'png',
      mime: 'image/png',
      data: png,
      width,
      height,
      timeSec: pick.timeSec,
      lineIndex: pick.lineIndex,
      fraction: pick.fraction,
      line: pick.line,
      warmupMs,
    }
  }

  private async disposeResources(): Promise<void> {
    const page = this.page
    const context = this.context
    const browser = this.browser
    const server = this.server
    this.page = null
    this.context = null
    this.browser = null
    this.cdp = null
    this.server = null
    try { if (page) await page.close().catch(() => undefined) } catch { /* ignore */ }
    try { if (context) await context.close().catch(() => undefined) } catch { /* ignore */ }
    try { if (browser) await browser.close().catch(() => undefined) } catch { /* ignore */ }
    try { if (server) await server.close() } catch { /* ignore */ }
  }

  /** Close the browser, page and static server. Idempotent. */
  async close(): Promise<void> {
    if (this.state === 'closed') return
    if (this.startPromise) await this.startPromise.catch(() => undefined)
    this.state = 'closed'
    await this.disposeResources()
    this.startPromise = null
    this.log('[folia-browser] closed')
  }

  async dispose(): Promise<void> { return this.close() }
}

/** Factory used by the plugin; the renderer starts lazily on configure(). */
export function createFoliaBrowserRenderer(options: FoliaBrowserRendererOptions = {}): FoliaBrowserRenderer {
  return new FoliaBrowserRenderer(options)
}
