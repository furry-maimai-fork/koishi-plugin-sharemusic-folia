/** Public types for the standalone ShareMusic "now playing" record card. */

export type CoverInput = Buffer | Uint8Array | string | null | undefined

export type LyricsInput = string | readonly string[] | Record<string, unknown> | null | undefined

/** Song metadata accepted by the renderer. Unknown metadata is never sent to a browser as raw HTML. */
export interface SongCardInput {
  title?: string
  name?: string
  artist?: string | readonly string[]
  singers?: readonly string[]
  singer?: string
  album?: string
  /** Duration in seconds, or a formatted string such as "3:45" (mirrors ShareMusic). */
  duration?: number | string
  /** Milliseconds convenience field. Takes precedence over `duration` when positive. */
  durationMs?: number
  durationText?: string
  /** PNG/JPEG/WebP/GIF/AVIF bytes, or a base64 data URL. Omit for the original placeholder artwork. */
  cover?: CoverInput
  /** ShareMusic source id such as qq, netease, kugou, kugou_concept, kuwo, migu, bodian, 5sing, bilibili. */
  source?: string
  service?: string
  platform?: string
  /** Show the gold VIP badge at the cover's upper-right corner. */
  vip?: boolean
  /** Optional override for the small rotated source label on the record sleeve. */
  sourceTag?: string
  /** Plain lyric lines or a plain/LRC string. Timed LRC tags are stripped as in upstream ShareMusic. */
  lyrics?: LyricsInput
  /** Folia cloud theme wordColors for the active light/dark branch; only keyword hits are colored. */
  wordColors?: ReadonlyArray<{ word: string; color: string }>
  /** Real timed lyric rows used for the card display (start/end timestamps and optional translation). */
  timedLyrics?: ReadonlyArray<{
    text: string; startTime: number; endTime: number; translation?: string
    words?: ReadonlyArray<{ text: string; startTime: number; endTime: number }>
    wordSegments?: string[]; autoWordSegments?: string[]
  }>
  /** True only for word-by-word lyric documents; line-timed lyrics never show segmentation. */
  wordByWord?: boolean
  /** Whether the cloud-cache theme lookup actually hit for this song. */
  themeHit?: boolean
  /** Active theme name, shown alongside a hit. */
  themeName?: string
  /** Original song.meta.lyrics fallback. */
  meta?: { lyrics?: LyricsInput }
}

/** Knobs for the isolated Chromium screenshot. Visual dimensions otherwise stay faithful to upstream. */
export interface RenderSongCardOptions {
  /** Chromium-compatible executable. Defaults to the standard installed Microsoft Edge path. */
  executablePath?: string
  /** Whole render deadline in milliseconds. Defaults to 30000. */
  timeoutMs?: number
  /** PNG oversampling. Defaults to 1 (the template's own 680px * 1.5 = 1020px output). */
  deviceScaleFactor?: number
  /** Optional cancellation signal. */
  signal?: AbortSignal
}

export interface SongCardViewModel {
  [key: string]: unknown
  tplFile: string
  pluResPath: string
  saveId: string
  imgType: 'png'
  omitBackground: true
  headerIcon: string
  defaultLayout: string
  musicLayout: string
  pageClass: string
  pageTitle: string
  subtitle: string
  sourceTag: string
  sourceTagClass: string
  headerMetaLabel: string
  headerMetaValue: string
  source: string
  cover: string
  backgroundImage: string
  theme: Record<string, unknown>
  material: {
    index: number
    frame: string
    sleeve: string
    iridescence: string
    sheen: string
    hubRing: string
  }
  song: {
    title: string
    artist: string
    album: string
    duration: string
    titleSizeClass: string
    artistSizeClass: string
    compactMeta: boolean
  }
  lyrics: string[]
  /** Escaped lyric lines with safe cloud keyword `<span>` ranges (keys are plain lyric lines). */
  lyricLineHtml: Record<string, string>
  /** Two-line lyric rows: colored main text, colored translation (if present) and both timestamps. */
  lyricRows: Record<string, { startTime: string; endTime: string; mainHtml: string; translationHtml: string | null; segments: Array<{ text: string; durationMs: number }> }>
  /** Status badges at the top of the lyric sheet. */
  lyricWordByWord: boolean
  lyricTimingLabel: '逐字歌词' | '整行歌词'
  themeHit: boolean
  themeStatusLabel: string
  lyricStanzas: string[][]
  lyricColumns: Array<Array<string[]>>
  lyricMode: 'none' | 'short' | 'instrumental' | 'single' | 'full' | 'dense'
  lyricCredits: string
  creditItems: Array<{ role: string; value: string }>
  isInstrumental: boolean
  lyricSheet: boolean
  hasLyrics: boolean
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
  backgroundFile: string
  pageGotoParams: { waitUntil: 'load' }
  coverKind: 'embedded' | 'placeholder'
  vip: boolean
}

export interface SongCardSize {
  width: number
  height: number
}

export interface SongCardInfo extends SongCardSize {
  mimeType: 'image/png'
  bytes: number
  cover: 'embedded' | 'placeholder'
  lyricMode: SongCardViewModel['lyricMode']
  hasLyrics: boolean
  isInstrumental: boolean
  materialIndex: number
  source: string
  themeTone: 'light' | 'dark'
  title: string
  artist: string
  vip: boolean
}

export interface SongCardRenderResult {
  buffer: Buffer
  width: number
  height: number
  mimeType: 'image/png'
  info: SongCardInfo
  data: SongCardViewModel
}
