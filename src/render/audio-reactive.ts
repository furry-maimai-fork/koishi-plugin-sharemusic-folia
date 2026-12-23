/** Deterministic offline approximation of the live WebAudio AnalyserNode driving Folia's visualizers. */

import { spawn } from 'node:child_process'
import type { FoliaAudioFrame } from './folia-browser'

export const REACTIVE_SAMPLE_RATE = 44_100
export const REACTIVE_FFT_SIZE = 2048
export const REACTIVE_BINS = REACTIVE_FFT_SIZE / 2
export const REACTIVE_SMOOTHING = 0.6

export interface AudioReactiveTimeline {
  frameCount: number
  fps: number
  sampleRate: number
  fftSize: number
  /** Real per-frame band energies (0..255) after the same boosts as the live playback bridge. */
  bands: Float32Array
  /** Base64 FFT bins for a zero-based video frame; encoder calls this in ascending order. */
  frame(index: number): FoliaAudioFrame
}

function boosted(value: number, boost: number): number {
  return Math.pow(Math.max(0, Math.min(1, value / 255)), boost) * 255
}

function makeFft(size: number): { re: Float32Array; im: Float32Array; reverse: Uint16Array; cos: Float32Array; sin: Float32Array } {
  const reverse = new Uint16Array(size)
  let bits = 0
  while ((1 << bits) < size) bits += 1
  for (let i = 0; i < size; i += 1) {
    let value = i
    let r = 0
    for (let j = 0; j < bits; j += 1) { r = (r << 1) | (value & 1); value >>= 1 }
    reverse[i] = r
  }
  const cos = new Float32Array(size / 2)
  const sin = new Float32Array(size / 2)
  for (let i = 0; i < size / 2; i += 1) {
    cos[i] = Math.cos((2 * Math.PI * i) / size)
    sin[i] = Math.sin((2 * Math.PI * i) / size)
  }
  return { re: new Float32Array(size), im: new Float32Array(size), reverse, cos, sin }
}

/**
 * Analyse mono float PCM at video-frame timestamps. The window is the last 2048 samples ending at t,
 * with a Blackman window and exponential smoothing equivalent to AnalyserNode's defaults.
 */
