/** Child-process entry: downloads one song and drives real Folia frames through FFmpeg without loading Koishi. */

import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Config, RuntimePaths } from '../config'
import { createMusicClient } from '../music'
import { readStoredNeteaseCookie } from '../music/netease-auth'
import { getThemeForMode, type ThemeSnapshot } from '../theme'
import { calculateBitrateBudget } from '../delivery/bitrate'
import { QQ_FILE_HARD_LIMIT_BYTES } from '../delivery/plan'
import { FoliaBrowserRenderer, FoliaRenderError } from './folia-browser'
import { probeDurationSeconds, probeBinaryPath } from './media'
import { encodeRenderedVideo } from './video'
import { analyzeAudioReactive } from './audio-reactive'
import { effectiveBackgroundMode, isNebbiaStyle, NEBBIA_BACKDROP_CSS } from './style-background'
import { chooseTrialWindow, hasRenderableLyricText } from '../core/selection'
import { songSeed } from './song-seed'

interface WorkerJob {
  id: string
  payload: Record<string, any>
}

interface WorkerRunMessage {
  type: 'run'
  id: number
  job: WorkerJob
  config: Config
  paths: RuntimePaths
}

interface WorkerCancelMessage { type: 'cancel'; id: number }
interface WorkerShutdownMessage { type: 'shutdown' }
type ParentMessage = WorkerRunMessage | WorkerCancelMessage | WorkerShutdownMessage

let active: { id: number; controller: AbortController } | null = null
let shuttingDown = false

function send(message: Record<string, unknown>): void {
  process.send?.(message)
}

function cleanErrorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/(https?:\/\/[^\s?]+)\?[^\s]*/g, '$1?…').slice(0, 600)
}

function retryableError(error: unknown): boolean {
  const message = cleanErrorMessage(error)
  return /ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|target closed|Target page, context or browser has been closed|timeout|timed out/i.test(message)
}

async function downloadAudio(url: string, destination: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(url, { signal, redirect: 'follow', headers: { accept: 'audio/*,*/*;q=0.8' } })
  if (!response.ok || !response.body) throw new Error(`AUDIO_DOWNLOAD_FAILED: HTTP ${response.status}`)
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  await pipeline(Readable.fromWeb(response.body as any), fs.createWriteStream(destination), { signal })
}

function imageMime(bytes: Buffer, declared?: string | null): string | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  const mime = String(declared || '').split(';')[0].trim().toLowerCase()
  return ['image/png', 'image/jpeg', 'image/webp'].includes(mime) ? mime : null
}

/** Real cover artwork for visualizers that draw it (Monet background, Pendolo watch face, Cappella avatar). */
async function downloadCoverDataUrl(music: ReturnType<typeof createMusicClient>, song: any, signal: AbortSignal, timeoutMs: number): Promise<string | null> {
  let url = typeof song.coverUrl === 'string' && /^https?:\/\//i.test(song.coverUrl) ? song.coverUrl : ''
  if (!url) {
    const resolved = await music.resolveCover(song, { signal, timeoutMs })
    if (resolved?.url && /^https?:\/\//i.test(resolved.url)) url = resolved.url
  }
  if (!url) return null
  const response = await fetch(url, { signal, redirect: 'follow', headers: { accept: 'image/png,image/jpeg,image/webp,*/*;q=0.5' } })
  if (!response.ok) return null
  const declared = Number(response.headers.get('content-length') || 0)
  if (declared > 8 * 1024 * 1024) return null
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) return null
  const mime = imageMime(bytes, response.headers.get('content-type'))
  return mime ? `data:${mime};base64,${bytes.toString('base64')}` : null
}

function resolveChosenTheme(snapshot: ThemeSnapshot | undefined, prefer: Config['theme']['preferMode'], timezone: string) {
  if (!snapshot) throw new Error('JOB_MISSING_THEME_SNAPSHOT')
  if (prefer === 'light' || prefer === 'dark') return getThemeForMode(snapshot, prefer)
  // 'auto': dark for local evening/night, light for daytime, using the configured business timezone.
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()))
  return getThemeForMode(snapshot, hour >= 7 && hour < 19 ? 'light' : 'dark')
}

