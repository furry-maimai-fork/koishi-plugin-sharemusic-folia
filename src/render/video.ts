/** CPU FFmpeg video pipeline: real rendered PNG frames -> libx264/AAC full-song MP4 with bounded pipe writes. */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Writable } from 'node:stream'
import { probeBinaryPath, probeDurationSeconds } from './media'
import type { FoliaAudioFrame } from './folia-browser'

export interface FrameCaptureSource {
  /** Render and return a PNG frame at the requested song time. */
  captureFramePng(tSec: number, audio?: FoliaAudioFrame | null): Promise<Buffer>
  close?(): Promise<void>
}

export interface VideoEncodeOptions {
  source: FrameCaptureSource
  audioPath: string
  durationSec?: number
  outputPath: string
  width: number
  height: number
  fps: number
  ffmpegPath: string
  preset?: string
  crf?: number
  audioBitrateKbps?: number
  /** Optional bitrate ceiling, set by the QQ 200 MB delivery budget. */
  maxVideoBitrateKbps?: number
  /** Real audio-reactive values for each video frame (computed from the same audio used for the MP4 mux). */
  audioFrame?: (frame: number, tSec: number) => FoliaAudioFrame | null
  /** Trial clips: stop both video and audio at durationSec even though the input soundtrack is the full song. */
  trimToDuration?: boolean
  /** Song-time offset for frame 0 and the matching audio segment (used by lyric-change trials). */
  startSec?: number
  /** Absolute song-time offset where the muxed audio input starts (independent of renderer-local startSec). */
  audioStartSec?: number
  onProgress?: (info: { frame: number; totalFrames: number; percent: number; stage: 'rendering' | 'encoding' | 'muxing' }) => void
  signal?: AbortSignal
  now?: () => number
}

export interface VideoEncodeResult {
  resultPath: string
  sizeBytes: number
  frameCount: number
  durationSec: number
  encodeElapsedMs: number
  maxVideoBitrateKbps?: number
}

function writeFrame(stdin: Writable, buffer: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    if (stdin.destroyed) return reject(new Error('FFMPEG_STDIN_CLOSED'))
    const onError = (error: Error) => {
      stdin.off('drain', onDrain)
      reject(error)
    }
    const onDrain = () => {
      stdin.off('error', onError)
      resolve()
    }
    stdin.once('error', onError)
    if (stdin.write(buffer)) {
      stdin.off('error', onError)
      resolve()
    } else {
      stdin.once('drain', onDrain)
    }
  })
}

export function buildFfmpegArgs(options: Omit<VideoEncodeOptions, 'source' | 'onProgress' | 'signal' | 'now'>, totalFrames: number, tmpOutput: string): string[] {
  const fps = options.fps
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'image2pipe', '-framerate', String(fps), '-vcodec', 'png', '-i', 'pipe:0',
  ]
  if (options.audioStartSec && options.audioStartSec > 0) args.push('-ss', String(options.audioStartSec))
  args.push('-i', options.audioPath,
    '-map', '0:v:0', '-map', '1:a:0',
    '-frames:v', String(totalFrames),
    '-c:v', 'libx264', '-preset', options.preset ?? 'veryfast', '-crf', String(options.crf ?? 24),
    '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-g', String(Math.max(1, fps * 2)),
  )
  if (options.maxVideoBitrateKbps && options.maxVideoBitrateKbps > 0) {
    args.push('-maxrate', `${Math.floor(options.maxVideoBitrateKbps)}k`, '-bufsize', `${Math.floor(options.maxVideoBitrateKbps * 2)}k`)
  }
  if (options.trimToDuration) args.push('-t', String(options.durationSec))
  args.push(
    '-c:a', 'aac', '-b:a', `${options.audioBitrateKbps ?? 128}k`, '-ar', '44100', '-ac', '2',
    '-movflags', '+faststart', '-max_muxing_queue_size', '2048',
    '-metadata', 'comment=ShareMusic x Folia; frames rendered offline on CPU',
    tmpOutput,
  )
  return args
}

