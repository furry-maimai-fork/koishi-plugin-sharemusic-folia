import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import template from 'art-template'
import {
  CARD_LAYOUT_DEFAULT,
  CARD_LAYOUT_MUSIC,
  CARD_PLURESPATH,
  CARD_RESOURCE_ROOT,
  SONG_CARD_WIDTH,
} from './assets'
import { prepareCover } from './cover'
import { EMPTY_COVER_META, type CandidateCoverMeta } from './list-optical'
import {
  MAX_CANDIDATE_LIST_SONGS,
  type CandidateArtistInput,
  type CandidateListCardInfo,
  type CandidateListCardInput,
  type CandidateListCardInputLike,
  type CandidateListCardOptions,
  type CandidateListCardRenderResult,
  type CandidateListCardViewModel,
  type CandidateSongInput,
} from './list-types'
import {
  formatDuration,
  getBranding,
  musicPlatformIcon,
  musicPlatformName,
  resolvePlatformSource,
} from './now-playing'
import { rasterizeSongCardHtml, readPngSize } from './renderer'
import { musicTheme, type MusicTheme } from './theme'
import type { RenderSongCardOptions, SongCardSize } from './types'

/** Target physical width requested for the vertical Markdown candidate card. */
export const CANDIDATE_LIST_WIDTH = 1280
/** Upstream CSS output is 1020px wide (680px * 1.5); oversample to land on 1280px. */
export const CANDIDATE_LIST_DEFAULT_DPR = CANDIDATE_LIST_WIDTH / SONG_CARD_WIDTH
export const CANDIDATE_LIST_TEMPLATE = join(CARD_RESOURCE_ROOT, 'music', 'html', 'index.html')
export const CANDIDATE_LIST_BG_DIR = join(CARD_RESOURCE_ROOT, 'image', 'bg')
export const CANDIDATE_LIST_BACKGROUND_IDS = Object.freeze(Array.from({ length: 13 }, (_, index) => index + 1))

/** Kept verbatim from upstream models/ShareMusic.js. */
const INDEX_PALETTE = ['#d6f8bf', '#cffeff', '#f4d697', '#d8c9f0', '#f2c6ba', '#bde7d9'] as const

/** Static facts; list height depends on candidate count (one featured sleeve + 2/3-column grid). */
export const CANDIDATE_LIST_LAYOUT = Object.freeze({
  width: CANDIDATE_LIST_WIDTH,
  cssWidth: SONG_CARD_WIDTH,
  transformScale: 1.5,
  maxCandidates: MAX_CANDIDATE_LIST_SONGS,
  height: 'dynamic' as const,
})

const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

/** Discover the copied original bg1..bg13 pool without reading unrelated directories. */
export function availableCandidateListBackgroundIds(): number[] {
  return CANDIDATE_LIST_BACKGROUND_IDS.filter(id => existsSync(join(CANDIDATE_LIST_BG_DIR, `bg${id}.png`)))
}

function artistName(item: CandidateArtistInput | unknown): string {
  if (typeof item === 'string') return item.trim()
  if (item && typeof item === 'object' && 'name' in item) return text((item as { name?: unknown }).name)
  return ''
}

