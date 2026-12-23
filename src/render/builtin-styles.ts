/**
 * Folia's built-in selectable lyric styles for the vendored runtime build.
 *
 * The picker list is static (mode + Chinese display label + original Folia
 * label) and can be verified at any time against the real built bundle with
 * `readRuntimeBuiltinStyles(runtimeDir)`, which parses the registry chunk
 * referenced by mod-export.html. Tool/utility modules (random,
 * styleTransition, preview, backgrounds) are intentionally not part of this list.
 * Mirrors the current rebuilt vendor runtime: 19 built-in selectable styles
 * (tune + the previous 18). `assertBuiltinStylesMatchRuntime()` fails loudly
 * if the bundle gains/loses a registered style.
 */

import fs from 'node:fs'
import path from 'node:path'

export interface BuiltinStyle {
  /** Folia visualizerMode id, e.g. 'classic' / 'tilt'. */
  mode: string
  /** Picker label: Folia's zh-CN display name (falls back to the original name). */
  label: string
  /** Folia's zh-CN display name. */
  zhLabel: string
  /** Original built-in labelFallback embedded in the bundle (may be Chinese or English). */
  originalLabel: string
  /** Folia's English locale display name. */
  englishLabel: string
  /** Original built-in labelFallback string as embedded in the bundle. */
  labelFallback: string
  labelKey: string
  order: number
}

interface BuiltinStyleSeed {
  mode: string
  zhLabel: string
  originalLabel: string
  englishLabel: string
  labelKey: string
  order: number
}

/**
 * Seed metadata mirrored from current folia-major source (entry.tsx
 * labelFallback + src/i18n/locales/zh-CN.ts + en.ts), including tune.
 * Kept in registry order (ascending `order`), matching the bundled registry.
 */
const STYLE_SEEDS: readonly BuiltinStyleSeed[] = Object.freeze([
  { mode: 'tune', zhLabel: '调谐', originalLabel: 'Tune', englishLabel: 'Tune', labelKey: 'ui.visualizerTune', order: 5 },
  { mode: 'sonnet', zhLabel: '商籁', originalLabel: '商籁', englishLabel: 'Sonnet', labelKey: 'ui.visualizerSonnet', order: 10 },
  { mode: 'tempera', zhLabel: '凝彩', originalLabel: 'Tempera', englishLabel: 'Tempera', labelKey: 'ui.visualizerTempera', order: 20 },
  { mode: 'lumiere', zhLabel: '绘光', originalLabel: '绘光', englishLabel: 'Lumiere', labelKey: 'ui.visualizerLumiere', order: 25 },
  { mode: 'hanabi', zhLabel: '花火', originalLabel: '花火', englishLabel: 'Hanabi', labelKey: 'ui.visualizerHanabi', order: 26 },
  { mode: 'machi', zhLabel: '町景', originalLabel: '町景', englishLabel: 'Machi', labelKey: 'ui.visualizerMachi', order: 27 },
  { mode: 'nebbia', zhLabel: '雾笺', originalLabel: '雾笺', englishLabel: 'Nebbia', labelKey: 'ui.visualizerNebbia', order: 29 },
  { mode: 'metaphor', zhLabel: '隐喻', originalLabel: '隐喻', englishLabel: 'Metaphor', labelKey: 'ui.visualizerMetaphor', order: 29.5 },
  { mode: 'classic', zhLabel: '流光', originalLabel: 'Luminous', englishLabel: 'Luminous', labelKey: 'ui.visualizerClassic', order: 30 },
  { mode: 'cadenza', zhLabel: '心象', originalLabel: 'Mindscape', englishLabel: 'Mindscape', labelKey: 'ui.visualizerCadenze', order: 40 },
  { mode: 'partita', zhLabel: '云阶', originalLabel: '云阶', englishLabel: 'Partita', labelKey: 'ui.visualizerPartita', order: 50 },
  { mode: 'fume', zhLabel: '浮名', originalLabel: 'Fume', englishLabel: 'Fume', labelKey: 'ui.visualizerFume', order: 60 },
  { mode: 'tilt', zhLabel: '倾诉', originalLabel: 'Tilt', englishLabel: 'Tilt', labelKey: 'ui.visualizerTilt', order: 70 },
  { mode: 'claddagh', zhLabel: '回环', originalLabel: 'Claddagh', englishLabel: 'Claddagh', labelKey: 'ui.visualizerCladdagh', order: 80 },
  { mode: 'monet', zhLabel: '莫奈', originalLabel: 'Monet', englishLabel: 'Monet', labelKey: 'ui.visualizerMonet', order: 90 },
  { mode: 'pendolo', zhLabel: '时计', originalLabel: 'Pendolo', englishLabel: 'Pendolo', labelKey: 'ui.visualizerPendolo', order: 100 },
  { mode: 'cappella', zhLabel: '群唱', originalLabel: 'Cappella', englishLabel: 'Cappella', labelKey: 'ui.visualizerCappella', order: 110 },
  { mode: 'diorama', zhLabel: '镜台', originalLabel: '镜台', englishLabel: 'Diorama', labelKey: 'ui.visualizerDiorama', order: 120 },
  { mode: 'still', zhLabel: '静止', originalLabel: 'Still', englishLabel: 'Still', labelKey: 'ui.visualizerStill', order: 130 },
])

