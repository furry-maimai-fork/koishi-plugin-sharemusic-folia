import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CARD_LAYOUT_DEFAULT,
  CARD_LAYOUT_MUSIC,
  CARD_PLURESPATH,
  CARD_TEMPLATE_PLAYING,
} from './assets'
import { prepareCover, type PreparedCover } from './cover'
import { hue, themeFromPalette } from './theme'
import { buildWordColorRangesFromMatchers, prepareWordColorMatchers } from '../theme/wordColoring'
import { buildCardWordTimings, segmentLyricWords } from './word-segmentation'
import type { LyricsInput, SongCardInput, SongCardViewModel } from './types'

const MAX_COVER_BYTES = 6 * 1024 * 1024
const INSTRUMENTAL_RE = /^(?:此歌曲为)?(?:没有填词的)?纯音乐(?:[，,、\s]*(?:请(?:您)?欣赏|无歌词|敬请欣赏|暂无歌词))?[!！。.\s]*$|^(?:pure\s*music|instrumental)(?:[,\s]*(?:please\s*enjoy|no\s*lyrics))?[!.。\s]*$/i
const NO_LYRICS_RE = /^(?:该歌曲)?(?:暂无|没有|无)歌词[!！。.\s]*$|^no\s*lyrics(?:\s*available)?[!.。\s]*$/i

function escapeLyricHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!))
}

function safeKeywordColor(color: string): string | null {
  const value = color.trim()
  return /^#[0-9a-f]{3,8}$/i.test(value) || /^(?:rgb|rgba|hsl|hsla)\([\d\s.,%\/+-]+\)$/i.test(value) ? value : null
}

/** Paint only cloud-provided keyword ranges; all other characters stay escaped plain text. */
export function renderColoredLyricLines(lyrics: readonly string[], wordColors: SongCardInput['wordColors']): Record<string, string> {
  const matchers = prepareWordColorMatchers(wordColors as any, true)
  return Object.fromEntries(lyrics.map(line => {
    const ranges = buildWordColorRangesFromMatchers(line, matchers)
    if (!ranges.length) return [line, escapeLyricHtml(line)]
    let html = ''
    let cursor = 0
    for (const range of ranges) {
      if (range.startOffset < cursor) continue
      html += escapeLyricHtml(line.slice(cursor, range.startOffset))
      const safe = safeKeywordColor(range.color)
      const segment = escapeLyricHtml(line.slice(range.startOffset, range.endOffset))
      html += safe ? `<span class="lyric-keyword-color" style="color:${safe};text-shadow:0 0 12px ${safe}66">${segment}</span>` : segment
      cursor = range.endOffset
    }
    return [line, html + escapeLyricHtml(line.slice(cursor))]
  }))
}

function formatCardTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return ''
  const total = Math.round(seconds * 100)
  const minutes = Math.floor(total / 6000)
  const secs = Math.floor(total / 100) % 60
  return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(total % 100).padStart(2, '0')}`
}

const PLATFORM_ICONS = new Map<string, string>([
  ['qq', 'image/platform/qq.svg'],
  ['netease', 'image/common/folia.svg'],
  ['kugou', 'image/platform/kugou.png'],
  ['kugou_concept', 'image/platform/kugou_concept.png'],
  ['kuwo', 'image/platform/kuwo.svg'],
  ['migu', 'image/platform/migu.png'],
  ['bodian', 'image/platform/bodian.svg'],
  ['5sing', 'image/platform/5sing.png'],
  ['bilibili', 'image/platform/bilibili.jpg'],
])

const PLATFORM_NAMES = new Map<string, string>([
  ['qq', 'QQ 音乐'],
  ['netease', '本地音乐'],
  ['kugou', '酷狗'],
  ['kugou_concept', '酷狗概念版'],
  ['kuwo', '酷我'],
  ['migu', '咪咕'],
  ['bodian', '波点'],
  ['5sing', '原创音乐基地'],
  ['bilibili', '哔哩哔哩'],
])

const DEFAULT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  qq: ['qq', 'QQ'],
  netease: ['本地音乐', 'netease', '本机音乐服务'],
  kugou: ['kugou', '酷狗'],
  kugou_concept: ['kugou_concept', '酷狗概念版', '概念版'],
  kuwo: ['kuwo', '酷我'],
  migu: ['migu', '咪咕'],
  bodian: ['bodian', '波点'],
}

export const musicPlatformIcon = (platform: string): string => PLATFORM_ICONS.get(platform) || ''
export const musicPlatformName = (platform: string): string => PLATFORM_NAMES.get(platform) || platform || ''

/** Upstream models/musicDuration.js parseDuration (seconds by default). */
export function parseDuration(value: unknown, unit: 's' | 'ms' = 's'): number | undefined {
  if (unit !== 's' && unit !== 'ms') throw new Error('duration unit only supports s or ms')
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  const text = String(value).trim()
  let seconds: number
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    seconds = Number(text) / (unit === 'ms' ? 1000 : 1)
  } else if (/^\d+:[0-5]\d(?::[0-5]\d)?$/.test(text)) {
    seconds = text.split(':').reduce((total, part) => total * 60 + Number(part), 0)
  } else {
    const parts = text.match(/^(?:(\d+)时)?(?:(\d+)分)?(?:(\d+(?:\.\d+)?)秒)?$/)
    if (!parts || !parts.slice(1).some(part => part !== undefined)) return undefined
    seconds = Number(parts[1] || 0) * 3600 + Number(parts[2] || 0) * 60 + Number(parts[3] || 0)
  }
  seconds = Math.floor(seconds)
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined
}

/** Upstream formatDuration. Empty string means "omit timeline" in the card. */
export function formatDuration(value: unknown): string {
  const seconds = parseDuration(value)
  if (seconds === undefined) return ''
  const minutes = Math.floor(seconds / 60)
  const tail = String(seconds % 60).padStart(2, '0')
  return minutes < 60
    ? `${minutes}:${tail}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${tail}`
}

/** Upstream playerMaterialIndex picks one of eleven original optical material sets from the cover hue. */
export function playerMaterialIndex(color: string): number {
  const channels = (color.match(/[a-f\d]{2}/gi) || []).map(channel => parseInt(channel, 16))
  if (!channels.length) return 10
  if (Math.max(...channels) - Math.min(...channels) < 24) return 10
  const angle = hue(channels)
  return [30.5, 60.5, 90.5, 150.5, 180.5, 210.5, 240.5, 270.5, 330.5, 360].findIndex(limit => angle < limit)
}

/** Upstream parseLyrics: plain lines are kept; LRC tags are stripped while text is preserved. */
export function parseLyrics(lyrics: LyricsInput | unknown): string[] {
  if (lyrics && typeof lyrics === 'object' && !Array.isArray(lyrics)) {
    const record = lyrics as Record<string, unknown>
    const nested = record.lrc as Record<string, unknown> | undefined
    const yrc = record.yrc as Record<string, unknown> | undefined
    lyrics = record.lyric ?? nested?.lyric ?? record.decodeContent ?? record.lyrics ?? record.lines ?? yrc?.lyric
  }
  const lines: unknown[] = Array.isArray(lyrics)
    ? (lyrics as unknown[]).map(line => typeof line === 'string' ? line : ((line as { text?: unknown; content?: unknown } | null)?.text ?? (line as { content?: unknown } | null)?.content ?? ''))
    : typeof lyrics === 'string'
      ? lyrics.slice(0, 256 * 1024)
        .replace(/\\n/g, '\n')
        .replace(/\[(?:ti|ar|al|by|offset|re|ve|length):[^\]]*\]/gi, '')
        .replace(/([^\]\r\n])(?=\[(?:\d+:\d+(?:[.:]\d+)?|\d+,\d+)\])/g, '$1\n')
        .split(/\r?\n/)
      : []
  return lines.slice(0, 1000)
    .filter((line): line is string => typeof line === 'string' && !/^\s*\[(?:ti|ar|al|by|offset|re|ve|length):/i.test(line))
    .map(line => line.replace(/\[\d+:\d+(?:[.:]\d+)?\]|\[\d+,\d+\]|\(\d+,\d+,\d+\)|<\d+:\d+(?:[.:]\d+)?>/g, '').trim())
    .filter(line => line && !/^https?:\/\//i.test(line))
}

/** Upstream lyric credit extraction (keeps the original pill roles). */
export function extractLyricCredits(lines: readonly string[]): { credits: string; creditItems: Array<{ role: string; value: string }>; lyrics: string[] } {
  const creditOrder = ['词', '曲', '编曲', '制作人']
  const creditMap = new Map<string, string>()
  const rest: string[] = []
  const roleAlias: Record<string, string> = {
    词: '词', 作词: '词', 填词: '词', Lyricist: '词',
    曲: '曲', 作曲: '曲', Composer: '曲',
    编曲: '编曲', Arranger: '编曲',
    制作人: '制作人', 制作: '制作人', Producer: '制作人',
  }
  const creditPattern = /^(作词|填词|词|作曲|曲|编曲|制作人|制作|词\s*[/／&、]\s*曲|词曲|Lyricist|Composer|Arranger|Producer)\s*[:：]\s*(.+)$/i
  let scanningHeader = true
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (scanningHeader && i < 14) {
      if (line === '以下歌词翻译由文曲大模型提供') continue
      const match = line.match(creditPattern)
      if (match) {
        const rawRole = match[1].replace(/\s+/g, '')
        const value = match[2].trim()
        if (value) {
          if (/^词(?:[/／&、]?曲)$/.test(rawRole)) {
            if (!creditMap.has('词')) creditMap.set('词', value)
            if (!creditMap.has('曲')) creditMap.set('曲', value)
          } else {
            const key = roleAlias[rawRole] || roleAlias[rawRole[0].toUpperCase() + rawRole.slice(1).toLowerCase()]
            if (key && !creditMap.has(key)) creditMap.set(key, value)
          }
        }
        continue
      }
      if (/^(?:演唱|歌手|原唱|监制|混音|母带|录音|和声|吉他|贝斯|鼓|钢琴|弦乐|OP|SP)\s*[:：]/i.test(line)) continue
      if (creditMap.size > 0) scanningHeader = false
    }
    rest.push(line)
  }
  const creditItems: Array<{ role: string; value: string }> = []
  const lyricist = creditMap.get('词')
  const composer = creditMap.get('曲')
  for (const role of creditOrder) {
    if (!creditMap.has(role)) continue
    if (role === '词' && lyricist && lyricist === composer) {
      creditItems.push({ role: '词/曲', value: lyricist })
      continue
    }
    if (role === '曲' && lyricist && lyricist === composer) continue
    creditItems.push({ role, value: creditMap.get(role) as string })
  }
  const credits = creditItems.map(item => `${item.role} ${item.value}`).join(' · ')
  return { credits, creditItems, lyrics: rest }
}

export const visualUnits = (text: string): number => {
  let units = 0
  for (const ch of String(text || '')) units += ch.charCodeAt(0) <= 0x7f ? 0.56 : 1
  return units
}

/** Upstream stanza grouping (also detects repeated choruses as stanza starts). */
export function groupLyricStanzas(lines: readonly string[]): string[][] {
  if (!lines.length) return []
  const breaks = new Set<number>([0])
  for (let i = 6; i < lines.length - 1; i++) {
    if (lines[i].length < 4) continue
    for (let j = 0; j <= i - 6; j++) {
      if (lines[j] !== lines[i] || lines[j + 1] !== lines[i + 1]) continue
      const isContinuation = (j > 0 && lines[i - 1] === lines[j - 1]) ||
        (j > 1 && lines[i - 2] === lines[j - 2])
      if (!isContinuation) {
        breaks.add(j)
        breaks.add(i)
      }
      break
    }
  }
  for (let i = 6; i < lines.length - 1; i++) {
    for (let j = 0; j <= i - 6; j++) {
      if (breaks.has(j) && lines[j] === lines[i] && lines[j + 1] === lines[i + 1]) {
        breaks.add(i)
        break
      }
    }
  }
  const rawIndices = [...breaks].sort((a, b) => a - b)
  const indices = [0]
  for (let k = 1; k < rawIndices.length; k++) {
    const pos = rawIndices[k]
    if (pos - indices[indices.length - 1] >= 4 && lines.length - pos >= 4) indices.push(pos)
  }
  const stanzas: string[][] = []
  for (let k = 0; k < indices.length; k++) {
    const chunk = lines.slice(indices[k], indices[k + 1] ?? lines.length)
    if (chunk.length <= 10) {
      if (indices.length === 1 && chunk.length >= 7) {
        const mid = Math.ceil(chunk.length / 2)
        stanzas.push(chunk.slice(0, mid), chunk.slice(mid))
      } else {
        stanzas.push(chunk)
      }
      continue
    }
    const target = chunk.length % 8 === 0 ? 8 : chunk.length % 4 === 0 ? 4 : 6
    const groups = Math.max(2, Math.round(chunk.length / target))
    const size = chunk.length / groups
    for (let s = 0; s < groups; s++) {
      stanzas.push(chunk.slice(Math.round(s * size), Math.round((s + 1) * size)))
    }
  }
  return stanzas
}

/** Upstream two-column balance heuristic for full-song lyric sheets. */
export function balanceStanzaColumns(stanzas: readonly string[][], colUnits = 20): [string[][], string[][]] {
  if (stanzas.length <= 1) return [stanzas.map(part => [...part]), []]
  const gap = 0.36
  const rows = stanzas.map(part => part.map(line => Math.max(1, Math.ceil(visualUnits(line) / colUnits))))
  const total = rows.flat().reduce((sum, height) => sum + height, gap * stanzas.length)
  let left = 0
  let best = Infinity
  let split = 1
  let offset = 0
  for (const [i, part] of rows.entries()) {
    for (let j = 0; j < part.length; j++) {
      if ((j === 0 && i > 0) || (j >= 2 && part.length - j >= 2)) {
        const score = Math.abs(total - 2 * left - (j ? gap : 0)) + (j ? 1 : 0)
        if (score < best) {
          best = score
          split = i
          offset = j
        }
      }
      left += part[j]
    }
    left += gap
  }
  const first = stanzas.slice(0, split).map(part => [...part])
  const second = stanzas.slice(split).map(part => [...part])
  if (offset) {
    const moved = second[0].splice(0, offset)
    first.push(moved)
  }
  return [first, second]
}

interface NormalizedSong {
  title: string
  artist: string
  album: string
  duration: unknown
  source: string
  lyrics: unknown
}

const nonEmpty = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

/** Normalize upstream known source ids and their baked-in aliases (e.g. QQ, 本机音乐服务). */
export function resolvePlatformSource(value: string): string {
  if (PLATFORM_ICONS.has(value)) return value
  const alias = Object.entries(DEFAULT_ALIASES).find(([, names]) => names.includes(value))
  if (alias) return alias[0]
  const lower = value.toLowerCase()
  return PLATFORM_ICONS.has(lower) ? lower : value
}

function normalizeSongInput(song: SongCardInput): NormalizedSong {
  let artistValue = song.artist
  if (!artistValue || (Array.isArray(artistValue) && artistValue.length === 0) || (typeof artistValue === 'string' && !artistValue.trim())) {
    artistValue = song.singers
  }
  if (!artistValue || (Array.isArray(artistValue) && artistValue.length === 0)) artistValue = song.singer
  const artist = Array.isArray(artistValue)
    ? artistValue.map(String).filter(Boolean).join('/')
    : nonEmpty(artistValue)
  let duration: unknown = song.duration
  if (typeof song.durationMs === 'number' && Number.isFinite(song.durationMs) && song.durationMs > 0) {
    duration = Math.floor(song.durationMs / 1000)
  }
  if (nonEmpty(song.durationText)) duration = song.durationText
  return {
    title: nonEmpty(song.title) || nonEmpty(song.name) || '未知歌曲',
    artist: artist || '未知歌手',
    album: nonEmpty(song.album),
    duration,
    source: nonEmpty(song.source) || nonEmpty(song.service),
    lyrics: song.lyrics || song.meta?.lyrics,
  }
}

let cachedBranding: SongCardViewModel['branding'] | undefined
export function getBranding(): SongCardViewModel['branding'] {
  if (cachedBranding) return cachedBranding
  let plugin = 'ShareMusic'
  let version = ''
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { name?: string; version?: string }
    plugin = pkg.name || plugin
    version = (pkg.version || '').replace(/^[vV]+/, '')
  } catch { /* deterministic fallback if package metadata is absent */ }
  cachedBranding = { plugin, version, host: 'Koishi', hostVersion: '', hostIcon: 'image/common/koishi.png', isYunzai: false, author: 'maimai', authorAvatar: 'image/common/author-maimai.png' }
  return cachedBranding
}

/**
 * Standalone equivalent of upstream musicNowPlaying.songCardData().
 * No network or Koishi context is consulted; cover bytes and lyrics come from the caller.
 */
export async function buildSongCardData(input: SongCardInput): Promise<SongCardViewModel> {
  if (!input || typeof input !== 'object') throw new TypeError('renderSongCard input must be a song metadata object')
  const normalized = normalizeSongInput(input)
  const cover: PreparedCover = prepareCover(input.cover)
  const source = resolvePlatformSource(nonEmpty(input.platform) || normalized.source || 'qq')

  let rawLyrics = parseLyrics(normalized.lyrics)
  if (rawLyrics[0] === normalized.title) rawLyrics.shift()
  if (rawLyrics[0] === normalized.artist) rawLyrics.shift()
  if (rawLyrics[0] === `${normalized.title} - ${normalized.artist}` || (normalized.artist && rawLyrics[0]?.endsWith(` - ${normalized.artist}`))) rawLyrics.shift()

  const { credits: lyricCredits, creditItems, lyrics: rawBody } = extractLyricCredits(rawLyrics)
  const isInstrumental = rawBody.length > 0 && rawBody.length <= 2 && rawBody.every(line => INSTRUMENTAL_RE.test(line))
  const isNoLyrics = !isInstrumental && rawBody.length > 0 && rawBody.length <= 2 && rawBody.every(line => NO_LYRICS_RE.test(line))
  const lyrics = (isInstrumental || isNoLyrics) ? [] : rawBody
  const timedQueues = new Map<string, Array<NonNullable<SongCardInput['timedLyrics']>[number]>>()
  for (const timed of input.timedLyrics ?? []) {
    if (!timed || typeof timed.text !== 'string') continue
    const queue = timedQueues.get(timed.text) ?? []
    queue.push({ ...timed, translation: typeof timed.translation === 'string' && timed.translation.trim() ? timed.translation.trim() : undefined })
    timedQueues.set(timed.text, queue)
  }
  const lyricLineHtml = renderColoredLyricLines(lyrics, input.wordColors)
  const translationColorMap = new Map<string, string>()
  for (const timed of input.timedLyrics ?? []) if (timed?.translation) translationColorMap.set(timed.translation.trim(), timed.translation.trim())
  const coloredTranslations = renderColoredLyricLines([...translationColorMap.values()], input.wordColors)
  const lyricRows = Object.fromEntries(lyrics.map(line => {
    const timed = timedQueues.get(line)?.shift()
    const translation = timed?.translation
    const rawSegments = input.wordByWord && timed?.words?.length
      ? segmentLyricWords({ fullText: line, wordSegments: timed.wordSegments, autoWordSegments: timed.autoWordSegments }) : []
    const wordTimings = input.wordByWord && timed?.words?.length
      ? buildCardWordTimings(line, timed.words, timed.wordSegments, timed.autoWordSegments) : []
    // Each word is a centered column: the word itself above and its raw millisecond duration
    // directly underneath. There is no separate duplicate word row and no "ms" suffix.
    let mainHtml = lyricLineHtml[line] ?? escapeLyricHtml(line)
    if (rawSegments.length && wordTimings.length) {
      const tokens: Array<{ text: string; durationMs: number }> = []
      let pendingPrefix = '', wordIndex = 0
      for (const part of rawSegments) {
        if (part.isWordLike) {
          const timing = wordTimings[wordIndex++]
          if (!timing) continue
          tokens.push({ text: pendingPrefix + part.segment, durationMs: timing.durationMs })
          pendingPrefix = ''
        } else if (/^\s+$/u.test(part.segment)) {
          pendingPrefix = ''
        } else if (tokens.length) {
          // Punctuation stays glued to the word before it instead of becoming its own column.
          tokens[tokens.length - 1].text += part.segment
        } else pendingPrefix += part.segment
      }
      const coloredTokens = renderColoredLyricLines(tokens.map(token => token.text), input.wordColors)
      mainHtml = `<span class="lyric-word-grid">${tokens.map(token => `<span class="lyric-word-token"><span class="lyric-word-text">${coloredTokens[token.text] ?? escapeLyricHtml(token.text)}</span><span class="lyric-word-ms">${token.durationMs}</span></span>`).join('')}</span>`
    }
    return [line, {
      startTime: timed ? formatCardTime(timed.startTime) : '', endTime: timed ? formatCardTime(timed.endTime) : '',
      mainHtml, translationHtml: translation ? (coloredTranslations[translation] ?? escapeLyricHtml(translation)) : null,
      segments: wordTimings,
    }]
  }))
  const hasLyrics = lyrics.length > 0 || isInstrumental
  const lyricStanzas = isInstrumental ? [] : groupLyricStanzas(lyrics)
  const singleColRows = lyrics.reduce((rows, line) => rows + Math.max(1, Math.ceil(visualUnits(line) / 28)), 0)
  const wideLineRatio = lyrics.length ? lyrics.filter(line => visualUnits(line) > 21).length / lyrics.length : 0
  const lyricMode: SongCardViewModel['lyricMode'] = isInstrumental
    ? 'instrumental'
    : !lyrics.length
      ? 'none'
      : singleColRows <= 14
        ? 'short'
        : (singleColRows <= 26 || lyricStanzas.length <= 1 || wideLineRatio >= 0.35)
          ? 'single'
          : lyrics.length > 56 ? 'dense' : 'full'
  const lyricSheet = lyricMode === 'single' || lyricMode === 'full' || lyricMode === 'dense'
  const lyricColumns = (lyricMode === 'full' || lyricMode === 'dense')
    ? balanceStanzaColumns(lyricStanzas, lyricMode === 'dense' ? 26 : 24)
    : []

  const durationText = formatDuration(normalized.duration)
  const titleUnits = visualUnits(normalized.title)
  const artistUnits = visualUnits(normalized.artist)
  const albumUnits = visualUnits(normalized.album)
  const titleSizeClass = titleUnits > 22 ? 'title-xlong' : titleUnits > 12 ? 'title-long' : ''
  const artistSizeClass = artistUnits > 22 ? 'artist-long' : ''
  const compactMeta = titleUnits <= 11 && artistUnits <= 14 && albumUnits <= 14
  const headerMetaLabel = durationText ? '时长' : isInstrumental ? '类型' : lyrics.length ? '歌词' : '状态'
  const headerMetaValue = durationText || (isInstrumental ? '纯音乐' : lyrics.length ? `${lyrics.length} 行` : '点播成功')

  // Fixed plugin palette: do not derive lyric ink / card colors from cover pixels. Keyword colors
  // come only from our cloud-theme wordColors integration.
  const theme = themeFromPalette()
  const materialIndex = 10
  const suffix = String(materialIndex).padStart(2, '0')
  const rawSourceTag = nonEmpty(input.sourceTag) || DEFAULT_ALIASES[source]?.[0] || source || '音乐'
  const platformLabel = musicPlatformName(source)
  const sourceTag = (/^[a-z0-9_\s-]+$/i.test(rawSourceTag) && (rawSourceTag.includes('_') || rawSourceTag.length > 7) && platformLabel && platformLabel !== source)
    ? platformLabel
    : (/^qq$/i.test(rawSourceTag) ? 'QQ' : rawSourceTag)
  const sourceTagUnits = visualUnits(sourceTag)
  const sourceTagClass = sourceTagUnits > 5 ? 'player-source-multiline' : sourceTagUnits > 4 ? 'player-source-compact' : ''

  return {
    tplFile: CARD_TEMPLATE_PLAYING,
    pluResPath: CARD_PLURESPATH,
    saveId: 'playing',
    imgType: 'png',
    omitBackground: true,
    defaultLayout: CARD_LAYOUT_DEFAULT,
    musicLayout: CARD_LAYOUT_MUSIC,
    branding: getBranding(),
    backgroundFile: '',
    pageClass: `now-playing${cover.kind === 'embedded' ? ' has-cover' : ''}${hasLyrics ? ' with-lyrics' : ''}${lyricSheet ? ' lyrics-sheet' : ''}${lyricMode === 'single' ? ' lyrics-single' : ''}${lyricMode === 'dense' ? ' lyrics-dense' : ''}`,
    pageTitle: '已选歌曲',
    subtitle: platformLabel || '音乐',
    sourceTag,
    sourceTagClass,
    headerIcon: musicPlatformIcon(source) || 'image/common/plugin.svg',
    headerMetaLabel,
    headerMetaValue,
    source,
    song: {
      title: normalized.title,
      artist: normalized.artist,
      album: normalized.album,
      duration: durationText,
      titleSizeClass,
      artistSizeClass,
      compactMeta,
    },
    cover: cover.dataUrl,
    coverKind: cover.kind,
    vip: input.vip === true,
    backgroundImage: cover.dataUrl,
    theme,
    material: {
      index: materialIndex,
      frame: `image/player/img_0${suffix}.png`,
      sleeve: `image/player/img_1${suffix}.png`,
      // Upstream points at image/player/img_01.png, but that file is absent from the original
      // commit (7b33ca7); keep the optional template slot empty instead of drawing a replacement.
      iridescence: '',
      sheen: 'image/player/img_vid.png',
      hubRing: 'image/player/img_end.png',
    },
    lyrics,
    lyricLineHtml,
    lyricRows,
    lyricWordByWord: Boolean(input.wordByWord),
    lyricTimingLabel: input.wordByWord ? '逐字歌词' : '整行歌词',
    themeHit: Boolean(input.themeHit),
    themeStatusLabel: input.themeHit ? `主题命中${input.themeName ? ` · ${input.themeName}` : ''}` : '主题未命中',
    lyricStanzas,
    lyricColumns,
    lyricMode,
    lyricCredits,
    creditItems,
    isInstrumental,
    lyricSheet,
    hasLyrics,
    pageGotoParams: { waitUntil: 'load' },
  }
}

export { MAX_COVER_BYTES }
