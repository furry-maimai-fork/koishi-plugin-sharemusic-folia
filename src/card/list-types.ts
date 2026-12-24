import type { MusicTheme } from './theme'
import type { CoverInput, RenderSongCardOptions, SongCardSize } from './types'

/** Original ShareMusic search pages hold at most ten tracks; this is the renderer's hard cap. */
export const MAX_CANDIDATE_LIST_SONGS = 10

/** Candidate rows may be plain renderer rows or raw src/music Song objects. */
export type CandidateArtistInput = string | { name?: string | null }

export interface CandidateSongInput {
  title?: string
  name?: string
  artist?: string | readonly CandidateArtistInput[]
  artists?: string | readonly CandidateArtistInput[]
  singer?: string
  singers?: readonly CandidateArtistInput[] | string
  album?: string | { name?: string | null }
  /** Duration in seconds or formatted text such as "3:45". */
  duration?: number | string
  /** Normalized provider duration in milliseconds. */
  durationMs?: number
  durationText?: string
  source?: string
  service?: string
  platform?: string
  /** Local cover bytes or base64 image data URL. Omit for the original no-cover treatment. */
  cover?: CoverInput
  /** Data-URL alias accepted from raw Song objects; remote http(s) cover URLs are not fetched here. */
  coverUrl?: string
  coverDataUrl?: string
  /** Show the gold VIP badge at the cover's upper-right corner. */
  vip?: boolean
}

export interface CandidateListCardInput {
  /** Candidate rows; `candidates` is accepted as an alias. */
  songs?: readonly CandidateSongInput[]
  candidates?: readonly CandidateSongInput[]
  keyword?: string
  searchTerm?: string
  query?: string
  platform?: string
  source?: string
  page?: number
  hasPrevious?: boolean
  hasNext?: boolean
}

/** The service layer already passes a plain candidate-row array, so both call shapes are public. */
export type CandidateListCardInputLike = CandidateListCardInput | readonly CandidateSongInput[]

export interface CandidateListCardOptions extends RenderSongCardOptions {
  /** Pick one of the original numbered backgrounds (`resources/image/bg/bg<id>.png`, 1..13). */
  backgroundId?: number
  /** Local background bytes/data URL. Overrides `backgroundId`. */
  background?: CoverInput
  /** Match upstream's random local background choice; default is a deterministic id. */
  randomBackground?: boolean
  /** Optional lower cap (1..10); defaults to the upstream cap of 10. */
  limit?: number
}

export interface CandidateListCardViewModel {
  [key: string]: unknown
  tplFile: string
  pluResPath: string
  saveId: 'index'
  imgType: 'png'
  omitBackground: true
  defaultLayout: string
  musicLayout: string
  branding: {
    plugin: string
    version: string
    host: string
    hostVersion: string
    hostIcon: string
    isYunzai: boolean
    author: string
    authorAvatar: string
  }
  theme: MusicTheme
  xvhao: number[]
  indexColors: string[]
  song: string[]
  zuozhe: string[]
  pic: string[]
  coverMeta: Array<{ src: string; isTransparent: boolean; cdStyle: string }>
  vip: boolean[]
  duration: string[]
  showDuration: boolean
  hasCovers: boolean
  pageClass: string
  pageTitle: string
  headerIcon: string
  subtitle: string
  servicetype: string
  searchTerm: string
  page: number
  hasPrevious: boolean
  hasNext: boolean
  candidateCount: number
  requestedCount: number
  omittedCount: number
  truncated: boolean
  backgroundFile: string
  backgroundImage: string
  bj?: number
  backgroundId: number | null
  backgroundKind: 'original' | 'custom'
  pageGotoParams: { waitUntil: 'load' }
}

export interface CandidateListCardInfo extends SongCardSize {
  mimeType: 'image/png'
  bytes: number
  candidateCount: number
  requestedCount: number
  omittedCount: number
  truncated: boolean
  coverCount: number
  hasCovers: boolean
  platform: string
  keyword: string
  page: number
  hasPrevious: boolean
  hasNext: boolean
  themeTone: 'light' | 'dark'
  vipCount: number
  backgroundKind: 'original' | 'custom'
  backgroundId: number | null
}

export interface CandidateListCardRenderResult {
  buffer: Buffer
  width: number
  height: number
  mimeType: 'image/png'
  info: CandidateListCardInfo
  data: CandidateListCardViewModel
}
