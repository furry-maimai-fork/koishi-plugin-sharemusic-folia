/** Deterministic content key for reusing a completed full-song artifact without rendering again. */

import { createHash } from 'node:crypto'
import type { Config } from '../config'

export const RENDER_PIPELINE_VERSION = 'folia-0.8.3-offline-v7-word-yrc-camera-covercard'

export function renderKeyFor(payload: Record<string, any>, config: Config): string {
  const song = payload.song ?? {}
  const canonical = {
    pipeline: RENDER_PIPELINE_VERSION,
    song: { source: song.source, id: song.id, title: song.title, artists: song.artists },
    lyrics: payload.lyrics ?? null,
    styleMode: payload.styleMode ?? null,
    theme: payload.themeSnapshot?.theme ?? null,
    modFingerprint: payload.modFingerprint ?? {},
    render: {
      width: config.render.width,
      height: config.render.height,
      fps: config.render.fps,
      preset: config.render.preset,
      crf: config.render.crf,
      audioBitrateKbps: config.render.audioBitrateKbps,
      background: config.render.background,
      backend: config.render.backend ?? 'software',
    },
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}
