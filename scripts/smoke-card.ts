/**
 * Renders the real ShareMusic record card through Microsoft Edge and writes the docs sample.
 * Run: node --import tsx scripts/smoke-card.ts
 */
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import {
  renderSongCardWithInfo,
  type RenderSongCardOptions,
  type SongCardInput,
} from '../src/card'

const COVER_SIZE = 512

const crcTable = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0)
  return Buffer.concat([length, name, data, crc])
}

const clampByte = (value: number): number => Math.max(0, Math.min(255, Math.round(value)))
const mix = (a: number, b: number, t: number): number => a + (b - a) * t
const smooth = (edge0: number, edge1: number, value: number): number => {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/**
 * Self-contained synthetic album art for the smoke sample. No external artwork, user data,
 * or network request is involved; the pixels are deliberately warm/cool for hue extraction.
 */
export function makeSampleCoverPng(): Buffer {
  const size = COVER_SIZE
  const stride = size * 3 + 1
  const raw = Buffer.alloc(stride * size)
  for (let y = 0; y < size; y++) {
    const row = y * stride
    raw[row] = 0 // PNG filter: None
    const v = y / (size - 1)
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1)
      // Dusk sky: indigo -> plum -> coral horizon.
      let r = mix(30, 228, smooth(0.02, 0.72, v)) + 24 * smooth(0.4, 1, u)
      let g = mix(39, 88, smooth(0.05, 0.72, v)) + 38 * smooth(0.62, 0.88, v)
      let b = mix(92, 128, smooth(0, 0.55, v)) - 38 * smooth(0.45, 0.8, v)

      // A low sun and its soft halo.
      const dx = u - 0.69
      const dy = v - 0.43
      const dist = Math.hypot(dx, dy * 1.12)
      const sun = 1 - smooth(0.105, 0.132, dist)
      const halo = Math.exp(-(dist * dist) / 0.045)
      r += halo * 80 + sun * (252 - r)
      g += halo * 44 + sun * (214 - g)
      b += halo * 10 + sun * (156 - b)

      // Layered coastal hills, using cool indigo silhouettes for material contrast.
      const farHill = 0.72 + 0.055 * Math.sin(u * 9.6 + 0.8) + 0.035 * Math.sin(u * 23.0)
      const nearHill = 0.83 + 0.045 * Math.sin(u * 6.8 + 2.2) + 0.02 * Math.sin(u * 17.0)
      const far = smooth(farHill - 0.01, farHill + 0.01, v)
      const near = smooth(nearHill - 0.01, nearHill + 0.01, v)
      r = mix(r, 51 + 24 * (1 - v), far * 0.88)
      g = mix(g, 43 + 14 * (1 - v), far * 0.88)
      b = mix(b, 96 + 28 * (1 - v), far * 0.88)
      r = mix(r, 18, near)
      g = mix(g, 24, near)
      b = mix(b, 55, near)

      // Thin reflected moonlight strokes over the water.
      if (v > 0.87 && Math.sin((u * 55 + Math.sin(v * 230) * 0.8)) > 0.88) {
        const shine = smooth(0.87, 0.92, v) * (1 - smooth(0.95, 1, v)) * (1 - Math.abs(u - 0.66) * 3)
        r += Math.max(0, shine) * 90
        g += Math.max(0, shine) * 68
        b += Math.max(0, shine) * 36
      }

      // Fine deterministic vignette to mimic a printed sleeve.
      const vx = u - 0.5
      const vy = v - 0.5
      const vignette = 1 - 0.28 * Math.min(1, (vx * vx + vy * vy) * 1.8)
      const p = row + 1 + x * 3
      raw[p] = clampByte(r * vignette)
      raw[p + 1] = clampByte(g * vignette)
      raw[p + 2] = clampByte(b * vignette)
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

export const SAMPLE_CARD_INPUT: SongCardInput = {
  title: '晚风与潮汐',
  artist: '沈遥 / 北岸合奏团',
  album: '沿海公路的第七个黄昏',
  duration: 253,
  source: 'netease',
  lyrics: [
    '作词：沈遥',
    '作曲：祁川',
    '晚风把城市的灯影放轻',
    '潮汐沿着旧栈桥慢慢回信',
    '我们在落日尽头交换姓名',
    '把没说完的话交给海面倒影',
    '今夜星光很慢 海也很近',
    '就让这一首歌替晚风作证',
  ],
}

function assertPng(result: Awaited<ReturnType<typeof renderSongCardWithInfo>>, label: string): void {
  const { buffer, width, height, info } = result
  if (buffer.length < 1024) throw new Error(`${label}: suspiciously small PNG (${buffer.length} bytes)`)
  if (buffer.subarray(1, 4).toString('ascii') !== 'PNG') throw new Error(`${label}: bad PNG signature`)
  if (buffer.subarray(buffer.length - 8, buffer.length - 4).toString('ascii') !== 'IEND') throw new Error(`${label}: missing IEND`)
  if (width !== 1020 || info.width !== width || info.height !== height) {
    throw new Error(`${label}: unexpected dimensions ${width}x${height}`)
  }
  if (height < 500) throw new Error(`${label}: height ${height} is too small for the full card`)
}

async function main(): Promise<void> {
  const options: RenderSongCardOptions = { timeoutMs: 45_000 }
  const cover = makeSampleCoverPng()
  const sample = await renderSongCardWithInfo({ ...SAMPLE_CARD_INPUT, cover }, options)
  assertPng(sample, 'sample')
  if (sample.info.cover !== 'embedded' || !sample.data.pageClass.includes('has-cover')) {
    throw new Error('sample: supplied cover was not embedded')
  }
  const samplePath = resolve(__dirname, '..', 'docs', 'assets', 'card-sample.png')
  await mkdir(dirname(samplePath), { recursive: true })
  await writeFile(samplePath, sample.buffer)

  // Exercise the required omitted-cover => original upic_00 placeholder + default theme path.
  const placeholder = await renderSongCardWithInfo({
    title: '未寄出的明信片',
    artist: '南岸电台',
    album: '夜航手记',
    duration: 198,
    source: 'netease',
    lyrics: [],
  }, options)
  assertPng(placeholder, 'placeholder')
  if (placeholder.info.cover !== 'placeholder') {
    throw new Error('placeholder: omitted cover did not select the placeholder path')
  }
  if (placeholder.data.cover !== '') throw new Error('placeholder: cover data URL should be empty before template fallback')
  if (placeholder.info.materialIndex !== 10) throw new Error('placeholder: expected the original silver material set')

  // Check a short lyric layout as well without writing extra deliverable files.
  const plain = await renderSongCardWithInfo({ title: '短歌', artist: '测试者', lyrics: ['第一行', '第二行'] }, options)
  assertPng(plain, 'short-lyrics')
  if (plain.info.lyricMode !== 'short' || !plain.data.pageClass.includes('with-lyrics')) {
    throw new Error(`short-lyrics: expected the original side-by-side lyric layout, got ${plain.info.lyricMode}`)
  }

  const report = {
    samplePath,
    sample: {
      ...sample.info,
      sha256: createHash('sha256').update(sample.buffer).digest('hex'),
      pageClass: sample.data.pageClass,
      themeTone: sample.info.themeTone,
    },
    placeholder: {
      ...placeholder.info,
      sha256: createHash('sha256').update(placeholder.buffer).digest('hex'),
      pageClass: placeholder.data.pageClass,
    },
    shortLyrics: {
      ...plain.info,
      sha256: createHash('sha256').update(plain.buffer).digest('hex'),
      pageClass: plain.data.pageClass,
    },
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`[smoke-card] ${error?.stack || error}\n`)
    process.exitCode = 1
  })
}
