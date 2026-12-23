/**
 * Real export audit for every built-in Folia visualizer registered in the
 * vendored runtime bundle.
 *
 * Run: node --import tsx scripts/audit-builtin-styles.ts [--backend=webgpu|software] [--width=640 --height=360] [--modes=classic,tilt]
 *
 * For each registered mode it configures the real export runtime, captures a
 * low-resolution PNG, decodes it and records configure/capture cost, mount
 * readiness, non-blank pixel statistics and runtime errors. Results are saved
 * under test-output/builtin-styles-audit-<backend>.json with PNGs in
 * test-output/builtin-audit/<backend>/<mode>.png.
 */

import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  FoliaRenderError,
  createFoliaBrowserRenderer,
  decodePngToRgba,
  readPngDimensions,
  type FoliaBrowserRenderer,
  type FoliaRendererDiagnostics,
  type FoliaRenderRequest,
  type FoliaTheme,
  type RenderBackend,
} from '../src/render/folia-browser'
import {
  BUILTIN_STYLE_MODES,
  assertBuiltinStylesMatchRuntime,
  readRuntimeBuiltinEntries,
} from '../src/render/builtin-styles'

interface Fixture { lines: FoliaRenderRequest['lines']; theme: FoliaTheme }

interface StyleAuditResult {
  mode: string
  ok: boolean
  reason: string | null
  note: string | null
  heuristicFlag: string | null
  errorCode: string | null
  errorMessage: string | null
  startMs: number
  configureMs: number
  captureMs: number
  readyMs: number | null
  mounted: boolean | null
  bytes: number
  width: number | null
  height: number | null
  nonBlank: boolean
  attempts: number
  lumaStdDev: number
  distinctColors: number
  lineIndex: number | null
  file: string | null
  consoleErrors: string[]
  warnings: string[]
}

const PLUGIN_ROOT = path.resolve(__dirname, '..')
const args = new Map<string, string>()
const flags = new Set<string>()
for (const arg of process.argv.slice(2)) {
  const match = /^--([^=]+)=(.*)$/.exec(arg)
  if (match) args.set(match[1], match[2])
  else if (arg.startsWith('--')) flags.add(arg.slice(2))
}
const OUT_DIR = path.resolve(PLUGIN_ROOT, args.get('out') ?? 'test-output')
const WIDTH = Number(args.get('width') ?? 640)
const HEIGHT = Number(args.get('height') ?? 360)
const BACKEND: RenderBackend = args.get('backend') === 'software' ? 'software' : 'webgpu'
const PNG_DIR = path.join(OUT_DIR, 'builtin-audit', BACKEND)
fs.mkdirSync(PNG_DIR, { recursive: true })
const fixture = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'test/fixtures/render/lines.json'), 'utf8')) as Fixture

/**
 * Human-reviewed exceptions to the automatic "non-blank frame" byte/luma
 * heuristic. Kept as notes instead of lowering the threshold: nebbia's dark
 * frame contains real lyric/subtitle text but compresses to ~18KB at 640x360.
 * (Its software-backend frame is much brighter; see the software audit.)
 */
const KNOWN_DIM_STYLE_NOTES: Record<string, string> = {
  nebbia: 'Dim frame below the automatic byte/luma threshold; manual review confirmed a real text frame. Kept as a non-blank-heuristic false positive; threshold not lowered.',
}

/** Luma spread + distinct sampled colors: catches a completely blank/black frame. */
function imageStats(rgba: Buffer): { lumaStdDev: number; distinctColors: number } {
  const colors = new Set<number>()
  let sum = 0
  let sumSquares = 0
  let count = 0
  const pixelCount = rgba.length / 4
  const step = Math.max(1, Math.floor(pixelCount / 40_000))
  for (let pixel = 0; pixel < pixelCount; pixel += step) {
    const offset = pixel * 4
    const r = rgba[offset]
    const g = rgba[offset + 1]
    const b = rgba[offset + 2]
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    sum += luma
    sumSquares += luma * luma
    count += 1
    if (colors.size < 512) colors.add((r << 16) | (g << 8) | b)
  }
  const mean = count > 0 ? sum / count : 0
  const variance = count > 0 ? Math.max(0, sumSquares / count - mean * mean) : 0
  return { lumaStdDev: Number(Math.sqrt(variance).toFixed(2)), distinctColors: colors.size }
}

