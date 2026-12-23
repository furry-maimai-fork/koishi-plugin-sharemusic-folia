/** Compare real Folia frame cost: forced SwiftShader CPU vs WebGPU-preference hardware GPU backend. */

import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { FoliaBrowserRenderer, type RenderBackend } from '../src/render/folia-browser'
import { DEFAULT_THEME } from '../src/theme'

const arg = (name: string, fallback: string) => {
  const hit = process.argv.find(value => value.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const mode = arg('mode', 'tilt')
const width = Number(arg('width', '1280'))
const height = Number(arg('height', '720'))
const background = arg('background', 'theme') === 'transparent' ? 'transparent' as const : 'theme' as const
const lines = JSON.parse(fs.readFileSync(path.resolve('test/fixtures/render/lines.json'), 'utf8')).lines
const outputDir = path.resolve('test-output/backend-benchmark')
fs.mkdirSync(outputDir, { recursive: true })

async function benchmark(backend: RenderBackend) {
  const renderer = new FoliaBrowserRenderer({ backend, width, height, opaqueBackdrop: background !== 'theme', defaultBackgroundMode: background === 'theme' ? 'theme' : 'none', onLog: m => console.log(' ', m), onWarning: m => console.log('  warn', m) })
  try {
    const start = performance.now()
    await renderer.start()
    const startMs = performance.now() - start
    const configureStart = performance.now()
    await renderer.configure({ lines, visualizerMode: mode, theme: DEFAULT_THEME, songMeta: { title: 'Backend Benchmark', artist: 'ShareMusic', duration: 16 }, startSec: 0.5, backgroundMode: background === 'theme' ? 'theme' : 'none', transparent: background !== 'theme' })
    const configureMs = performance.now() - configureStart
    const results: Array<{ t: number; ms: number; bytes: number }> = []
    const times = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 4.2, 4.3, 8.2, 8.3]
    for (const t of times) {
      const frameStart = performance.now()
      const png = await renderer.captureFramePng(t)
      const ms = performance.now() - frameStart
      results.push({ t, ms: Number(ms.toFixed(1)), bytes: png.length })
      if (t === times[0] || t === 4.2) fs.writeFileSync(path.join(outputDir, `${mode}-${backend}-${background}-${String(t).replace('.', '_')}.png`), png)
      if (t === times[0]) {
        // Decode-able PNG evidence for WebGPU vs software is written above. No visual heuristics here.
      }
    }
    const diag = renderer.diagnostics
    return {
      backendRequested: backend,
      mode, width, height, background, startMs: Number(startMs.toFixed(1)), configureMs: Number(configureMs.toFixed(1)), frames: results,
      sameLineAverageMs: Number((results.slice(0, 6).reduce((sum, item) => sum + item.ms, 0) / 6).toFixed(1)),
      diagnostics: { browserVersion: diag.browserVersion, webglVendor: diag.webglVendor, webglRenderer: diag.webglRenderer, webgpuAvailable: diag.webgpuAvailable, webgpuAdapterVendor: diag.webgpuAdapterVendor, webgpuAdapterArchitecture: diag.webgpuAdapterArchitecture, hardwareAccelerated: diag.hardwareAccelerated, consoleErrors: diag.consoleErrors.length, warnings: diag.warnings.length },
    }
  } finally {
    await renderer.close()
  }
}

async function main() {
  const report: any[] = []
  for (const backend of ['software', 'webgpu'] as const) {
    try {
      const result = await benchmark(backend)
      report.push(result)
      console.log(JSON.stringify(result))
    } catch (error) {
      const failure = { backendRequested: backend, error: error instanceof Error ? error.stack ?? error.message : String(error) }
      report.push(failure)
      console.log(JSON.stringify(failure))
    }
  }
  fs.writeFileSync(path.join(outputDir, `report-${mode}-${width}x${height}-${background}.json`), JSON.stringify(report, null, 2))
}
void main()