const SEED_BY_MODE = new Map(STYLE_SEEDS.map((seed) => [seed.mode, seed]))

/** The complete built-in selectable lyric-style list registered by the vendored Folia runtime (19 incl. tune). */
export const BUILTIN_STYLES: readonly BuiltinStyle[] = Object.freeze(
  STYLE_SEEDS.map((seed): BuiltinStyle => ({
    mode: seed.mode,
    label: seed.zhLabel,
    zhLabel: seed.zhLabel,
    originalLabel: seed.originalLabel,
    englishLabel: seed.englishLabel,
    labelFallback: seed.originalLabel,
    labelKey: seed.labelKey,
    order: seed.order,
  })),
)

/** Alias with an explicit name for callers that already use "visualizer" vocabulary. */
export const BUILTIN_VISUALIZER_STYLES = BUILTIN_STYLES

/** Ordered mode ids of every built-in selectable style. */
export const BUILTIN_STYLE_MODES: readonly string[] = Object.freeze(BUILTIN_STYLES.map((style) => style.mode))

/** Folia's default built-in style. */
export const DEFAULT_BUILTIN_STYLE_MODE = 'classic'

/**
 * Non-style utility modules in Folia's visualizer UI. They are not lyric
 * styles and must not be offered as visualizerMode values.
 */
export const VISUALIZER_UTILITY_MODES = Object.freeze(['random', 'styleTransition', 'preview'] as const)

/** Background modes are separate from lyric styles (backgroundMode only takes 'theme' | 'none' here). */
export const BUILTIN_BACKGROUND_MODES = Object.freeze(['common', 'latent', 'monet', 'nomand', 'sora', 'url'] as const)

/**
 * Built-in styles present in Folia source but not registered in the vendored
 * runtime build. Empty since the vendor runtime was rebuilt from current
 * folia-major (tune is now registered); kept for callers that display warnings.
 */
export const UNREGISTERED_SOURCE_STYLES: ReadonlyArray<{ mode: string; label: string; originalLabel: string; reason: string }> = Object.freeze([])

/** True when `mode` is one of the built-in selectable lyric styles in the vendored runtime. */
export function isBuiltinStyleMode(mode: unknown): mode is string {
  return typeof mode === 'string' && SEED_BY_MODE.has(mode)
}

/** Look up a built-in style's metadata, or undefined for mod/tool/unknown modes. */
export function getBuiltinStyle(mode: string): BuiltinStyle | undefined {
  return BUILTIN_STYLES.find((style) => style.mode === mode)
}

/** Default vendored runtime directory: <package>/vendor/folia-runtime/dist. */
export function defaultRuntimeDir(): string {
  return path.resolve(__dirname, '../../vendor/folia-runtime/dist')
}

export interface RuntimeBuiltinEntry {
  mode: string
  order: number
  labelKey: string
  labelFallback: string
}

/**
 * Registry entries as embedded in the built bundle (the minified `defineVisualizer`
 * objects carry mode + order + labelKey + labelFallback + previewSeed in order).
 */
