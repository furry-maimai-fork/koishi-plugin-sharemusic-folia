/** One real Folia frame from a randomly chosen lyric timestamp, used as the free preview. */

import type { PreviewRenderer, PreviewRendererInput } from '../service'
import { FoliaBrowserRenderer } from './folia-browser'
import { effectiveBackgroundMode, isNebbiaStyle, NEBBIA_BACKDROP_CSS } from './style-background'

export interface SingleFramePreviewOptions {
  runtimeDir: string
  browserPath?: string
  width: number
  height: number
  backend?: 'software' | 'webgpu'
  /** theme = draw Folia's full theme backdrop; transparent = render only the lyric visualizer layers. */
  background?: 'theme' | 'transparent'
  /** Real-time settle for async Pixi scenes before taking the single preview frame. */
  settleMs?: number
  getMods: () => Record<string, string>
  onWarning?: (message: string, detail?: unknown) => void
}

export class FoliaSingleFramePreviewRenderer implements PreviewRenderer {
  constructor(private readonly options: SingleFramePreviewOptions) {}

  async renderPreviewPng(input: PreviewRendererInput): Promise<Buffer> {
    const backgroundMode = effectiveBackgroundMode(this.options.background ?? 'transparent', input.styleMode)
    const renderer = new FoliaBrowserRenderer({
      runtimeDir: this.options.runtimeDir,
      browserPath: this.options.browserPath || undefined,
      width: this.options.width,
      height: this.options.height,
      defaultBackgroundMode: backgroundMode,
      backend: this.options.backend,
      opaqueBackdrop: backgroundMode === 'none' && !isNebbiaStyle(input.styleMode),
      mods: this.options.getMods(),
      onWarning: this.options.onWarning,
    })
    try {
      await renderer.configure({
        lines: input.lyrics.lines as any,
        visualizerMode: input.styleMode,
        theme: input.theme,
        songMeta: {
          title: input.song.title,
          artist: input.song.artists.map(artist => artist.name).join(' / '),
          duration: input.song.durationMs / 1000,
        },
        startSec: input.timeSec,
        backgroundMode,
        transparent: backgroundMode === 'none',
      })
      if (isNebbiaStyle(input.styleMode)) await renderer.setBackdropCss(NEBBIA_BACKDROP_CSS)
      await renderer.settleAt(input.timeSec, this.options.settleMs ?? 4500)
      return await renderer.captureFramePng(input.timeSec)
    } finally {
      await renderer.close().catch(() => undefined)
    }
  }
}
