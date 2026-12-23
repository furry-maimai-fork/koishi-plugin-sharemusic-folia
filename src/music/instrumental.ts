/** Conservative pure-music detection: explicit whole-line notices / provider flags, or no timed lyric in the track window. */

import { InstrumentalError } from './errors'
import type { Line, LyricDocument } from './types'
import { DEFAULT_TIMING_TOLERANCE_MS } from './types'

const LRC_TAG_PATTERN = /\[[^\]]*\]/g
const WORD_TIMING_TAG_PATTERN = /<[\d:.,\s]*>|\(\d+,\d+,\d+\)/g
const NOTICE_IGNORED_CHARS_PATTERN = /[\s\p{P}\p{S}]+/gu
const JSON_LINE_PATTERN = /^\s*\{.*\}\s*$/

// Only whole-line notices count. Seeing the word 纯音乐 inside a normal lyric line must not reject the song.
const NOTICE_PREFIX = '(?:[此本](?:首)?(?:歌曲|曲目|作品|乐曲|曲)?[为是]?)?(?:(?:没有|无)(?:填词|歌词)的)?'
const CHINESE_NOTICE_LINE = new RegExp(`^${NOTICE_PREFIX}[纯純]音[乐樂](?:敬)?(?:请|請)?(?:您|你)?(?:欣)?(?:赏|賞)?$`)

const ENGLISH_NOTICE_LINES: readonly RegExp[] = [
  /^(?:this\s+(?:song|track)\s+is\s+(?:an?\s+)?)?instrumental(?:\s+(?:music|track|song|piece|version))?(?:\s+please\s+enjoy)?$/,
  /^please\s+enjoy\s+(?:the|this)\s+instrumental(?:\s+music)?$/,
  /^no\s+lyrics(?:\s+(?:available|provided))?$/,
  /^pure\s+(?:music|instrumental)(?:\s+please\s+enjoy)?$/,
]

const STAFF_ROLE_KEYWORDS = [
  '作词', '作曲', '词', '曲', '编曲', '制作人', '演唱', '吉他', '贝斯', '混音', '母带', '录音',
  '监制', '出品', '策划', '统筹', '设计', '宣传', '运营', '总监', '鸣谢', '工作室', '版权', '发行',
  '艺人统筹', '制作总监', '总顾问', '出品人', '总监制', '战略', '视觉', '资产管理', '总策划',
  '音乐总监', '制作统筹', '音乐版权', '创意顾问', '平面设计', '宣传物料', '黑胶设计', '项目总统筹',
  '艺人协力', '项目协力', '策略行销', '视觉统筹', '媒介', '宣传营销', '联合出品', '协办单位',
  '宣发合作伙伴', '独家短视频平台', '主题歌音乐专辑工作团队', '工作室负责人', '协作', '平面摄影师',
  '海报设计团队', '企划', '和声编写', '画师', '场景画师', 'PV底图', '美工', '题字', '视频',
  '人声后期', 'PV', '封面', '单曲封面', '单曲封面及标准字设计', '单曲封面摄影', '歌词字幕', '歌手', '原唱',
  '和声', '弦乐', '键盘', '鼓', '制作',
  'Producer', 'Composer', 'Lyricist', 'Arranger', 'Vocal', 'Guitar', 'Bass',
  'Mixing', 'Mastering', 'Recording', 'Arrangement', 'Lyrics', 'Music',
]

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const KEYWORD_GROUP = `(?:${STAFF_ROLE_KEYWORDS.map(escapeRegExp).join('|')})`
const LATIN_ALIAS = `(?:\\s*[A-Za-z][A-Za-z0-9 .&'/-]*)?`
const BUILT_IN_STAFF_PATTERN = new RegExp(
  `^\\s*[\\[（(【]?\\s*${KEYWORD_GROUP}(?:\\s*[/、&+,，·・和]?\\s*${KEYWORD_GROUP})*${LATIN_ALIAS}\\s*[\\]）)】]?\\s*[:：]\\s*\\S`,
  'i',
)
const STAFF_BY_PREFIX = /^\s*(?:produced|written|composed|arranged|mixed|mastered|recorded|performed)\s+by\s+\S/i
const SPACED_STAFF_REGEX = new RegExp(`^\\s*${KEYWORD_GROUP}(?:\\s*[/、&+,，·・和]\\s*${KEYWORD_GROUP})*\\s+\\S`, 'i')
const COLON_SHAPED_REGEX = /^[^:：，。！？；…!?]{1,60}[:：]\s*\S/
const FILLER_REGEX = /^[^\p{L}\p{N}]+$/u
const HEADER_LINE_PATTERN = /\s[-–—]\s/

