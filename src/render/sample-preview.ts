/** One rich demo frame per style: main lyric + translation + harmony/background vocal. Builtins are bundled; mods cache by digest. */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Config, RuntimePaths } from '../config'
import { DEFAULT_THEME } from '../theme/defaults'
import { FoliaBrowserRenderer } from './folia-browser'
import type { ModRegistry } from '../mods/registry'
import { isNebbiaStyle, NEBBIA_BACKDROP_CSS } from './style-background'

export const SAMPLE_PREVIEW_VERSION = 'sample-rich-png-v1'
export const SAMPLE_PREVIEW_TIME_SEC = 2.2
export const SAMPLE_MAIN_TEXT = '夜色落在窗台 晚风轻轻唱'
export const SAMPLE_TRANSLATION = 'Night settles on the sill; the soft breeze sings'
export const SAMPLE_HARMONY_TEXT = '（和声）让星光为我引路'
export const SAMPLE_HARMONY_TRANSLATION = 'Harmony: let the starlight guide me home'
/** The export page has no standalone shared harmony overlay, so the example subtitle also prints
 * the active harmony line. Styles that render backgroundVocals natively still receive the structured field. */
export const SAMPLE_VISIBLE_SUBTITLE = `${SAMPLE_TRANSLATION}  ♪ ${SAMPLE_HARMONY_TEXT}`

function timedWords(text: string, startTime: number, endTime: number) {
  const units = Array.from(text)
  const step = (endTime - startTime) / Math.max(1, units.length)
  return units.map((value, index) => ({ text: value, startTime: startTime + step * index, endTime: startTime + step * (index + 1) }))
}

/** Raw Folia Line objects (including backgroundVocals) used verbatim by every style preview. */
export const SAMPLE_LYRICS = Object.freeze([
  {
    fullText: SAMPLE_MAIN_TEXT, translation: SAMPLE_VISIBLE_SUBTITLE,
    words: timedWords(SAMPLE_MAIN_TEXT, 0, 5.6), startTime: 0, endTime: 5.6,
    backgroundVocals: [{
      text: SAMPLE_HARMONY_TEXT, translation: SAMPLE_HARMONY_TRANSLATION,
      words: timedWords(SAMPLE_HARMONY_TEXT, 0.5, 5.3), startTime: 0.5, endTime: 5.3,
    }],
  },
  {
    fullText: '故事写进星光里', translation: 'Our story is written among the stars',
    words: timedWords('故事写进星光里', 5.6, 9), startTime: 5.6, endTime: 9,
  },
])

export interface SamplePreviewResult { path: string; png: Buffer }
export interface SamplePreviewProvider { samplePreviewFor(style: { mode: string }): Promise<SamplePreviewResult | undefined> }

export function bundledSamplePreviewPath(mode: string): string {
  return path.join(__dirname, '..', '..', 'assets', 'previews', `${mode}.png`)
}

export function samplePreviewKey(version: string | null, digest: string | null): string {
  return createHash('sha256').update(`${SAMPLE_PREVIEW_VERSION}:${version ?? ''}:${digest ?? ''}`).digest('hex').slice(0, 16)
}

/** Render exactly one real Folia frame with main text, translation and an active harmony line. */
export async function renderSamplePreviewPng(options: {
  runtimeDir: string; browserPath?: string; width: number; height: number
  backend?: 'software' | 'webgpu'; styleMode: string; mods: Record<string, string>; outputPath: string
}): Promise<Buffer> {
  const neb = isNebbiaStyle(options.styleMode)
  const backgroundMode = neb ? 'none' : 'theme'
  const renderer = new FoliaBrowserRenderer({
    runtimeDir: options.runtimeDir, browserPath: options.browserPath || undefined, width: options.width, height: options.height,
    backend: options.backend, mods: options.mods, defaultBackgroundMode: backgroundMode, opaqueBackdrop: false,
    defaultPreviewWarmupMs: 250,
  })
  try {
    await renderer.configure({
      lines: SAMPLE_LYRICS as any, visualizerMode: options.styleMode, theme: DEFAULT_THEME,
      songMeta: { title: 'Folia 示例预览', artist: 'ShareMusic × Folia', duration: 10 },
      startSec: SAMPLE_PREVIEW_TIME_SEC, backgroundMode, transparent: backgroundMode === 'none',
    })
    if (neb) await renderer.setBackdropCss(NEBBIA_BACKDROP_CSS)
    await renderer.settleAt(SAMPLE_PREVIEW_TIME_SEC, 3000)
    const png = await renderer.captureFramePng(SAMPLE_PREVIEW_TIME_SEC)
    fs.mkdirSync(path.dirname(options.outputPath), { recursive: true })
    fs.writeFileSync(options.outputPath, png)
    return png
  } finally { await renderer.close().catch(() => undefined) }
}

/** Bundled builtin PNGs are read-only. A mod renders only when its digest has no cached sample PNG. */
export class ModSamplePreviewCache implements SamplePreviewProvider {
  private readonly inflight = new Map<string, Promise<SamplePreviewResult>>()
  constructor(private readonly config: Config, private readonly paths: RuntimePaths, private readonly registry: ModRegistry,
    private readonly onLog: (message: string) => void = () => {}) {}

  async samplePreviewFor(style: { mode: string }): Promise<SamplePreviewResult | undefined> {
    if (!style.mode.startsWith('mod:')) {
      const bundled = bundledSamplePreviewPath(style.mode)
      return fs.existsSync(bundled) ? { path: bundled, png: fs.readFileSync(bundled) } : undefined
    }
    const [, modId, visualizerId] = style.mode.split(':')
    const record = this.registry.getRecord(modId ?? '')
    if (!record || record.status !== 'loaded' || !record.digest || !(record.visualizerIds ?? []).includes(visualizerId ?? '')) return undefined
    const key = samplePreviewKey(record.version, record.digest)
    const dir = path.join(this.paths.artifactsDir, 'previews', 'modules')
    const file = path.join(dir, `${modId}-${visualizerId}-${key}.png`)
    if (fs.existsSync(file)) { const png = fs.readFileSync(file); if (png.length > 1024) return { path: file, png } }
    const running = this.inflight.get(file)
    if (running) return running
    const promise = (async () => {
      this.onLog(`渲染模组示例预览：${record.name} / ${visualizerId}`)
      const png = await renderSamplePreviewPng({
        runtimeDir: this.paths.runtimeDir, browserPath: this.config.render.browserPath || undefined,
        width: this.config.render.width, height: this.config.render.height, backend: this.config.render.backend,
        styleMode: style.mode, outputPath: file,
        mods: Object.fromEntries(this.registry.getSnapshot().records.filter(r => r.status === 'loaded' && r.dirPath && r.clientRelative).map(r => [r.id, r.dirPath!])),
      })
      return { path: file, png }
    })()
    this.inflight.set(file, promise)
    try { return await promise } finally { this.inflight.delete(file) }
  }

  async warmUp(): Promise<void> {
    for (const record of this.registry.getSnapshot().records) {
      if (record.status !== 'loaded') continue
      for (const mode of record.modes ?? []) {
        if (!mode.startsWith('mod:')) continue
        const id = mode.split(':')[2]
        if (!id || !(record.visualizerIds ?? []).includes(id)) continue
        try { await this.samplePreviewFor({ mode }) } catch (error) { this.onLog(`模组示例预览失败 ${mode}：${error instanceof Error ? error.message : String(error)}`) }
      }
    }
  }
}
