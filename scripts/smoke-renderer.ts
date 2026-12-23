/**
 * Real smoke for src/render/folia-browser.ts: launches headless Edge via
 * playwright-core against the vendored Folia export runtime, renders builtin
 * visualizers (tilt/classic) and extracted sample mods (letterpress and
 * lizi-001-particles), verifies PNG/RGBA output and measures per-frame cost.
 *
 * Run: node --import tsx scripts/smoke-renderer.ts [--modes=tilt,classic,...]
 */

import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  FoliaBrowserRenderer,
  analyzeRgbaAlpha,
  createFoliaBrowserRenderer,
  extractModZip,
  readPngDimensions,
  type FoliaRenderRequest,
  type FoliaRendererDiagnostics,
  type FoliaTheme,
} from '../src/render/folia-browser'

interface Fixture { lines: FoliaRenderRequest['lines']; theme: FoliaTheme }
interface ModeReport {
  label: string
  mode: string
  kind: 'builtin' | 'mod'
  configureMs: number
  mounted: boolean | null
  readyMs: number | null
  frames: Array<{ timeSec: number; ms: number; bytes: number; width: number; height: number; lineIndex: number }>
  preview?: { ms: number; bytes: number; timeSec: number; lineIndex: number; lineText: string; warmupMs: number; file: string }
  raw?: { ms: number; bytes: number; width: number; height: number; alpha?: ReturnType<typeof analyzeRgbaAlpha> }
}

const PLUGIN_ROOT = path.resolve(__dirname, '..')
const args = new Map<string, string>()
for (const arg of process.argv.slice(2)) {
  const match = /^--([^=]+)=(.*)$/.exec(arg)
  if (match) args.set(match[1], match[2])
}
const OUT_DIR = path.resolve(PLUGIN_ROOT, args.get('out') ?? 'test-output')
const MOD_SAMPLES = path.resolve(args.get('mod-samples') ?? 'D:/folia/mod-samples')
const WIDTH = Number(args.get('width') ?? 1280)
const HEIGHT = Number(args.get('height') ?? 720)
const WARMUP_MS = Number(args.get('warmup') ?? 1800)
// lizi-001-particles can also be passed explicitly (--modes=tilt,classic,letterpress,lizi-001-particles),
// but its iframe stage has a 700ms init race of its own that makes it flaky under CPU load;
// letterpress is the deterministic sample mod used for the default smoke.
const DEFAULT_MODES = ['tilt', 'classic', 'letterpress']
const requested = (args.get('modes') ?? process.env.FOLIA_SMOKE_MODES ?? DEFAULT_MODES.join(','))
  .split(',').map((item) => item.trim()).filter(Boolean)

const MOD_DIRS: Record<string, string> = {}
for (const id of ['letterpress', 'lizi-001-particles']) {
  const zip = path.join(MOD_SAMPLES, `${id}.zip`)
  if (!fs.existsSync(zip)) continue
  const modsRoot = path.join(OUT_DIR, 'mods')
  fs.mkdirSync(modsRoot, { recursive: true })
  const extracted = extractModZip(zip, modsRoot)
  MOD_DIRS[extracted.id] = extracted.dir
}

const fixture = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'test/fixtures/render/lines.json'), 'utf8')) as Fixture
if (!fixture.lines || fixture.lines.length === 0) throw new Error('fixture has no lyric lines')

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state += 0x6d2b79f5
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const stats = (values: number[]) => {
  if (values.length === 0) return { min: 0, p50: 0, p95: 0, max: 0, mean: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const at = (fraction: number) => sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]
  return {
    min: sorted[0], p50: at(0.5), p95: at(0.95), max: sorted[sorted.length - 1],
    mean: Math.round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
  }
}

