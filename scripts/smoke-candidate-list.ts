/**
 * Real-render smoke test for the original ShareMusic multi-candidate list card.
 * Run: node --import tsx scripts/smoke-candidate-list.ts
 * Writes docs/assets/candidate-list-sample.png (1280px wide vertical PNG).
 */
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { deflateSync } from 'node:zlib'
import {
  CANDIDATE_LIST_WIDTH,
  MAX_CANDIDATE_LIST_SONGS,
  buildCandidateListCardData,
  getCandidateListCardSize,
  readPngSize,
  renderCandidateListCardWithInfo,
  type CandidateListCardInput,
  type CandidateSongInput,
} from '../src/card'

type Rgb = [number, number, number]
interface CoverTheme { top: Rgb; bottom: Rgb; glow: Rgb; accent: Rgb; mode: 0 | 1 | 2 }

const COVER_THEMES: CoverTheme[] = [
  { top: [22, 27, 68], bottom: [232, 93, 122], glow: [255, 221, 163], accent: [40, 28, 76], mode: 0 }, // 01 dusk hills
  { top: [5, 57, 92], bottom: [21, 190, 184], glow: [222, 255, 238], accent: [4, 58, 91], mode: 1 }, // 02 tidal rings
  { top: [23, 71, 53], bottom: [158, 220, 102], glow: [250, 243, 171], accent: [20, 67, 49], mode: 2 }, // 03 green ribbons
  { top: [72, 22, 42], bottom: [255, 142, 94], glow: [255, 236, 183], accent: [83, 29, 50], mode: 0 }, // 04 coral sunset
  { top: [29, 28, 86], bottom: [151, 126, 238], glow: [246, 235, 255], accent: [34, 26, 85], mode: 1 }, // 05 lavender moon
  { top: [8, 71, 115], bottom: [150, 224, 255], glow: [255, 255, 255], accent: [9, 65, 104], mode: 2 }, // 06 sea glass
  { top: [10, 18, 49], bottom: [52, 105, 255], glow: [179, 240, 255], accent: [13, 25, 75], mode: 0 }, // 07 blue hour
  { top: [74, 35, 26], bottom: [244, 186, 112], glow: [255, 247, 190], accent: [92, 44, 32], mode: 1 }, // 08 amber record
  { top: [4, 25, 42], bottom: [33, 143, 147], glow: [117, 244, 210], accent: [4, 34, 50], mode: 2 }, // 09 abyss glow
  { top: [46, 17, 67], bottom: [238, 127, 168], glow: [255, 230, 237], accent: [49, 18, 75], mode: 0 }, // 10 rose nebula
]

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

