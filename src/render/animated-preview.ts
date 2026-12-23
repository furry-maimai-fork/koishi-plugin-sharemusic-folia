/** Real Folia animated previews: bundled GIFs for builtins and digest-keyed cached GIFs for local mods. */

import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Config, RuntimePaths } from '../config'
import { DEFAULT_THEME } from '../theme/defaults'
import { FoliaBrowserRenderer, type FoliaAudioFrame } from './folia-browser'
import { isNebbiaStyle, NEBBIA_BACKDROP_CSS } from './style-background'
import type { ModRegistry } from '../mods/registry'

export const ANIMATED_PREVIEW_VERSION = 'gif-v4-full4s-50fps-200f'
/** 20ms between frames; QQ renders the animation smoothly without the old sparse-GIF tearing. */
export const ANIMATED_PREVIEW_FRAME_MS = 20
export const ANIMATED_PREVIEW_FPS = 1000 / ANIMATED_PREVIEW_FRAME_MS
/** Entire demo timeline 0..4s, not a three-second excerpt. */
export const ANIMATED_PREVIEW_DURATION_SEC = 4
export const ANIMATED_PREVIEW_FRAMES = ANIMATED_PREVIEW_DURATION_SEC * ANIMATED_PREVIEW_FPS
export const DEMO_LYRICS = Object.freeze([
  { fullText: '夜色落在窗台', startTime: 0, endTime: 1.0 },
  { fullText: '风吹过旧时的歌', startTime: 1.0, endTime: 2.1 },
  { fullText: '向远方慢慢走去', startTime: 2.1, endTime: 4.0 },
])

export interface AnimatedPreviewResult { path: string; gif: Buffer }
export interface AnimatedPreviewProvider { previewFor(style: { mode: string }): Promise<AnimatedPreviewResult | undefined> }

/** Bundled builtin previews are shipped in assets/previews; mod previews live in the writable data dir. */
export function bundledAnimatedPreviewPath(mode: string): string {
  return path.join(__dirname, '..', '..', 'assets', 'previews', `${mode}.gif`)
}

export function modPreviewKey(version: string | null, digest: string | null): string {
  return createHash('sha256').update(`${ANIMATED_PREVIEW_VERSION}:${version ?? ''}:${digest ?? ''}`).digest('hex').slice(0, 16)
}

async function encodeGif(frames: Buffer[], outputPath: string, ffmpegPath: string, signal?: AbortSignal): Promise<void> {
  if (!frames.length) throw new Error('ANIMATED_PREVIEW_NO_FRAMES')
  const work = `${outputPath}.${process.pid}.${randomBytes(4).toString('hex')}.frames`
  fs.mkdirSync(work, { recursive: true })
  try {
    frames.forEach((frame, index) => fs.writeFileSync(path.join(work, `frame-${String(index).padStart(3, '0')}.png`), frame))
    const tmp = `${outputPath}.${process.pid}.tmp.gif`
    const args = ['-v', 'error', '-nostdin', '-y', '-framerate', String(ANIMATED_PREVIEW_FPS), '-i', path.join(work, 'frame-%03d.png'),
      '-vf', 'scale=384:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle',
      '-loop', '0', tmp]
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
      let stderr = ''
      const abort = () => child.kill('SIGKILL')
      signal?.addEventListener('abort', abort, { once: true })
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000) })
      child.once('error', reject)
      child.once('exit', code => {
        signal?.removeEventListener('abort', abort)
        if (signal?.aborted) return reject(new Error('ANIMATED_PREVIEW_ABORTED'))
        if (code !== 0) return reject(new Error(`ANIMATED_PREVIEW_FFMPEG_FAILED: ${stderr.trim()}`))
        fs.renameSync(tmp, outputPath); resolve()
      })
    })
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }) } catch { /* best effort */ }
  }
}