/** Accept normalized `artist` strings, provider `artists: [{name}]`, or singer arrays. */
export function candidateArtistText(song: CandidateSongInput): string {
  for (const value of [song.artist, song.artists, song.singers, song.singer]) {
    if (Array.isArray(value)) {
      const names = (value as readonly unknown[]).map(artistName).filter(Boolean)
      if (names.length) return names.join('/')
    } else if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return '未知歌手'
}

function candidateDurationText(song: CandidateSongInput): string {
  let value: unknown = song.duration
  if (typeof song.durationMs === 'number' && Number.isFinite(song.durationMs) && song.durationMs > 0) {
    value = Math.floor(song.durationMs / 1000)
  }
  const explicit = text(song.durationText)
  if (explicit) value = explicit
  return formatDuration(value)
}

async function prepareCandidateCover(song: CandidateSongInput, _signal?: AbortSignal): Promise<CandidateCoverMeta> {
  let cover = song.cover
  if (cover === undefined || cover === null || cover === '') {
    const alias = song.coverDataUrl || song.coverUrl
    if (typeof alias === 'string' && /^data:image\//i.test(alias)) cover = alias
  }
  if (cover === undefined || cover === null || cover === '') return EMPTY_COVER_META
  try {
    const prepared = prepareCover(cover)
    if (prepared.kind !== 'embedded' || !prepared.buffer) return EMPTY_COVER_META
    // Shotium does not execute the optical sheen script; keep the CSS disc defaults and
    // avoid spawning FFmpeg for every cover on the hot render path.
    return { src: prepared.dataUrl, isTransparent: false, cdStyle: '' }
  } catch {
    // One bad/local cover must not break the whole candidate list; upstream prepareListCovers
    // likewise degrades individual covers to their no-cover metadata.
    return EMPTY_COVER_META
  }
}

interface ResolvedBackground {
  theme: MusicTheme
  backgroundFile: string
  backgroundImage: string
  bj?: number
  backgroundId: number | null
  backgroundKind: 'original' | 'custom'
}

function deterministicBackgroundId(ids: readonly number[], seed: string): number {
  const digest = createHash('sha256').update(seed).digest()
  return ids[digest.readUInt32BE(0) % ids.length]
}

async function resolveBackground(
  metadata: CandidateListCardInput,
  selected: readonly CandidateSongInput[],
  keyword: string,
  platform: string,
  options: CandidateListCardOptions,
): Promise<ResolvedBackground> {
  if (options.background !== undefined && options.background !== null && options.background !== '') {
    const prepared = prepareCover(options.background)
    if (prepared.kind === 'embedded' && prepared.buffer) {
      return {
        theme: await musicTheme(prepared.buffer),
        backgroundFile: '',
        backgroundImage: prepared.dataUrl,
        backgroundId: null,
        backgroundKind: 'custom',
      }
    }
  }

  const ids = availableCandidateListBackgroundIds()
  if (!ids.length) throw new Error('original ShareMusic backgrounds are missing from assets/sharemusic-card/resources/image/bg')
  let id: number
  if (options.backgroundId !== undefined) {
    const requested = Math.floor(options.backgroundId)
    if (!Number.isInteger(requested) || !ids.includes(requested)) {
      throw new RangeError(`candidate list backgroundId must be one of ${ids.join(', ')}`)
    }
    id = requested
  } else if (options.randomBackground) {
    id = ids[Math.floor(Math.random() * ids.length)]
  } else {
    const seed = JSON.stringify([
      keyword,
      platform,
      metadata.page ?? 1,
      ...selected.map(song => [song.title ?? song.name ?? '', candidateArtistText(song)]),
    ])
    id = deterministicBackgroundId(ids, seed)
  }
  const bgPath = join(CANDIDATE_LIST_BG_DIR, `bg${id}.png`)
  return {
    theme: await musicTheme(bgPath),
    // Render.simpleRender passes the encoded file name; music.html adds image/bg/ itself.
    backgroundFile: `bg${id}.png`,
    backgroundImage: '',
    bj: id,
    backgroundId: id,
    backgroundKind: 'original',
  }
}

function normalizeInput(input: CandidateListCardInputLike): { metadata: CandidateListCardInput; rows: readonly CandidateSongInput[] } {
  if (Array.isArray(input)) {
    return { metadata: {}, rows: input as readonly CandidateSongInput[] }
  }
  if (!input || typeof input !== 'object') {
    throw new TypeError('renderCandidateListCard expects { songs | candidates } or an entries array')
  }
  const metadata = input as CandidateListCardInput
  const rows = metadata.songs ?? metadata.candidates
  if (!Array.isArray(rows)) {
    throw new TypeError('renderCandidateListCard requires input.songs or input.candidates to be an array')
  }
  return { metadata, rows }
}

/**
 * Standalone equivalent of upstream ShareMusic.render(snapshot):
 * list rendering uses the original background pool / musicTheme palette, hero sleeve and grid data.
 */
export async function buildCandidateListCardData(
  input: CandidateListCardInputLike,
  options: CandidateListCardOptions = {},
): Promise<CandidateListCardViewModel> {
  if (options.signal?.aborted) {
    const error = new Error('candidate list rendering was aborted')
    error.name = 'AbortError'
    throw error
  }
  const { metadata, rows } = normalizeInput(input)
  const requestedCount = rows.length
  const requestedLimit = options.limit === undefined ? MAX_CANDIDATE_LIST_SONGS : Math.floor(options.limit)
  if (!Number.isFinite(requestedLimit) || requestedLimit < 1) throw new RangeError('candidate list limit must be a positive integer')
  const limit = Math.min(MAX_CANDIDATE_LIST_SONGS, requestedLimit)
  const selected = rows.slice(0, limit)
  const omittedCount = Math.max(0, requestedCount - selected.length)

  const firstSource = selected.find(song => text(song.source) || text(song.service) || text(song.platform))
  const platform = resolvePlatformSource(
    text(metadata.platform) || text(metadata.source) ||
    text(firstSource?.source) || text(firstSource?.service) || text(firstSource?.platform) || 'netease',
  )
  const keyword = text(metadata.keyword) || text(metadata.searchTerm) || text(metadata.query) || '点歌搜索'
  const pageNumber = Number(metadata.page)
  const page = Number.isFinite(pageNumber) && pageNumber >= 1 ? Math.floor(pageNumber) : 1
  const hasPrevious = typeof metadata.hasPrevious === 'boolean' ? metadata.hasPrevious : page > 1
  const hasNext = typeof metadata.hasNext === 'boolean' ? metadata.hasNext : selected.length === MAX_CANDIDATE_LIST_SONGS

  const [coverMeta, background] = await Promise.all([
    Promise.all(selected.map(song => prepareCandidateCover(song, options.signal))),
    resolveBackground(metadata, selected, keyword, platform, options),
  ])
  const song = selected.map(item => text(item.title) || text(item.name) || '未知歌曲')
  const zuozhe = selected.map(candidateArtistText)
  const pic = coverMeta.map(item => item.src)
  const vip = selected.map(item => item.vip === true)
  const duration = selected.map(candidateDurationText)
  const hasCovers = coverMeta.some(item => Boolean(item.src))
  const platformLabel = musicPlatformName(platform)

  return {
    tplFile: CANDIDATE_LIST_TEMPLATE,
    pluResPath: CARD_PLURESPATH,
    saveId: 'index',
    imgType: 'png',
    omitBackground: true,
    defaultLayout: CARD_LAYOUT_DEFAULT,
    musicLayout: CARD_LAYOUT_MUSIC,
    branding: getBranding(),
    theme: background.theme,
    xvhao: selected.map((_, index) => index + 1),
    indexColors: selected.map((_, index) => INDEX_PALETTE[index % INDEX_PALETTE.length]),
    song,
    zuozhe,
    pic,
    coverMeta,
    vip,
    duration,
    showDuration: duration.some(Boolean),
    hasCovers,
    pageClass: `music-list${hasCovers ? '' : ' list-no-covers'}`,
    pageTitle: '点歌列表',
    headerIcon: musicPlatformIcon(platform) || 'image/common/plugin.svg',
    subtitle: `${platformLabel} · 第${page}页 · 本页 ${selected.length} 首`,
    servicetype: platform,
    searchTerm: keyword,
    page,
    hasPrevious,
    hasNext,
    backgroundFile: background.backgroundFile,
    backgroundImage: background.backgroundImage,
    bj: background.bj,
    backgroundId: background.backgroundId,
    backgroundKind: background.backgroundKind,
    candidateCount: selected.length,
    requestedCount,
    omittedCount,
    truncated: omittedCount > 0,
    pageGotoParams: { waitUntil: 'load' },
  }
}

/** Render the original index.html layout with local data URLs and the copied original resources. */
export function renderCandidateListCardHtml(data: CandidateListCardViewModel): string {
  return template(data.tplFile, data) as string
}

/** Selected-Search results -> real PNG Buffer (~1280px wide, transparent rounded corners). */
export async function renderCandidateListCard(
  input: CandidateListCardInputLike,
  options: CandidateListCardOptions = {},
): Promise<Buffer> {
  return (await renderCandidateListCardWithInfo(input, options)).buffer
}

/** Full result with measured PNG dimensions and candidate/theme metadata. */
export async function renderCandidateListCardWithInfo(
  input: CandidateListCardInputLike,
  options: CandidateListCardOptions = {},
): Promise<CandidateListCardRenderResult> {
  const data = await buildCandidateListCardData(input, options)
  const html = renderCandidateListCardHtml(data)
  const deviceScaleFactor = options.deviceScaleFactor ?? CANDIDATE_LIST_DEFAULT_DPR
  const renderOptions: RenderSongCardOptions = {
    executablePath: options.executablePath,
    timeoutMs: options.timeoutMs,
    deviceScaleFactor,
    signal: options.signal,
  }
  const buffer = await rasterizeSongCardHtml(html, renderOptions)
  const { width, height } = readPngSize(buffer)
  const coverCount = data.coverMeta.reduce((count, item) => count + (item.src ? 1 : 0), 0)
  const info: CandidateListCardInfo = {
    mimeType: 'image/png',
    width,
    height,
    bytes: buffer.length,
    candidateCount: data.candidateCount,
    requestedCount: data.requestedCount,
    omittedCount: data.omittedCount,
    truncated: data.truncated,
    coverCount,
    vipCount: data.vip.filter(Boolean).length,
    hasCovers: data.hasCovers,
    platform: data.servicetype,
    keyword: data.searchTerm,
    page: data.page,
    hasPrevious: data.hasPrevious,
    hasNext: data.hasNext,
    themeTone: data.theme.tone === 'light' ? 'light' : 'dark',
    backgroundKind: data.backgroundKind,
    backgroundId: data.backgroundId,
  }
  return { buffer, width, height, mimeType: 'image/png', info, data }
}

/** Convenience getter for the dynamic rendered dimensions (performs the render). */
export async function getCandidateListCardSize(
  input: CandidateListCardInputLike,
  options: CandidateListCardOptions = {},
): Promise<SongCardSize> {
  const { width, height } = await renderCandidateListCardWithInfo(input, options)
  return { width, height }
}