/** Removes timing tags while keeping line text; Netease JSON lyric rows contribute their `c[].tx` text. */
function extractCheckableLines(input: string | readonly string[]): string[] {
  const rawLines = typeof input === 'string'
    ? input.replace(/^\uFEFF/, '').split(/\r?\n/)
    : input.slice()
  const lines: string[] = []

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed) as { c?: unknown }
        if (Array.isArray(parsed.c)) {
          const text = parsed.c
            .map((entry) => (entry && typeof (entry as { tx?: unknown }).tx === 'string' ? (entry as { tx: string }).tx : ''))
            .join('')
            .trim()
          if (text) lines.push(text)
          continue
        }
      } catch {
        // Not JSON after all: fall back to the timing-tag stripping below.
      }
    }

    const cleaned = trimmed.replace(LRC_TAG_PATTERN, '').replace(WORD_TIMING_TAG_PATTERN, '').trim()
    if (cleaned && !JSON_LINE_PATTERN.test(cleaned)) lines.push(cleaned)
  }

  return lines
}

function normalizedNoticeForms(line: string): { compact: string; spaced: string } {
  return {
    compact: line.replace(NOTICE_IGNORED_CHARS_PATTERN, ''),
    spaced: line.replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim().toLowerCase(),
  }
}

function isNoticeLine(line: string): boolean {
  const { compact, spaced } = normalizedNoticeForms(line)
  if (compact && CHINESE_NOTICE_LINE.test(compact)) return true
  return Boolean(spaced) && ENGLISH_NOTICE_LINES.some((pattern) => pattern.test(spaced))
}

function isNoticeCompanionLine(line: string): boolean {
  if (BUILT_IN_STAFF_PATTERN.test(line) || STAFF_BY_PREFIX.test(line)) return true
  if (SPACED_STAFF_REGEX.test(line)) return true
  if (COLON_SHAPED_REGEX.test(line)) return true
  if (line.length <= 8 && FILLER_REGEX.test(line)) return true
  return HEADER_LINE_PATTERN.test(line)
}

/**
 * Returns the pure-music notice when the lyric payload is nothing but a notice plus credits/title/placeholder lines.
 * Any line that looks like real lyrics makes this return null (absence of a notice is never "pure music").
 */
export function detectExplicitInstrumentalMarker(input: string | readonly string[]): string | null {
  const lines = extractCheckableLines(input)
  let marker: string | null = null

  for (const line of lines) {
    if (isNoticeLine(line)) {
      marker ??= line
      continue
    }
    if (!isNoticeCompanionLine(line)) return null
  }

  return marker
}

export function isPureMusicLyricText(text?: string | null): boolean {
  return typeof text === 'string' && detectExplicitInstrumentalMarker(text) !== null
}

export interface TimedLyricCheckOptions {
  /** Track duration in milliseconds; 0/undefined skips the upper bound. */
  durationMs?: number
  /** Allowed overrun past the track duration. Default 1500ms. */
  toleranceMs?: number
}

export function normalizeToleranceMs(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : DEFAULT_TIMING_TOLERANCE_MS
}

/** True for a non-empty line with finite timing inside [0, duration + tolerance] (upper bound only when duration is known). */
export function isTimedNonEmptyLyric(
  line: Pick<Line, 'fullText' | 'startTime' | 'endTime'> & { words?: ReadonlyArray<{ text?: string }> },
  options: TimedLyricCheckOptions = {},
): boolean {
  if (!line || typeof line.fullText !== 'string' || !line.fullText.trim()) return false
  if (!Number.isFinite(line.startTime) || !Number.isFinite(line.endTime)) return false
  if (line.startTime < 0 || line.endTime < line.startTime) return false
  // Parser-generated Folia interludes ("......" built from six '.' words) are not sung lyrics.
  if (
    line.fullText === '......'
    && Array.isArray(line.words)
    && line.words.length > 0
    && line.words.every((word) => word && word.text === '.')
  ) {
    return false
  }

  const duration = options.durationMs
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
    // Line times are seconds; the duration window is milliseconds.
    if (line.startTime * 1000 > duration + normalizeToleranceMs(options.toleranceMs)) return false
  }
  return true
}

export function hasTimedLyrics(lines: readonly Line[], options: TimedLyricCheckOptions = {}): boolean {
  return lines.some((line) => isTimedNonEmptyLyric(line, options))
}

/**
 * Throws InstrumentalError when the lyric payload explicitly says pure music, or when no timed non-empty lyric
 * falls within tolerance of the track duration. Song title/album metadata is never consulted for this decision.
 */
export function assertLyricallyRenderable(
  document: Pick<LyricDocument, 'lines' | 'source' | 'songId' | 'explicitInstrumentalMarker'>,
  options: TimedLyricCheckOptions = {},
): void {
  const identity = { source: document.source, songId: document.songId }

  if (document.explicitInstrumentalMarker) {
    throw new InstrumentalError(
      'explicit-marker',
      `Track is marked as pure music / instrumental: ${document.explicitInstrumentalMarker}`,
      { ...identity, marker: document.explicitInstrumentalMarker },
    )
  }

  if (!hasTimedLyrics(document.lines, options)) {
    const tolerance = normalizeToleranceMs(options.toleranceMs)
    const duration = options.durationMs
    const window = typeof duration === 'number' && Number.isFinite(duration) && duration > 0
      ? ` within ${tolerance}ms of the ${Math.round(duration)}ms track duration`
      : ` (duration unknown, tolerance ${tolerance}ms)`
    throw new InstrumentalError(
      'no-timed-lyrics',
      `No timed, non-empty lyric lines were found${window}`,
      identity,
    )
  }
}