/** Clip exports (trial/custom range) are rendered on a zero-based local timeline. Without this,
 * Diorama allocates its corridor from intro line 0 and visibly flies across the whole song to the
 * selected middle line. Shift line/word/background-vocal timestamps by the clip offset instead. */
function lyricTimelineForClip(lines: any[], offsetSec: number): any[] {
  if (!(offsetSec > 0)) return lines
  const shift = (value: any, fallback = 0) => {
    const n = Number(value)
    return (Number.isFinite(n) ? n : fallback) - offsetSec
  }
  return lines
    .map(line => ({
      ...line,
      startTime: shift(line.startTime), endTime: shift(line.endTime),
      words: Array.isArray(line.words) ? line.words.map((word: any) => ({ ...word, startTime: shift(word.startTime), endTime: shift(word.endTime) })) : line.words,
      backgroundVocals: Array.isArray(line.backgroundVocals)
        ? line.backgroundVocals.map((vocal: any) => ({ ...vocal, startTime: shift(vocal.startTime), endTime: shift(vocal.endTime), words: Array.isArray(vocal.words) ? vocal.words.map((word: any) => ({ ...word, startTime: shift(word.startTime), endTime: shift(word.endTime) })) : vocal.words }))
        : line.backgroundVocals,
    }))
    .filter(line => (Number(line.endTime) > 0 && hasRenderableLyricText(line))
      || (line.backgroundVocals ?? []).some((vocal: any) => Number(vocal.endTime) > 0 && hasRenderableLyricText(vocal)))
}

