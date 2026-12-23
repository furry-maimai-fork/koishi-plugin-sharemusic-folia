/**
 * Small adapter of upstream ShareMusic models/musicCoverOptical.js.
 * It preserves the original 32×32 CD sheen / transparent-cover analysis used by the candidate list.
 */
import { execFile } from 'node:child_process'

export interface CandidateCoverOptical {
  isTransparent: boolean
  cdStyle: string
}

export interface CandidateCoverMeta extends CandidateCoverOptical {
  src: string
}

export const EMPTY_COVER_META: CandidateCoverMeta = Object.freeze({ src: '', isTransparent: false, cdStyle: '' })

/** Upstream analyzeCoverPixels(): decides clear-logo treatment and tinted CD sheen for a 32px preview. */
export function analyzeCoverPixels(pixels: Uint8Array | Buffer | null, width = 32, height = 32): CandidateCoverOptical {
  const total = width * height
  if (!pixels || pixels.length < total * 4) return { isTransparent: false, cdStyle: '' }

  let clearPx = 0
  for (let i = 3; i < total * 4; i += 4) {
    if (pixels[i] < 235) clearPx++
  }
  const corners = [
    (1 * width + 1) * 4 + 3,
    (1 * width + (width - 2)) * 4 + 3,
    ((height - 2) * width + 1) * 4 + 3,
    ((height - 2) * width + (width - 2)) * 4 + 3,
  ]
  let clearCorners = 0
  for (const idx of corners) {
    if (pixels[idx] < 220) clearCorners++
  }
  const isTransparent = clearPx / total >= 0.1 || clearCorners >= 2

  const startX = Math.floor(width * 7 / 16)
  let lumSum = 0
  let brightCnt = 0
  let cnt = 0
  let rSum = 0
  let gSum = 0
  let bSum = 0
  let wSum = 0
  for (let py = 0; py < height; py++) {
    for (let px = startX; px < width; px++) {
      const i = (py * width + px) * 4
      if (pixels[i + 3] < 64) continue
      const r = pixels[i]
      const g = pixels[i + 1]
      const b = pixels[i + 2]
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
      lumSum += lum
      if (lum > 0.78) brightCnt++
      cnt++
      const maxC = Math.max(r, g, b)
      const minC = Math.min(r, g, b)
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0
      const w = 0.15 + sat * sat * 2.5
      rSum += r * w
      gSum += g * w
      bSum += b * w
      wSum += w
    }
  }
  if (!cnt) return { isTransparent, cdStyle: '' }

  const avgLum = lumSum / cnt
  const brightRatio = brightCnt / cnt
  const cr = Math.round(rSum / (wSum || 1))
  const cg = Math.round(gSum / (wSum || 1))
  const cb = Math.round(bSum / (wSum || 1))
  const mix = (c: number, target: number, t: number): number => Math.round(c + (target - c) * t)

  if (avgLum > 0.66 || brightRatio > 0.28) {
    return { isTransparent, cdStyle: '--cd-sheen-a:0;--cd-prism-a:0.05;' }
  }
  if (avgLum > 0.42) {
    const c1 = `${mix(cr, 255, 0.35)} ${mix(cg, 255, 0.35)} ${mix(cb, 255, 0.35)}`
    const c2 = `${mix(cr, 210, 0.25)} ${mix(cg, 220, 0.25)} ${mix(cb, 235, 0.25)}`
    return {
      isTransparent,
      cdStyle: `--cd-sheen-c1:${c1};--cd-sheen-c2:${c2};--cd-sheen-a:0.08;--cd-prism-a:0.09;--cd-sheen-blend:soft-light;`,
    }
  }
  const c1 = `${mix(cr, 255, 0.55)} ${mix(cg, 255, 0.55)} ${mix(cb, 255, 0.55)}`
  const c2 = `${mix(cr, 230, 0.45)} ${mix(cg, 240, 0.45)} ${mix(cb, 255, 0.45)}`
  return {
    isTransparent,
    cdStyle: `--cd-sheen-c1:${c1};--cd-sheen-c2:${c2};--cd-sheen-a:0.16;--cd-prism-a:0.15;--cd-sheen-blend:screen;`,
  }
}

function decodeToRgba32(buffer: Buffer, signal?: AbortSignal, ffmpeg?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(ffmpeg || process.env.FFMPEG_PATH || 'ffmpeg', [
      '-v', 'error', '-protocol_whitelist', 'pipe', '-i', 'pipe:0',
      '-frames:v', '1', '-vf', 'scale=32:32:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1',
    ], {
      signal,
      killSignal: 'SIGKILL',
      encoding: 'buffer',
      maxBuffer: 64 * 1024,
      windowsHide: true,
      timeout: 2500,
    }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(buffer)
  })
}

/** FFmpeg decode failure degrades to the original "opaque, default sheen" cover metadata. */
export async function analyzeCandidateCoverBuffer(buffer: Buffer, options: { signal?: AbortSignal; ffmpeg?: string } = {}): Promise<CandidateCoverOptical> {
  try {
    const pixels = await decodeToRgba32(buffer, options.signal, options.ffmpeg)
    return analyzeCoverPixels(pixels, 32, 32)
  } catch {
    return { isTransparent: false, cdStyle: '' }
  }
}