/** Render a short, real, looping Folia animation containing two lyric changes. */
export async function renderAnimatedPreviewGif(options: {
  runtimeDir: string; browserPath?: string; ffmpegPath: string; width: number; height: number
  backend?: 'software' | 'webgpu'; styleMode: string; mods: Record<string, string>; outputPath: string
  fps?: number; frames?: number; backgroundMode?: 'none' | 'theme'; signal?: AbortSignal
}): Promise<Buffer> {
  const fps = options.fps ?? ANIMATED_PREVIEW_FPS
  const frameCount = options.frames ?? ANIMATED_PREVIEW_FRAMES
  const dedicatedBackdrop = isNebbiaStyle(options.styleMode)
  const background = dedicatedBackdrop ? 'none' : (options.backgroundMode ?? 'theme')
  const renderer = new FoliaBrowserRenderer({
    runtimeDir: options.runtimeDir, browserPath: options.browserPath || undefined, width: options.width, height: options.height,
    backend: options.backend, mods: options.mods, defaultBackgroundMode: background, opaqueBackdrop: background === 'none' && !dedicatedBackdrop,
    defaultPreviewWarmupMs: 250,
  })
  try {
    await renderer.configure({
      lines: DEMO_LYRICS as any, visualizerMode: options.styleMode, theme: DEFAULT_THEME,
      songMeta: { title: 'Folia 动态预览', artist: 'ShareMusic × Folia', duration: ANIMATED_PREVIEW_DURATION_SEC }, startSec: 0,
      backgroundMode: background, transparent: background === 'none',
    })
    if (dedicatedBackdrop) await renderer.setBackdropCss(NEBBIA_BACKDROP_CSS)
    await renderer.settleAt(0, 3000)
    const frames: Buffer[] = []
    for (let i = 0; i < frameCount; i += 1) {
      if (options.signal?.aborted) throw new Error('ANIMATED_PREVIEW_ABORTED')
      frames.push(await renderer.captureFramePng(i / fps))
    }
    fs.mkdirSync(path.dirname(options.outputPath), { recursive: true })
    await encodeGif(frames, options.outputPath, options.ffmpegPath, options.signal)
    return fs.readFileSync(options.outputPath)
  } finally { await renderer.close().catch(() => undefined) }
}

/** Builtins come from read-only assets. Mods render once per content digest, stored in artifacts/previews/mods. */
export class ModAnimatedPreviewCache implements AnimatedPreviewProvider {
  private readonly inflight = new Map<string, Promise<AnimatedPreviewResult>>()
  constructor(private readonly config: Config, private readonly paths: RuntimePaths, private readonly registry: ModRegistry,
    private readonly onLog: (message: string) => void = () => {}) {}

  async previewFor(style: { mode: string }): Promise<AnimatedPreviewResult | undefined> {
    if (!style.mode.startsWith('mod:')) {
      const bundled = bundledAnimatedPreviewPath(style.mode)
      return fs.existsSync(bundled) ? { path: bundled, gif: fs.readFileSync(bundled) } : undefined
    }
    const [, modId, visualizerId] = style.mode.split(':')
    const record = this.registry.getRecord(modId ?? '')
    if (!record || record.status !== 'loaded' || !record.digest || !(record.visualizerIds ?? []).includes(visualizerId ?? '')) return undefined
    const key = modPreviewKey(record.version, record.digest)
    const dir = path.join(this.paths.artifactsDir, 'previews', 'mods')
    const file = path.join(dir, `${modId}-${visualizerId}-${key}.gif`)
    if (fs.existsSync(file)) { const gif = fs.readFileSync(file); if (gif.length > 1024) return { path: file, gif } }
    const running = this.inflight.get(file)
    if (running) return running
    const promise = (async () => {
      this.onLog(`渲染模组动态预览：${record.name} / ${visualizerId}`)
      await renderAnimatedPreviewGif({
        runtimeDir: this.paths.runtimeDir, browserPath: this.config.render.browserPath || undefined,
        ffmpegPath: this.config.render.ffmpegPath || 'ffmpeg', width: 480, height: Math.max(180, Math.round(480 * this.config.render.height / this.config.render.width)),
        backend: this.config.render.backend, styleMode: style.mode,
        mods: Object.fromEntries(this.registry.getSnapshot().records.filter(r => r.status === 'loaded' && r.dirPath && r.clientRelative).map(r => [r.id, r.dirPath!])),
        outputPath: file, backgroundMode: 'theme',
      })
      return { path: file, gif: fs.readFileSync(file) }
    })()
    this.inflight.set(file, promise)
    try { return await promise } finally { this.inflight.delete(file) }
  }

  /** Startup warm-up is serial and non-blocking; already cached content is only read from disk. */
  async warmUp(): Promise<void> {
    for (const record of this.registry.getSnapshot().records) {
      if (record.status !== 'loaded') continue
      for (const mode of record.modes ?? []) {
        if (!mode.startsWith('mod:')) continue
        const id = mode.split(':')[2]
        if (!id || !(record.visualizerIds ?? []).includes(id)) continue
        try { await this.previewFor({ mode }) } catch (error) { this.onLog(`模组动态预览失败 ${mode}：${error instanceof Error ? error.message : String(error)}`) }
      }
    }
  }
}