async function runJob(message: WorkerRunMessage): Promise<void> {
  const { id, job, config, paths } = message
  const controller = new AbortController()
  active = { id, controller }
  const payload = job.payload
  const song = payload.song
  const lyrics = payload.lyrics
  const audioPath = path.join(paths.tempDir, `audio-${job.id}.bin`)
  const outputPath = path.join(paths.artifactsDir, `${job.id}.mp4`)
  let renderer: FoliaBrowserRenderer | undefined
  const progress = (percent: number, stage: string, extra?: Record<string, unknown>) => {
    send({ type: 'progress', id, percent: Math.max(0, Math.min(100, percent)), stage, ...extra })
  }
  try {
    if (!song || !lyrics?.lines?.length) throw new Error('JOB_MISSING_SONG_OR_LYRICS')
    const music = createMusicClient({
      fetch,
      timeoutMs: config.music.timeoutMs,
      maxRetries: config.music.maxRetries,
      retryDelayMs: config.music.retryDelayMs,
      getNeteaseCookie: () => readStoredNeteaseCookie(path.join(paths.dataDir, 'auth', 'netease.json')),
      neteaseBaseUrl: config.music.ncmBaseUrl,
    })
    progress(1, 'resolving_audio')
    const audio = await music.resolveAudio(song, { signal: controller.signal, timeoutMs: config.music.timeoutMs })
    if (!audio?.url) throw new Error('AUDIO_UNAVAILABLE')
    await downloadAudio(audio.url, audioPath, controller.signal)
    progress(3, 'probing_audio')
    let durationSec: number
    let durationVerified = false
    try {
      durationSec = await probeDurationSeconds(audioPath, probeBinaryPath(config.render.ffmpegPath || 'ffmpeg'), controller.signal)
      durationVerified = true
    } catch (error) {
      const fallback = Number(song.durationMs) / 1000
      if (Number.isFinite(fallback) && fallback > 0) durationSec = fallback
      else throw error
    }
    if (!Number.isFinite(durationSec) || durationSec <= 0) throw new Error('INVALID_AUDIO_DURATION')
    const expectedMs = Number(song.durationMs)
    if (durationVerified && Number.isFinite(expectedMs) && expectedMs > 0
      && durationSec * 1000 + Math.max(3000, expectedMs * 0.05) < expectedMs) {
      throw new Error(`TRIAL_OR_TRUNCATED_AUDIO: 下载音频仅 ${durationSec.toFixed(1)} 秒，歌曲完整时长约 ${(expectedMs / 1000).toFixed(1)} 秒；已拒绝渲染试听片段，任务会退次`)
    }
    // Free test render: only the first five seconds of the real song/style, no quota reservation involved.
    const trialSeconds = Math.max(0, Number(payload.trialSeconds) || 0)
    const isTrial = trialSeconds > 0
    const rawRange = payload.renderRange as { startSec?: unknown; endSec?: unknown } | null | undefined
    const rangeStart = Number(rawRange?.startSec), rangeEnd = Number(rawRange?.endSec)
    const isRange = !isTrial && Number.isFinite(rangeStart) && Number.isFinite(rangeEnd) && rangeStart >= 0 && rangeEnd > rangeStart
    const renderDurationSec = isTrial ? Math.min(durationSec, trialSeconds) : isRange ? Math.min(durationSec - rangeStart, rangeEnd - rangeStart) : durationSec
    const isClip = isTrial || isRange
    const savedTrialStart = Number(payload.trialStartSec)
    const trialWindow = isTrial
      ? (Number.isFinite(savedTrialStart) && savedTrialStart >= 0 && savedTrialStart + renderDurationSec <= durationSec + 0.05
          ? { startSec: savedTrialStart } : chooseTrialWindow(lyrics.lines as any, durationSec, renderDurationSec))
      : { startSec: 0 }
    const renderStartSec = isRange ? rangeStart : trialWindow.startSec
    const localLines = lyricTimelineForClip(lyrics.lines, isClip ? renderStartSec : 0)
    const renderBackground = effectiveBackgroundMode(config.render.background, payload.styleMode)
    let coverUrl: string | null = null
    try { coverUrl = await downloadCoverDataUrl(music, song, controller.signal, config.music.timeoutMs) }
    catch { coverUrl = null }

    const theme = resolveChosenTheme(payload.themeSnapshot, config.theme.preferMode, config.limits.timezone)
    const modSources = payload.modSources && typeof payload.modSources === 'object' ? payload.modSources as Record<string, string> : {}
    renderer = new FoliaBrowserRenderer({
      runtimeDir: paths.runtimeDir,
      mods: modSources,
      browserPath: config.render.browserPath || undefined,
      width: config.render.width,
      height: config.render.height,
      defaultBackgroundMode: renderBackground,
      backend: config.render.backend,
      opaqueBackdrop: renderBackground === 'none' && !isNebbiaStyle(payload.styleMode),
      defaultPreviewWarmupMs: 250,
    })
    progress(4, 'configuring_visualizer')
    await renderer.configure({
      lines: localLines,
      visualizerMode: payload.styleMode,
      theme,
      songMeta: { title: song.title, artist: Array.isArray(song.artists) ? song.artists.map((a: any) => a.name ?? a).join(' / ') : String(song.artist ?? ''), duration: durationSec },
      seed: songSeed(song, payload),
      coverUrl,
      startSec: 0,
      backgroundMode: renderBackground,
      transparent: renderBackground === 'none',
    })
    if (isNebbiaStyle(payload.styleMode)) await renderer.setBackdropCss(NEBBIA_BACKDROP_CSS)
    // Give async Pixi text/scene compilation a real-time warm-up before frame 0.
    await renderer.settleAt(0, 4500)
    // The desktop player gets Diorama's cinematic push-in from a previous corridor. An offline
    // render begins fresh, so arm the equivalent opening flight only after warm-up and before frame 0.
    if (payload.styleMode === 'diorama') await renderer.armOpeningFlight()

    const audioBitrateBps = config.render.audioBitrateKbps * 1000
    const totalVideoFrames = Math.max(1, Math.ceil(renderDurationSec * config.render.fps))
    progress(4, 'analyzing_audio')
    const reactive = await analyzeAudioReactive(audioPath, {
      fps: config.render.fps, frameCount: totalVideoFrames, ffmpegPath: config.render.ffmpegPath || 'ffmpeg', signal: controller.signal,
      ...(isClip ? { maxSeconds: renderDurationSec, startSec: renderStartSec } : {}),
    })
    progress(4, 'configuring_visualizer')
    let budget = calculateBitrateBudget({ durationSeconds: renderDurationSec, maxBytes: QQ_FILE_HARD_LIMIT_BYTES, audioBitrateBps, minVideoBitrateBps: 64_000 })
    if (!budget.feasible) {
      budget = calculateBitrateBudget({ durationSeconds: renderDurationSec, maxBytes: QQ_FILE_HARD_LIMIT_BYTES, audioBitrateBps: Math.min(audioBitrateBps, 64_000), minVideoBitrateBps: 32_000 })
    }
    if (!budget.feasible) throw new Error('FILE_SIZE_BUDGET_INFEASIBLE')
    const maxVideoBitrateKbps = Math.max(1, Math.floor(budget.videoBitrateBps / 1000))
    let lastReported = 0
    const encoded = await encodeRenderedVideo({
      source: renderer,
      audioPath,
      durationSec: renderDurationSec,
      outputPath,
      width: config.render.width,
      height: config.render.height,
      fps: config.render.fps,
      ffmpegPath: config.render.ffmpegPath || 'ffmpeg',
      preset: config.render.preset,
      crf: config.render.crf,
      audioBitrateKbps: config.render.audioBitrateKbps,
      maxVideoBitrateKbps,
      audioFrame: frame => reactive.frame(frame),
      trimToDuration: isClip,
      startSec: 0,
      audioStartSec: renderStartSec,
      signal: controller.signal,
      onProgress: (info) => {
        if (info.percent === lastReported && info.stage === 'rendering') return
        lastReported = info.percent
        progress(info.percent, info.stage, { renderedFrames: info.frame, totalFrames: info.totalFrames })
      },
    })
    if (encoded.sizeBytes > QQ_FILE_HARD_LIMIT_BYTES) throw new Error('ENCODED_FILE_EXCEEDS_QQ_HARD_LIMIT')
    send({
      type: 'result', id,
      result: {
        resultPath: encoded.resultPath,
        thumbnailPath: typeof payload.previewPath === 'string' ? payload.previewPath : null,
        payloadPatch: { durationSec: renderDurationSec, renderStartSec, coverPassed: Boolean(coverUrl), sizeBytes: encoded.sizeBytes, frameCount: encoded.frameCount, totalFrames: encoded.frameCount, renderedFrames: encoded.frameCount, encodeElapsedMs: encoded.encodeElapsedMs, audioSource: audio.source },
      },
    })
  } catch (error) {
    send({ type: 'error', id, error: { message: cleanErrorMessage(error), retryable: retryableError(error), code: error instanceof FoliaRenderError ? error.code : undefined } })
  } finally {
    try { await renderer?.close() } catch { /* best effort */ }
    try { fs.rmSync(audioPath, { force: true }) } catch { /* best effort */ }
    if (active?.id === id) active = null
  }
}

process.on('message', (message: ParentMessage) => {
  if (!message || typeof message !== 'object') return
  if (message.type === 'run') {
    if (shuttingDown || active) {
      send({ type: 'error', id: message.id, error: { message: 'WORKER_BUSY', retryable: true } })
      return
    }
    void runJob(message)
  } else if (message.type === 'cancel') {
    if (active?.id === message.id) active.controller.abort()
  } else if (message.type === 'shutdown') {
    shuttingDown = true
    active?.controller.abort()
    if (!active) process.exit(0)
  }
})

process.on('disconnect', () => { active?.controller.abort(); process.exit(0) })
process.on('uncaughtException', (error) => {
  if (active) send({ type: 'error', id: active.id, error: { message: cleanErrorMessage(error), retryable: true } })
  process.exit(1)
})
process.on('unhandledRejection', (error) => {
  if (active) send({ type: 'error', id: active.id, error: { message: cleanErrorMessage(error), retryable: true } })
})

send({ type: 'ready', pid: process.pid })