const BUNDLE_ENTRY_PATTERN = /\{mode:`([^`]+)`,order:([0-9.]+),labelKey:`([^`]+)`,labelFallback:`([^`]+)`,previewSeed:/g

const extractEntries = (source: string): RuntimeBuiltinEntry[] => {
  const entries: RuntimeBuiltinEntry[] = []
  for (const match of source.matchAll(BUNDLE_ENTRY_PATTERN)) {
    const mode = match[1]
    const order = Number(match[2])
    if (!mode || mode.startsWith('mod:') || !Number.isFinite(order)) continue
    entries.push({ mode, order, labelKey: match[3], labelFallback: match[4] })
  }
  return entries
}

const dedupeEntries = (entries: RuntimeBuiltinEntry[]): RuntimeBuiltinEntry[] => {
  const byMode = new Map<string, RuntimeBuiltinEntry>()
  for (const entry of entries) {
    if (!byMode.has(entry.mode)) byMode.set(entry.mode, entry)
  }
  return [...byMode.values()].sort((left, right) => left.order - right.order || left.mode.localeCompare(right.mode))
}

/** Files that may hold the visualizer registry: mod-export.html references + any registry chunk. */
function registryCandidateFiles(distDir: string): string[] {
  const candidates: string[] = []
  const htmlPath = path.join(distDir, 'mod-export.html')
  if (fs.existsSync(htmlPath)) {
    const html = fs.readFileSync(htmlPath, 'utf8')
    for (const match of html.matchAll(/registry-[A-Za-z0-9_-]+\.js/g)) {
      const resolved = path.resolve(distDir, 'assets', match[0])
      if (fs.existsSync(resolved) && !candidates.includes(resolved)) candidates.push(resolved)
    }
  }
  const assetsDir = path.join(distDir, 'assets')
  if (fs.existsSync(assetsDir)) {
    for (const file of fs.readdirSync(assetsDir)) {
      if (/^registry-.*\.js$/.test(file)) {
        const resolved = path.join(assetsDir, file)
        if (!candidates.includes(resolved)) candidates.push(resolved)
      }
    }
  }
  return candidates
}

/**
 * Read the registered built-in visualizer entries from Folia's built runtime
 * bundle (not from source lists, not from this file's static table). Prefers
 * the registry chunk referenced by mod-export.html; falls back to scanning all
 * built JS chunks if the chunk layout changes in a future runtime build.
 */
export function readRuntimeBuiltinEntries(runtimeDir?: string): RuntimeBuiltinEntry[] {
  const distDir = path.resolve(runtimeDir ?? defaultRuntimeDir())
  if (!fs.existsSync(path.join(distDir, 'mod-export.html'))) {
    throw new Error(`Folia runtime not found: ${path.join(distDir, 'mod-export.html')}`)
  }
  for (const file of registryCandidateFiles(distDir)) {
    const entries = dedupeEntries(extractEntries(fs.readFileSync(file, 'utf8')))
    if (entries.length > 0) return entries
  }
  // Future-proof fallback: scan every built chunk (read lazily, skip huge maps/assets dirs).
  const assetsDir = path.join(distDir, 'assets')
  if (fs.existsSync(assetsDir)) {
    for (const file of fs.readdirSync(assetsDir).sort()) {
      if (!file.endsWith('.js')) continue
      const entries = dedupeEntries(extractEntries(fs.readFileSync(path.join(assetsDir, file), 'utf8')))
      if (entries.length > 0) return entries
    }
  }
  throw new Error(`No registered built-in visualizer entries found in Folia built bundle: ${distDir}`)
}

/** Mode ids actually registered in the built bundle, in registry order. */
export function readRuntimeBuiltinModes(runtimeDir?: string): string[] {
  return readRuntimeBuiltinEntries(runtimeDir).map((entry) => entry.mode)
}

/**
 * The runtime-confirmed built-in style list with display labels resolved from
 * the built bundle's labelKey/labelFallback plus Folia's zh-CN/en locale names.
 * Entries unknown to the static metadata still get their bundle label.
 */
export function readRuntimeBuiltinStyles(runtimeDir?: string): BuiltinStyle[] {
  return readRuntimeBuiltinEntries(runtimeDir).map((entry): BuiltinStyle => {
    const seed = SEED_BY_MODE.get(entry.mode)
    return {
      mode: entry.mode,
      label: seed?.zhLabel ?? entry.labelFallback,
      zhLabel: seed?.zhLabel ?? entry.labelFallback,
      originalLabel: seed?.originalLabel ?? entry.labelFallback,
      englishLabel: seed?.englishLabel ?? entry.labelFallback,
      labelFallback: entry.labelFallback,
      labelKey: entry.labelKey,
      order: entry.order,
    }
  })
}

/**
 * Compare the static BUILTIN_STYLES picker list with the real built bundle.
 * Throws with the exact delta (missing = registered in the bundle but absent
 * from the static list; extra = listed statically but no longer registered).
 * Returns the runtime-confirmed styles so callers can use them directly.
 */
export function assertBuiltinStylesMatchRuntime(runtimeDir?: string): BuiltinStyle[] {
  const runtime = readRuntimeBuiltinStyles(runtimeDir)
  const runtimeModes = runtime.map((style) => style.mode)
  const missing = runtimeModes.filter((mode) => !SEED_BY_MODE.has(mode))
  const extra = BUILTIN_STYLE_MODES.filter((mode) => !runtimeModes.includes(mode))
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `Built-in visualizer list is out of sync with the vendored bundle.`
      + `${missing.length > 0 ? ` Registered in bundle but absent from BUILTIN_STYLES: ${missing.join(', ')}.` : ''}`
      + `${extra.length > 0 ? ` Listed in BUILTIN_STYLES but not registered in bundle: ${extra.join(', ')}.` : ''}`,
    )
  }
  return runtime
}