export function analyzePcmReactive(
  pcm: Float32Array,
  options: { fps: number; frameCount: number; sampleRate?: number; fftSize?: number; smoothing?: number },
): AudioReactiveTimeline {
  const fps = Number(options.fps)
  const frameCount = Math.max(0, Math.trunc(Number(options.frameCount)))
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError('fps must be positive')
  const sampleRate = options.sampleRate ?? REACTIVE_SAMPLE_RATE
  const fftSize = options.fftSize ?? REACTIVE_FFT_SIZE
  if ((fftSize & (fftSize - 1)) !== 0) throw new RangeError('fftSize must be a power of two')
  const bins = fftSize / 2
  const smoothing = Math.max(0, Math.min(0.99, options.smoothing ?? REACTIVE_SMOOTHING))
  const fft = makeFft(fftSize)
  const window = new Float32Array(fftSize)
  for (let i = 0; i < fftSize; i += 1) {
    window[i] = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / fftSize) + 0.08 * Math.cos((4 * Math.PI * i) / fftSize)
  }
  const previousMagnitude = new Float64Array(bins)
  const currentMagnitude = new Float64Array(bins)
  const spectra = new Uint8Array(frameCount * bins)
  const bands = new Float32Array(frameCount * 6)
  const energy = (bytes: Uint8Array, offset: number, minHz: number, maxHz: number): number => {
    const start = Math.max(0, Math.min(bins - 1, Math.floor(minHz / 21.5)))
    const end = Math.max(start, Math.min(bins - 1, Math.floor(maxHz / 21.5)))
    let sum = 0
    for (let i = start; i <= end; i += 1) sum += bytes[offset + i]
    return sum / (end - start + 1)
  }
  for (let frame = 0; frame < frameCount; frame += 1) {
    const endSample = Math.round((frame / fps) * sampleRate)
    const re = fft.re
    const im = fft.im
    for (let i = 0; i < fftSize; i += 1) {
      const sampleIndex = endSample - fftSize + i
      const value = sampleIndex >= 0 && sampleIndex < pcm.length ? pcm[sampleIndex] * window[i] : 0
      const j = fft.reverse[i]
      re[j] = value
      im[j] = 0
    }
    for (let half = 1; half < fftSize; half <<= 1) {
      const step = fftSize / (half * 2)
      for (let start = 0; start < fftSize; start += half * 2) {
        for (let k = 0; k < half; k += 1) {
          const a = start + k
          const b = a + half
          const wr = fft.cos[k * step]
          const wi = -fft.sin[k * step]
          const xr = re[b] * wr - im[b] * wi
          const xi = re[b] * wi + im[b] * wr
          re[b] = re[a] - xr
          im[b] = im[a] - xi
          re[a] += xr
          im[a] += xi
        }
      }
    }
    const offset = frame * bins
    for (let k = 0; k < bins; k += 1) {
      const magnitude = Math.hypot(re[k], im[k]) / fftSize
      const smoothed = smoothing * previousMagnitude[k] + (1 - smoothing) * magnitude
      currentMagnitude[k] = smoothed
      // AnalyserNode defaults: minDecibels=-100, maxDecibels=-30, mapped to bytes 0..255.
      const db = 20 * Math.log10(Math.max(smoothed, 1e-12))
      spectra[offset + k] = Math.max(0, Math.min(255, Math.round(((db + 100) / 70) * 255)))
    }
    previousMagnitude.set(currentMagnitude)
    const bass = energy(spectra, offset, 20, 150)
    const lowMid = energy(spectra, offset, 150, 400)
    const mid = energy(spectra, offset, 400, 1200)
    const vocal = energy(spectra, offset, 1000, 3500)
    const treble = energy(spectra, offset, 3500, 12000)
    const out = frame * 6
    bands[out] = boosted((bass + lowMid) / 2, 3)
    bands[out + 1] = boosted(bass, 1.8)
    bands[out + 2] = boosted(lowMid, 2)
    bands[out + 3] = boosted(mid, 2)
    bands[out + 4] = boosted(vocal, 1.5)
    bands[out + 5] = boosted(treble, 2)
  }
  return {
    frameCount, fps, sampleRate, fftSize, bands,
    frame(index: number): FoliaAudioFrame {
      const safe = Math.max(0, Math.min(frameCount - 1, Math.trunc(index)))
      const offset = safe * bins
      const band = safe * 6
      return {
        power: bands[band], bass: bands[band + 1], lowMid: bands[band + 2], mid: bands[band + 3], vocal: bands[band + 4], treble: bands[band + 5],
        spectrum: Buffer.from(spectra.buffer, spectra.byteOffset + offset, bins).toString('base64'),
      }
    },
  }
}

/** Decode the actual downloaded audio with FFmpeg into mono PCM, then compute all video-frame features. */
export async function analyzeAudioReactive(
  audioPath: string,
  options: { fps: number; frameCount: number; ffmpegPath: string; signal?: AbortSignal; sampleRate?: number; fftSize?: number; maxSeconds?: number; startSec?: number },
): Promise<AudioReactiveTimeline> {
  const sampleRate = options.sampleRate ?? REACTIVE_SAMPLE_RATE
  const pcm = await new Promise<Float32Array>((resolve, reject) => {
    const args = ['-v', 'error', '-nostdin']
    if (Number.isFinite(options.startSec) && Number(options.startSec) > 0) args.push('-ss', String(options.startSec))
    args.push('-i', audioPath, '-vn')
    if (Number.isFinite(options.maxSeconds) && Number(options.maxSeconds) > 0) args.push('-t', String(options.maxSeconds))
    args.push('-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1')
    const child = spawn(options.ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const chunks: Buffer[] = []
    let stderr = ''
    const onAbort = () => child.kill('SIGKILL')
    options.signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000) })
    child.once('error', reject)
    child.once('exit', code => {
      options.signal?.removeEventListener('abort', onAbort)
      if (options.signal?.aborted) return reject(new Error('RENDER_ABORTED'))
      if (code !== 0) return reject(new Error(`AUDIO_ANALYSIS_FFMPEG_FAILED: ${stderr.trim() || `exit ${code}`}`))
      const buffer = Buffer.concat(chunks)
      const pcm = new Float32Array(Math.floor(buffer.length / 4))
      for (let i = 0; i < pcm.length; i += 1) pcm[i] = buffer.readFloatLE(i * 4)
      resolve(pcm)
    })
  })
  return analyzePcmReactive(pcm, { fps: options.fps, frameCount: options.frameCount, sampleRate, fftSize: options.fftSize })
}