/** Render every frame of the full song into FFmpeg stdin (PNG pipe), wait for flush and atomically rename. */
export async function encodeRenderedVideo(options: VideoEncodeOptions): Promise<VideoEncodeResult> {
  const started = (options.now ?? Date.now)()
  if (!Number.isInteger(options.fps) || options.fps < 1) throw new RangeError('invalid fps')
  if (!fs.existsSync(options.audioPath)) throw new Error('AUDIO_NOT_FOUND')
  const ffprobePath = probeBinaryPath(options.ffmpegPath)
  const durationSec = options.durationSec ?? await probeDurationSeconds(options.audioPath, ffprobePath, options.signal)
  if (!Number.isFinite(durationSec) || durationSec <= 0) throw new Error('INVALID_AUDIO_DURATION')
  const totalFrames = Math.max(1, Math.ceil(durationSec * options.fps))
  fs.mkdirSync(path.dirname(options.outputPath), { recursive: true })
  const tmpOutput = `${options.outputPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp.mp4`
  const args = buildFfmpegArgs({ ...options, durationSec }, totalFrames, tmpOutput)
  let child: ChildProcessWithoutNullStreams
  try {
    child = spawn(options.ffmpegPath, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  } catch (error) {
    throw new Error(`FFMPEG_SPAWN_FAILED: ${error instanceof Error ? error.message : String(error)}`)
  }
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-12000) })
  child.stdout.resume()
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null; spawnError?: Error }>((resolve) => {
    child.once('error', error => resolve({ code: -1, signal: null, spawnError: error }))
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  let aborted = false
  const onAbort = () => {
    aborted = true
    child.stdin.destroy()
    child.kill('SIGKILL')
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  let framesWritten = 0
  let lastPercent = -1
  try {
    for (let frame = 0; frame < totalFrames; frame += 1) {
      if (options.signal?.aborted) throw new Error('RENDER_ABORTED')
      const tSec = (options.startSec ?? 0) + frame / options.fps
      const png = await options.source.captureFramePng(tSec, options.audioFrame?.(frame, tSec) ?? null)
      if (!png || png.length < 8) throw new Error(`FRAME_CAPTURE_EMPTY: frame ${frame}`)
      await writeFrame(child.stdin, png)
      framesWritten = frame + 1
      const percent = Math.floor((framesWritten / totalFrames) * 94)
      if (percent !== lastPercent) {
        lastPercent = percent
        options.onProgress?.({ frame: framesWritten, totalFrames, percent, stage: 'rendering' })
      }
    }
    child.stdin.end()
    options.onProgress?.({ frame: framesWritten, totalFrames, percent: 96, stage: 'encoding' })
    const exit = await exited
    if (aborted || options.signal?.aborted) throw new Error('RENDER_ABORTED')
    if (exit.spawnError) throw new Error(`FFMPEG_SPAWN_FAILED: ${exit.spawnError.message}`)
    if (exit.code !== 0) throw new Error(`FFMPEG_FAILED: ${stderr.trim() || `exit code ${exit.code}`}`)
    const stat = fs.statSync(tmpOutput)
    if (!stat.isFile() || stat.size < 1024) throw new Error('FFMPEG_OUTPUT_EMPTY')
    try { fs.renameSync(tmpOutput, options.outputPath) } catch {
      fs.copyFileSync(tmpOutput, options.outputPath)
      fs.rmSync(tmpOutput, { force: true })
    }
    options.onProgress?.({ frame: framesWritten, totalFrames, percent: 100, stage: 'muxing' })
    return {
      resultPath: options.outputPath,
      sizeBytes: stat.size,
      frameCount: framesWritten,
      durationSec,
      encodeElapsedMs: (options.now ?? Date.now)() - started,
      maxVideoBitrateKbps: options.maxVideoBitrateKbps,
    }
  } catch (error) {
    try { child.stdin.destroy() } catch { /* already closed */ }
    if (child.exitCode === null) child.kill('SIGKILL')
    await exited.catch(() => undefined)
    try { fs.rmSync(tmpOutput, { force: true }) } catch { /* ignore */ }
    throw error
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
  }
}