const modeLabel = (mode: string): string => mode.replace(/^mod:/, 'mod-').replace(/[^A-Za-z0-9_.-]+/g, '-')
const modeSpec = (mode: string): { kind: 'builtin' | 'mod'; runtimeMode: string } => {
  if (mode === 'letterpress') return { kind: 'mod', runtimeMode: 'mod:letterpress:letterpress' }
  if (mode === 'lizi-001-particles') return { kind: 'mod', runtimeMode: 'mod:lizi-001-particles:stage' }
  return { kind: 'builtin', runtimeMode: mode }
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const warnings: string[] = []
  const renderer: FoliaBrowserRenderer = createFoliaBrowserRenderer({
    mods: MOD_DIRS,
    width: WIDTH,
    height: HEIGHT,
    onWarning: (message) => { warnings.push(message); process.stdout.write(`  [warn] ${message}\n`) },
  })
  const report: {
    startedAt: string
    node: string
    platform: string
    viewport: { width: number; height: number; deviceScaleFactor: number }
    browser: string | null
    startupMs: number
    modes: ModeReport[]
    alpha?: { mode: string; width: number; height: number; alpha: ReturnType<typeof analyzeRgbaAlpha>; pngBytes: number; file: string }
    warnings: string[]
    diagnostics: FoliaRendererDiagnostics | null
  } = {
    startedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    viewport: { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 },
    browser: null,
    startupMs: 0,
    modes: [],
    warnings,
    diagnostics: null,
  }

  try {
    let t0 = performance.now()
    await renderer.start()
    report.startupMs = Math.round(performance.now() - t0)
    report.browser = renderer.diagnostics.browserVersion
    process.stdout.write(`[smoke] started in ${report.startupMs}ms browser=${report.browser} origin=${renderer.origin}\n`)

    let modeIndex = 0
    for (const requestedMode of requested) {
      modeIndex += 1
      const spec = modeSpec(requestedMode)
      if (spec.kind === 'mod' && !(spec.runtimeMode.split(':')[1] in MOD_DIRS)) {
        process.stdout.write(`[smoke] skipping ${requestedMode}: zip not found in ${MOD_SAMPLES}\n`)
        continue
      }
      const label = modeLabel(spec.runtimeMode)
      const modeReport: ModeReport = {
        label, mode: spec.runtimeMode, kind: spec.kind, configureMs: 0, mounted: null, readyMs: null, frames: [],
      }
      t0 = performance.now()
      const config = await renderer.configure({
        lines: fixture.lines,
        theme: fixture.theme,
        visualizerMode: spec.runtimeMode,
        songMeta: { title: 'Renderer Smoke', artist: 'ShareMusic x Folia', duration: 24 },
        startSec: 1,
        backgroundMode: 'theme',
      })
      modeReport.configureMs = Math.round(performance.now() - t0)
      modeReport.mounted = renderer.diagnostics.mounted
      modeReport.readyMs = renderer.diagnostics.readyMs
      process.stdout.write(`[smoke] ${label}: configure ${modeReport.configureMs}ms mounted=${modeReport.mounted} readyMs=${modeReport.readyMs} mode=${config.visualizerMode}\n`)

      const frameTimes = [1, 4.9, 9.1, 13.7]
      for (const timeSec of frameTimes) {
        const frameStart = performance.now()
        const frame = await renderer.captureFrame(timeSec, { format: 'png' })
        if (frame.format !== 'png') throw new Error('expected png')
        const elapsed = Math.round(performance.now() - frameStart)
        const file = path.join(OUT_DIR, `${label}-t${timeSec}.png`)
        fs.writeFileSync(file, frame.data)
        modeReport.frames.push({ timeSec, ms: elapsed, bytes: frame.data.length, width: frame.width, height: frame.height, lineIndex: frame.lineIndex })
        process.stdout.write(`  frame t=${timeSec}s ${elapsed}ms ${frame.data.length}B ${frame.width}x${frame.height} line=${frame.lineIndex} -> ${path.basename(file)}\n`)
      }

      // Raw RGBA path: decode + alpha stats at line 1 midpoint.
      const rawStart = performance.now()
      const raw = await renderer.captureFrame(4.9, { format: 'raw' })
      if (raw.format !== 'raw') throw new Error('expected raw')
      const rawMs = Math.round(performance.now() - rawStart)
      fs.writeFileSync(path.join(OUT_DIR, `${label}-t4.9.rgba`), raw.data)
      const alpha = analyzeRgbaAlpha(raw.data)
      modeReport.raw = { ms: rawMs, bytes: raw.data.length, width: raw.width, height: raw.height, alpha }
      process.stdout.write(`  raw ${rawMs}ms ${raw.data.length}B ${raw.width}x${raw.height} alpha[min=${alpha.minAlpha} max=${alpha.maxAlpha} opaque=${alpha.opaque}]\n`)

      // Real single-frame preview from a random line.
      const previewStart = performance.now()
      const preview = await renderer.capturePreview({ random: mulberry32(20261223 + modeIndex), warmupMs: WARMUP_MS })
      if (preview.format !== 'png') throw new Error('expected png preview')
      const previewMs = Math.round(performance.now() - previewStart)
      const previewFile = path.join(OUT_DIR, `preview-${label}.png`)
      fs.writeFileSync(previewFile, preview.data)
      modeReport.preview = {
        ms: previewMs, bytes: preview.data.length, timeSec: preview.timeSec, lineIndex: preview.lineIndex,
        lineText: preview.line.fullText, warmupMs: preview.warmupMs, file: path.relative(PLUGIN_ROOT, previewFile).replace(/\\/g, '/'),
      }
      process.stdout.write(`  preview ${previewMs}ms ${preview.data.length}B line=${preview.lineIndex} t=${preview.timeSec.toFixed(2)}s "${preview.line.fullText}" -> ${path.basename(previewFile)}\n`)
      report.modes.push(modeReport)
    }

    // Prove transparency: backgroundMode 'none' must yield real alpha in the PNG.
    const alphaStart = performance.now()
    await renderer.configure({
      lines: fixture.lines,
      theme: fixture.theme,
      visualizerMode: 'classic',
      songMeta: { title: 'Alpha Smoke', artist: 'ShareMusic x Folia', duration: 24 },
      startSec: 0.5,
      backgroundMode: 'none',
    })
    const alphaFrame = await renderer.captureFrame(1.4, { format: 'raw' })
    if (alphaFrame.format !== 'raw') throw new Error('expected raw')
    const alphaStats = analyzeRgbaAlpha(alphaFrame.data)
    const alphaPng = await renderer.screenshot('png')
    const alphaPngBuffer = alphaPng as Buffer
    const alphaFile = path.join(OUT_DIR, 'classic-transparent.png')
    fs.writeFileSync(alphaFile, alphaPngBuffer)
    report.alpha = {
      mode: 'classic', width: alphaFrame.width, height: alphaFrame.height,
      alpha: alphaStats, pngBytes: alphaPngBuffer.length, file: path.relative(PLUGIN_ROOT, alphaFile).replace(/\\/g, '/'),
    }
    process.stdout.write(`[smoke] transparency ${Math.round(performance.now() - alphaStart)}ms transparent=${alphaStats.transparent}/${alphaStats.total} minAlpha=${alphaStats.minAlpha} maxAlpha=${alphaStats.maxAlpha}\n`)

    report.diagnostics = renderer.diagnostics
  } finally {
    await renderer.close()
  }

  const pngTimes = report.modes.flatMap((mode) => mode.frames.map((frame) => frame.ms))
  const rawTimes = report.modes.map((mode) => mode.raw?.ms).filter((value): value is number => typeof value === 'number')
  const previewTimes = report.modes.map((mode) => mode.preview?.ms).filter((value): value is number => typeof value === 'number')
  const summary = {
    startupMs: report.startupMs,
    configureMs: Object.fromEntries(report.modes.map((mode) => [mode.label, mode.configureMs])),
    pngCaptureMs: stats(pngTimes),
    rawCaptureMs: stats(rawTimes),
    previewMs: stats(previewTimes),
    framesCaptured: pngTimes.length,
    pngBytes: stats(report.modes.flatMap((mode) => mode.frames.map((frame) => frame.bytes))),
  }
  report.diagnostics = renderer.diagnostics
  const reportPath = path.join(OUT_DIR, 'renderer-smoke-report.json')
  fs.writeFileSync(reportPath, JSON.stringify({ ...report, summary }, null, 2))
  process.stdout.write(`\n[smoke] summary ${JSON.stringify(summary)}\n`)
  process.stdout.write(`[smoke] report -> ${reportPath}\n`)
}

main().catch((error) => {
  process.stderr.write(`[smoke] FAILED: ${error instanceof Error ? `${error.message}\n${error.stack}` : String(error)}\n`)
  process.exitCode = 1
})