const clamp = (v: number): number => Math.max(0, Math.min(255, Math.round(v)))
const mix = (a: number, b: number, t: number): number => a + (b - a) * t
const smooth = (edge0: number, edge1: number, value: number): number => {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

function makeCoverPng(index: number): Buffer {
  const size = 256
  const theme = COVER_THEMES[index % COVER_THEMES.length]
  const stride = size * 3 + 1
  const raw = Buffer.alloc(stride * size)
  const sunX = [0.72, 0.28, 0.5, 0.7, 0.5][index % 5]
  const sunY = [0.33, 0.3, 0.43, 0.34, 0.33][index % 5]
  for (let y = 0; y < size; y++) {
    const row = y * stride
    raw[row] = 0
    const v = y / (size - 1)
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1)
      const g = smooth(0.02, 0.98, v)
      let r = mix(theme.top[0], theme.bottom[0], g)
      let gr = mix(theme.top[1], theme.bottom[1], g)
      let b = mix(theme.top[2], theme.bottom[2], g)

      const dx = u - sunX
      const dy = v - sunY
      const dist = Math.hypot(dx, dy)
      const radius = 0.105 + (index % 3) * 0.016
      const core = 1 - smooth(radius - 0.008, radius + 0.004, dist)
      const halo = Math.exp(-(dist * dist) / (radius * radius * 3.5))
      r += halo * theme.glow[0] * 0.25
      gr += halo * theme.glow[1] * 0.25
      b += halo * theme.glow[2] * 0.25
      r = mix(r, theme.glow[0], core)
      gr = mix(gr, theme.glow[1], core)
      b = mix(b, theme.glow[2], core)

      if (theme.mode === 0) {
        // Two paper-cut hills with a hazy far ridge.
        const far = 0.68 + 0.045 * Math.sin(u * 8.7 + index) + 0.025 * Math.sin(u * 19 + 1.6)
        const near = 0.81 + 0.042 * Math.sin(u * 6.3 + 1.8 + index * 0.4) + 0.018 * Math.sin(u * 16)
        const farMix = smooth(far - 0.012, far + 0.012, v) * 0.62
        const nearMix = smooth(near - 0.008, near + 0.008, v)
        r = mix(mix(r, theme.accent[0] + 22, farMix), theme.accent[0] - 8, nearMix)
        gr = mix(mix(gr, theme.accent[1] + 12, farMix), theme.accent[1] - 5, nearMix)
        b = mix(mix(b, theme.accent[2] + 30, farMix), theme.accent[2] + 6, nearMix)
      } else if (theme.mode === 1) {
        // Delicate concentric record-groove rings with a soft vinyl edge.
        const centerDist = Math.hypot((u - 0.5) * 1.05, v - 0.47)
        const groove = Math.sin(centerDist * 105 - index * 0.8) * 0.045 * smooth(0.15, 0.36, centerDist)
        r += groove * 160
        gr += groove * 195
        b += groove * 205
        const bottomBand = smooth(0.72 + 0.04 * Math.sin(u * 8 + index), 0.78, v) * 0.38
        r = mix(r, theme.accent[0], bottomBand)
        gr = mix(gr, theme.accent[1], bottomBand)
        b = mix(b, theme.accent[2], bottomBand)
      } else {
        // Fine diagonal ribbon stripes over a glassy sea gradient.
        const diagonal = (u * 0.8 + v * 0.52 + index * 0.071) % 0.24
        const ribbon = (1 - smooth(0, 0.032, diagonal)) * (1 - smooth(0.06, 0.12, diagonal))
        const glowRibbon = ribbon * 0.29 * smooth(0.12, 0.55, v)
        r = mix(r, theme.glow[0], glowRibbon)
        gr = mix(gr, theme.glow[1], glowRibbon)
        b = mix(b, theme.glow[2], glowRibbon)
        const sea = smooth(0.7 + 0.028 * Math.sin(u * 13 + index), 0.76, v) * 0.45
        r = mix(r, theme.accent[0], sea)
        gr = mix(gr, theme.accent[1], sea)
        b = mix(b, theme.accent[2], sea)
      }

      const vx = u - 0.5
      const vy = v - 0.5
      const vignette = 1 - 0.24 * Math.min(1, (vx * vx + vy * vy) * 2.6)
      const p = row + 1 + x * 3
      raw[p] = clamp(r * vignette)
      raw[p + 1] = clamp(gr * vignette)
      raw[p + 2] = clamp(b * vignette)
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

interface SampleCandidate extends CandidateSongInput { title: string; artist: string; durationMs: number; source: string }

const SAMPLE_CANDIDATES: readonly SampleCandidate[] = [
  { title: '晚风告白', artist: '林静姝', durationMs: 252000, source: 'netease' },
  { title: '夏夜的信', artist: '纪南', durationMs: 227000, source: 'netease' },
  { title: '潮汐回声', artist: '北纬三十度', durationMs: 273000, source: 'netease' },
  { title: '落日飞行', artist: '苏槿', durationMs: 208000, source: 'netease' },
  { title: '云边小站', artist: '白昼电台', durationMs: 245000, source: 'netease' },
  { title: '雨停之后', artist: '安禾', durationMs: 178000, source: 'netease' },
  { title: '银河漫游', artist: '小行星乐团', durationMs: 281000, source: 'netease' },
  { title: '橘色海岸', artist: '海盐气泡', durationMs: 216000, source: 'netease' },
  { title: '凌晨三点', artist: '江眠', durationMs: 258000, source: 'netease' },
  { title: '晚风予你', artist: '一月合唱团', durationMs: 239000, source: 'netease' },
]

function assertCandidatePng(result: Awaited<ReturnType<typeof renderCandidateListCardWithInfo>>, label: string): void {
  const { buffer, width, height, info } = result
  const parsed = readPngSize(buffer)
  if (parsed.width !== width || parsed.height !== height) throw new Error(`${label}: PNG IHDR mismatch`)
  if (buffer.subarray(1, 4).toString('ascii') !== 'PNG') throw new Error(`${label}: bad PNG signature`)
  if (buffer.subarray(buffer.length - 8, buffer.length - 4).toString('ascii') !== 'IEND') throw new Error(`${label}: missing IEND`)
  if (buffer.length < 50_000) throw new Error(`${label}: suspiciously small PNG (${buffer.length} bytes)`)
  if (width < CANDIDATE_LIST_WIDTH - 5 || width > CANDIDATE_LIST_WIDTH + 5) throw new Error(`${label}: unexpected width ${width}`)
  if (height < 700) throw new Error(`${label}: height ${height} too small for a full vertical candidate card`)
  if (info.width !== width || info.height !== height || info.bytes !== buffer.length) throw new Error(`${label}: info mismatch`)
}

async function main(): Promise<void> {
  const covers = SAMPLE_CANDIDATES.map((_, index) => makeCoverPng(index))
  const sampleInput: CandidateListCardInput = {
    keyword: '晚风',
    platform: 'netease',
    page: 1,
    songs: SAMPLE_CANDIDATES.map((song, index) => ({ ...song, cover: covers[index] })),
  }
  const sample = await renderCandidateListCardWithInfo(sampleInput, { backgroundId: 1, timeoutMs: 60_000 })
  assertCandidatePng(sample, 'sample')
  if (sample.info.candidateCount !== 10 || sample.info.coverCount !== 10 || !sample.info.hasCovers) {
    throw new Error(`sample: expected 10 candidates with 10 covers, got ${JSON.stringify(sample.info)}`)
  }
  if (sample.info.platform !== 'netease' || sample.info.keyword !== '晚风') throw new Error('sample: metadata was not carried into info')
  if (sample.info.backgroundKind !== 'original' || sample.info.backgroundId !== 1) throw new Error('sample: expected original bg1')
  if (sample.data.pageClass !== 'music-list' || sample.data.song.length !== 10 || sample.data.xvhao.join(',') !== '1,2,3,4,5,6,7,8,9,10') {
    throw new Error('sample: upstream index view model is incomplete')
  }
  if (sample.data.coverMeta.length !== 10 || sample.data.coverMeta.some(item => !item.src.startsWith('data:image/png;base64,'))) {
    throw new Error('sample: candidate covers were not embedded as local data URLs')
  }

  const samplePath = resolve(__dirname, '..', 'docs', 'assets', 'candidate-list-sample.png')
  await mkdir(dirname(samplePath), { recursive: true })
  await writeFile(samplePath, sample.buffer)

  // Verify the exact array call shape used by service.CandidateListCardRenderer + no-cover branch.
  const entries = [
    { title: '晴空回信', artist: '白昼', album: '', durationMs: 203000, source: 'netease' },
    { title: '月色慢车', artist: '晚星', album: '', durationMs: 0, source: 'netease' },
    { title: '海盐苏打', artist: '夏至', album: '', durationMs: 224000, source: 'netease' },
  ]
  const noCover = await renderCandidateListCardWithInfo(entries, { backgroundId: 8, timeoutMs: 60_000 })
  assertCandidatePng(noCover, 'array-no-cover')
  if (noCover.info.coverCount !== 0 || noCover.info.hasCovers || noCover.info.candidateCount !== 3) {
    throw new Error('array-no-cover: no-cover branch was not exercised')
  }
  if (noCover.info.platform !== 'netease' || noCover.info.keyword !== '点歌搜索' || noCover.data.pageClass !== 'music-list list-no-covers') {
    throw new Error('array-no-cover: array input metadata defaults are wrong')
  }
  if (noCover.data.duration[0] !== '3:23' || noCover.data.duration[1] !== '') throw new Error('array-no-cover: duration mapping is wrong')

  // Cap and raw src/music Song-shape checks are pure data checks (no additional browser launch).
  const overflow = await buildCandidateListCardData({ songs: Array.from({ length: 12 }, (_, index) => ({ ...SAMPLE_CANDIDATES[index % 10], title: `候选 ${index + 1}` })) }, { backgroundId: 1 })
  if (overflow.song.length !== MAX_CANDIDATE_LIST_SONGS || overflow.omittedCount !== 2 || !overflow.truncated) {
    throw new Error('overflow: candidate cap metadata is wrong')
  }
  const rawShape = await buildCandidateListCardData({
    candidates: [{
      title: '原始 Song 形状',
      artists: [{ name: '甲' }, { name: '乙' }],
      durationMs: 225000,
      source: 'netease',
      coverUrl: 'https://example.invalid/remote-cover.jpg',
    }],
    keyword: '形状校验',
  }, { backgroundId: 4 })
  if (rawShape.zuozhe[0] !== '甲/乙' || rawShape.duration[0] !== '3:45' || rawShape.servicetype !== 'netease' || rawShape.hasCovers) {
    throw new Error('raw-shape: artists/duration/source/remote-cover guard mismatch')
  }
  const onlySize = await getCandidateListCardSize({ songs: [{ title: '尺寸校验', artist: '测试', source: 'netease' }] }, { backgroundId: 13, timeoutMs: 60_000 })
  if (onlySize.width !== sample.width) throw new Error('size helper returned inconsistent width')

  const report = {
    samplePath,
    sample: {
      ...sample.info,
      sha256: createHash('sha256').update(sample.buffer).digest('hex'),
      pageClass: sample.data.pageClass,
      subtitle: sample.data.subtitle,
    },
    arrayNoCover: {
      ...noCover.info,
      sha256: createHash('sha256').update(noCover.buffer).digest('hex'),
      pageClass: noCover.data.pageClass,
    },
    capCheck: {
      renderedCandidates: overflow.song.length,
      requestedCount: overflow.requestedCount,
      omittedCount: overflow.omittedCount,
      truncated: overflow.truncated,
    },
    rawSongShape: {
      artist: rawShape.zuozhe[0],
      duration: rawShape.duration[0],
      platform: rawShape.servicetype,
      remoteCoverIgnored: !rawShape.hasCovers,
    },
    onlySize,
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`[smoke-candidate-list] ${error?.stack || error}\n`)
    process.exitCode = 1
  })
}