function errorInfo(error: unknown): { code: string | null; message: string } {
  if (error instanceof FoliaRenderError) return { code: error.code, message: error.message.slice(0, 2000) }
  if (error instanceof Error) return { code: null, message: error.message.slice(0, 2000) }
  return { code: null, message: String(error).slice(0, 2000) }
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString()
  const runtimeEntries = readRuntimeBuiltinEntries()
  let staticListMatches = true
  let staticListError: string | null = null
  try {
    assertBuiltinStylesMatchRuntime()
  } catch (error) {
    staticListMatches = false
    staticListError = errorInfo(error).message
  }
  const runtimeModes = runtimeEntries.map((entry) => entry.mode)
  const unknownStatic = BUILTIN_STYLE_MODES.filter((mode) => !runtimeModes.includes(mode))
  const requested = args.get('modes')?.split(',').map((item) => item.trim()).filter(Boolean)
  const modes = requested ? requested.filter((mode) => runtimeModes.includes(mode)) : runtimeModes
  if (requested) {
    const missing = requested.filter((mode) => !runtimeModes.includes(mode))
    for (const mode of missing) process.stdout.write(`[audit] requested mode "${mode}" is NOT registered in the vendored runtime bundle — skipped\n`)
  }

  const warnings: string[] = []
  let environment: FoliaRendererDiagnostics | null = null
  // Fresh browser/page per style is the default: switching visualizer modes in
  // one page can race folia-browser's mount probe against the previous style's
  // still-mounted DOM (blank first frame). --reuse is available for comparison.
  const reuseRenderer = flags.has('reuse')
  let sharedRenderer: FoliaBrowserRenderer | null = null
  const createRenderer = (): FoliaBrowserRenderer => createFoliaBrowserRenderer({
    width: WIDTH,
    height: HEIGHT,
    backend: BACKEND,
    readyTimeoutMs: 10000,
    configureTimeoutMs: 45000,
    captureTimeoutMs: 45000,
    onWarning: (message) => {
      if (warnings.length < 200) warnings.push(message)
      process.stdout.write(`  [warn] ${message}\n`)
    },
  })

  const results: StyleAuditResult[] = []
  try {
    for (const mode of modes) {
      let active: FoliaBrowserRenderer | null = reuseRenderer ? (sharedRenderer ??= createRenderer()) : createRenderer()
      const warningsBefore = warnings.length
      const result: StyleAuditResult = {
        mode, ok: false, reason: null, note: null, heuristicFlag: null, errorCode: null, errorMessage: null,
        startMs: 0, configureMs: 0, captureMs: 0, readyMs: null, mounted: null, bytes: 0, width: null, height: null,
        nonBlank: false, attempts: 0, lumaStdDev: 0, distinctColors: 0, lineIndex: null, file: null, consoleErrors: [], warnings: [],
      }
      try {
        let t = performance.now()
        await active.start()
        result.startMs = Math.round(performance.now() - t)
        if (!environment) {
          environment = active.diagnostics
          process.stdout.write(`[audit] backend=${BACKEND} viewport=${WIDTH}x${HEIGHT} runtimeModes=${runtimeModes.length} browser=${environment.browserVersion} freshRendererPerStyle=${!reuseRenderer}\n`)
          process.stdout.write(`[audit] env: webglRenderer=${JSON.stringify(environment.webglRenderer)} hardwareAccelerated=${environment.hardwareAccelerated} webgpuAvailable=${environment.webgpuAvailable} webgpuAdapter=${environment.webgpuAdapterVendor ?? '?'}/${environment.webgpuAdapterArchitecture ?? '?'} start=${result.startMs}ms\n`)
        }
        t = performance.now()
        await active.configure({
          lines: fixture.lines,
          theme: fixture.theme,
          visualizerMode: mode,
          songMeta: { title: 'Builtin Style Audit', artist: 'ShareMusic x Folia', duration: 24 },
          startSec: 5.2,
          backgroundMode: 'theme',
        })
        result.configureMs = Math.round(performance.now() - t)
        result.mounted = active.diagnostics.mounted
        result.readyMs = active.diagnostics.readyMs
        t = performance.now()
        // Some real visualizers (e.g. machi) mount their canvas just after the
        // DOM probe sees the subtitle; a blank first screenshot is not a
        // failure until a few real-time polls still show only background+subtitle.
        // A solid-theme+subtitle frame is ~14-20KB at 640x360; real styles are
        // >=140KB. Keep a size floor proportional to pixel count.
        const minContentBytes = Math.max(20_000, Math.round(WIDTH * HEIGHT * 0.15))
        let frame: Awaited<ReturnType<FoliaBrowserRenderer['captureFrame']>> | null = null
        let pngDims = { width: 0, height: 0 }
        let stats = { lumaStdDev: 0, distinctColors: 0 }
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          result.attempts = attempt
          frame = await active.captureFrame(5.2, { format: 'png' })
          if (frame.format !== 'png') throw new Error('unexpected non-png capture')
          pngDims = readPngDimensions(frame.data)
          const decoded = decodePngToRgba(frame.data)
          stats = imageStats(decoded.data)
          result.bytes = frame.data.length
          result.width = frame.width
          result.height = frame.height
          result.lineIndex = frame.lineIndex
          result.lumaStdDev = stats.lumaStdDev
          result.distinctColors = stats.distinctColors
          result.nonBlank = stats.lumaStdDev > 1 && stats.distinctColors >= 16
          if (frame.data.length >= minContentBytes && result.nonBlank && pngDims.width === WIDTH && pngDims.height === HEIGHT) break
          if (attempt < 5 && !flags.has('no-retry')) await new Promise((resolve) => setTimeout(resolve, 600))
        }
        result.captureMs = Math.round(performance.now() - t)
        if (!frame || frame.format !== 'png') throw new Error('no png capture')
        const file = path.join(PNG_DIR, `${mode}.png`)
        fs.writeFileSync(file, frame.data)
        result.file = path.relative(PLUGIN_ROOT, file).replace(/\\/g, '/')
        if (pngDims.width !== WIDTH || pngDims.height !== HEIGHT) {
          result.reason = 'wrong-dimensions'
        } else if (result.mounted !== true) {
          result.reason = 'mount-probe-not-ready'
        } else if (result.bytes < minContentBytes || !result.nonBlank) {
          const heuristic = `blank-or-background-only-frame(${result.bytes}<${minContentBytes},luma=${result.lumaStdDev},colors=${result.distinctColors})`
          if (KNOWN_DIM_STYLE_NOTES[mode]) {
            result.ok = true
            result.heuristicFlag = heuristic
            result.note = KNOWN_DIM_STYLE_NOTES[mode]
          } else {
            result.reason = heuristic
          }
        } else {
          result.ok = true
        }
      } catch (error) {
        const info = errorInfo(error)
        result.errorCode = info.code
        result.errorMessage = info.message
        result.reason = info.code ?? 'error'
      }
      if (active) {
        result.consoleErrors = [...active.diagnostics.consoleErrors]
        result.warnings = active.diagnostics.warnings.slice(0)
        if (!reuseRenderer || !result.ok) {
          await active.close().catch(() => undefined)
          if (reuseRenderer) sharedRenderer = null
        }
      }
      if (result.warnings.length === 0 && warnings.length > warningsBefore) result.warnings = warnings.slice(warningsBefore)
      results.push(result)
      process.stdout.write(
        `[audit] ${mode.padEnd(9)} ${result.ok ? 'OK  ' : 'FAIL'} start=${result.startMs}ms configure=${result.configureMs}ms capture=${result.captureMs}ms attempts=${result.attempts} bytes=${result.bytes}`
        + ` mounted=${result.mounted} lumaStd=${result.lumaStdDev} colors=${result.distinctColors}`
        + `${result.reason ? ` reason=${result.reason}` : ''}${result.note ? ` note=${result.note}` : ''}${result.errorMessage ? ` error=${result.errorMessage.replace(/\s+/g, ' ').slice(0, 220)}` : ''}\n`,
      )
    }
  } finally {
    if (sharedRenderer) await sharedRenderer.close().catch(() => undefined)
  }

  const succeeded = results.filter((result) => result.ok)
  const failed = results.filter((result) => !result.ok)
  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    backend: BACKEND,
    viewport: { width: WIDTH, height: HEIGHT },
    runtime: {
      registeredModes: runtimeModes,
      registeredEntries: runtimeEntries,
      staticListMatches,
      staticListError,
      unknownStatic,
    },
    environment,
    summary: {
      registered: runtimeModes.length,
      tested: results.length,
      succeeded: succeeded.length,
      failed: failed.length,
      failedModes: failed.map((result) => result.mode),
      okModes: succeeded.map((result) => result.mode),
      configureMs: results.map((result) => result.configureMs),
      captureMs: results.map((result) => result.captureMs),
    },
    results,
    warnings,
  }
  const reportPath = path.join(OUT_DIR, `builtin-styles-audit-${BACKEND}.json`)
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2))
  process.stdout.write(`\n[audit] ${succeeded.length}/${results.length} styles OK with backend=${BACKEND}; failed=${failed.map((result) => result.mode).join(',') || 'none'}\n`)
  process.stdout.write(`[audit] report -> ${reportPath}\n`)
  if (failed.length > 0) process.exitCode = 2
}

main().catch((error) => {
  process.stderr.write(`[audit] FAILED: ${error instanceof Error ? `${error.message}\n${error.stack}` : String(error)}\n`)
  process.exitCode = 1
})
