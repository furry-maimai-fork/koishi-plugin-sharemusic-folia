/** LRC / enhanced (word-timed) LRC / Netease JSON-line lyric parser producing Folia-compatible Line objects. */

import { detectExplicitInstrumentalMarker } from './instrumental'
import type { Line, LyricDocument, LyricFormat, ParseLrcOptions, Word } from './types'

const TIME_BODY = String.raw`(?:\d{1,3}:\d{2}:\d{2}(?:[.:]\d{1,3})?|\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?)`
const TIME_TAG_SOURCE = String.raw`\[(${TIME_BODY})\]`
const LINE_TIME_TAG_AT_START = new RegExp(String.raw`^\[(${TIME_BODY})\]`)
const METADATA_TAG_AT_START = /^\[([A-Za-z#][A-Za-z0-9_#-]*):([^\]]*)\]/
const ALTERNATE_TRACK_MATCH_WINDOW = 1.0
export const INTERLUDE_FULL_TEXT = '......'

interface DraftWord {
  text: string
  startTime: number
  endTime?: number
}

interface DraftLine {
  words: DraftWord[]
  wordTimed: boolean
  startTime: number
  endTime?: number
  fullText: string
}

export interface TimedTextEntry {
  startTime: number
  text: string
}

const graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null

export function splitLyricGraphemes(text: string): string[] {
  if (!text) return []
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(text), (entry) => entry.segment)
  }
  return Array.from(text)
}

/** Folia's line-synced word timing: CJK by grapheme, other scripts by spaced token, 90% of the line duration. */
export function buildTimedWords(text: string, startTime: number, endTime: number): Word[] {
  const duration = Math.max(endTime - startTime, 0.1)
  const rawTokens = text.split(/\s+/).filter((token) => token)
  const words: Word[] = []
  const tokens: Array<{ text: string; weight: number }> = []
  let totalWeight = 0

  for (const token of rawTokens) {
    if (/[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/.test(token)) {
      for (const char of splitLyricGraphemes(token)) {
        const isPunctuation = /[，。！？、：；"'）]/.test(char)
        const weight = isPunctuation ? 0 : 1
        tokens.push({ text: char, weight })
        totalWeight += weight
      }
    } else {
      const weight = 1 + token.length * 0.15
      tokens.push({ text: token, weight })
      totalWeight += weight
    }
  }

  if (totalWeight === 0) totalWeight = 1

  const activeDuration = duration * 0.9
  const timePerWeight = activeDuration / totalWeight
  let currentWordStart = startTime

  for (const token of tokens) {
    const wordDuration = token.weight * timePerWeight
    const finalDuration = Math.max(wordDuration, 0.05)
    words.push({
      text: token.text,
      startTime: currentWordStart,
      endTime: currentWordStart + finalDuration,
    })
    currentWordStart += token.weight > 0 ? wordDuration : 0.05
  }

  if (words.length > 0) {
    const lastWord = words[words.length - 1]
    if (lastWord.endTime > endTime) {
      const scale = (endTime - startTime) / (lastWord.endTime - startTime)
      for (const word of words) {
        word.startTime = startTime + (word.startTime - startTime) * scale
        word.endTime = startTime + (word.endTime - startTime) * scale
      }
    }
  }

  return words
}

/** Folia's line end estimate: next line start, shortened to a reading-time pace when the next line is far away. */
export function estimateLrcLineEndTime(text: string, startTime: number, nextStartTime: number | undefined): number {
  let duration = nextStartTime !== undefined ? nextStartTime - startTime : 5
  const estimatedReadingTime = text.length * 0.5
  if (duration > estimatedReadingTime + 2 && duration > 5) {
    duration = Math.min(duration, estimatedReadingTime + 2)
  }
  return startTime + duration
}

function parseTimeValue(raw: string): number | null {
  const three = /^(\d{1,3}):(\d{2}):(\d{2})(?:[.:](\d{1,3}))?$/.exec(raw)
  if (three) {
    const hours = Number(three[1])
    const minutes = Number(three[2])
    const seconds = Number(three[3])
    const fraction = three[4] ? Number(`0.${three[4]}`) : 0
    return hours * 3600 + minutes * 60 + seconds + fraction
  }
  const two = /^(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?$/.exec(raw)
  if (two) {
    const minutes = Number(two[1])
    const seconds = Number(two[2])
    const fraction = two[3] ? Number(`0.${two[3]}`) : 0
    return minutes * 60 + seconds + fraction
  }
  return null
}

function consumeMetadataOnlyLine(line: string, metadata: Record<string, string>): boolean {
  let rest = line
  const found: Array<[string, string]> = []
  while (rest.startsWith('[') && !LINE_TIME_TAG_AT_START.test(rest)) {
    const match = METADATA_TAG_AT_START.exec(rest)
    if (!match) return false
    found.push([match[1].toLowerCase(), match[2].trim()])
    rest = rest.slice(match[0].length)
  }
  if (found.length === 0 || rest.trim() !== '') return false
  for (const [key, value] of found) metadata[key] = value
  return true
}

function consumeLeadingTimes(line: string): { times: number[]; rest: string } {
  let rest = line
  const times: number[] = []
  for (;;) {
    const match = LINE_TIME_TAG_AT_START.exec(rest)
    if (!match) break
    const time = parseTimeValue(match[1])
    if (time === null) break
    times.push(time)
    rest = rest.slice(match[0].length)
  }
  return { times, rest }
}

function tryParseNeteaseJsonDraft(line: string): DraftLine | null | undefined {
  if (!line.startsWith('{')) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const record = parsed as { t?: unknown; c?: unknown }
  if (typeof record.t !== 'number' || !Number.isFinite(record.t) || !Array.isArray(record.c)) return undefined

  const text = record.c
    .map((entry) => (entry && typeof (entry as { tx?: unknown }).tx === 'string' ? (entry as { tx: string }).tx : ''))
    .join('')
    .trim()
  if (!text || record.t < 0) return null
  return { words: [], wordTimed: false, startTime: record.t / 1000, fullText: text }
}

function buildAngleWordDraft(body: string, leadingTime: number | undefined): DraftLine | null {
  const regex = new RegExp(String.raw`<(${TIME_BODY})>`, 'g')
  const markers: Array<{ time: number; start: number; end: number }> = []
  for (const match of body.matchAll(regex)) {
    const time = parseTimeValue(match[1])
    if (time === null) continue
    const start = match.index ?? 0
    markers.push({ time, start, end: start + match[0].length })
  }
  if (markers.length === 0) return null

  const prefix = body.slice(0, markers[0].start)
  const words: DraftWord[] = []
  let fullText = ''

  for (let index = 0; index < markers.length; index += 1) {
    const current = markers[index]
    const next = markers[index + 1]
    const segment = body.slice(current.end, next ? next.start : body.length)
    const text = index === 0 ? prefix + segment : segment
    fullText += text
    if (!text.trim()) continue
    words.push({ text, startTime: current.time, endTime: next?.time })
  }

  if (words.length === 0 || !fullText.trim()) return null
  return {
    words,
    wordTimed: true,
    startTime: words[0].startTime,
    endTime: words[words.length - 1].endTime,
    fullText: fullText.trim(),
  }
}

function buildInlineBracketWordDraft(body: string, lineTime: number): DraftLine | null {
  const regex = new RegExp(TIME_TAG_SOURCE, 'g')
  const markers: Array<{ time: number; start: number; end: number }> = []
  for (const match of body.matchAll(regex)) {
    const time = parseTimeValue(match[1])
    if (time === null) continue
    const start = match.index ?? 0
    markers.push({ time, start, end: start + match[0].length })
  }
  if (markers.length === 0) return null

  const words: DraftWord[] = []
  let fullText = ''
  const prefix = body.slice(0, markers[0].start)
  if (prefix.trim()) {
    words.push({ text: prefix, startTime: lineTime, endTime: markers[0].time })
    fullText += prefix
  }
  for (let index = 0; index < markers.length; index += 1) {
    const marker = markers[index]
    const next = markers[index + 1]
    const segment = body.slice(marker.end, next ? next.start : body.length)
    fullText += segment
    if (!segment.trim()) continue
    words.push({ text: segment, startTime: marker.time, endTime: next?.time })
  }

  const trimmed = fullText.trim()
  if (!trimmed || words.length === 0) return null
  return {
    words,
    wordTimed: true,
    startTime: words[0].startTime,
    endTime: words[words.length - 1].endTime,
    fullText: trimmed,
  }
}

/** Reads line-timed alternate text (translation / romanization) into sorted timed entries, skipping empty rows. */
export function parseTimedAlternateEntries(text: string | undefined): TimedTextEntry[] {
  if (typeof text !== 'string' || !text.trim()) return []
  const entries: TimedTextEntry[] = []
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('{')) continue
    const { times, rest } = consumeLeadingTimes(line)
    if (times.length === 0) continue
    const body = rest.trim()
    if (!body) continue
    for (const time of times) entries.push({ startTime: time, text: body })
  }
  return entries.sort((left, right) => left.startTime - right.startTime)
}

function lowerBoundByStartTime(entries: readonly TimedTextEntry[], time: number): number {
  let low = 0
  let high = entries.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (entries[middle].startTime < time) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * Pairs each main line with the closest alternate entry within ±1s; every line and entry is used at most once.
 * Same greedy matching Folia uses, so exact timestamp hits win and translations never leak to neighbours.
 */
export function matchAlternateTexts(
  startTimes: readonly number[],
  entries: readonly TimedTextEntry[],
): Array<string | undefined> {
  const matched: Array<string | undefined> = startTimes.map(() => undefined)
  if (startTimes.length === 0 || entries.length === 0) return matched

  const candidates: Array<{ line: number; entry: number; diff: number }> = []
  startTimes.forEach((startTime, line) => {
    for (
      let entry = lowerBoundByStartTime(entries, startTime - ALTERNATE_TRACK_MATCH_WINDOW);
      entry < entries.length && entries[entry].startTime < startTime + ALTERNATE_TRACK_MATCH_WINDOW;
      entry += 1
    ) {
      const diff = Math.abs(entries[entry].startTime - startTime)
      if (diff < ALTERNATE_TRACK_MATCH_WINDOW) candidates.push({ line, entry, diff })
    }
  })
  candidates.sort((left, right) => left.diff - right.diff || left.line - right.line || left.entry - right.entry)

  const lineTaken = new Array<boolean>(startTimes.length).fill(false)
  const entryTaken = new Array<boolean>(entries.length).fill(false)
  for (const candidate of candidates) {
    if (lineTaken[candidate.line] || entryTaken[candidate.entry]) continue
    lineTaken[candidate.line] = true
    entryTaken[candidate.entry] = true
    matched[candidate.line] = entries[candidate.entry].text
  }
  return matched
}

function createInterlude(start: number, end: number): Line {
  const duration = end - start
  const words: Word[] = []
  const wordDuration = duration / 6
  for (let index = 0; index < 6; index += 1) {
    words.push({
      text: '.',
      startTime: start + index * wordDuration,
      endTime: start + (index + 1) * wordDuration,
    })
  }
  return { startTime: start, endTime: end, fullText: INTERLUDE_FULL_TEXT, words }
}

/** Folia's `......` interludes: before a late first line and across gaps longer than 3 seconds. */
export function attachInterludes(lines: readonly Line[]): Line[] {
  const finalLines: Line[] = []
  if (lines.length > 0 && lines[0].startTime > 3) {
    finalLines.push(createInterlude(0.5, lines[0].startTime - 0.5))
  }
  for (let index = 0; index < lines.length; index += 1) {
    const current = lines[index]
    finalLines.push(current)
    const next = lines[index + 1]
    if (next) {
      const gap = next.startTime - current.endTime
      if (gap > 3) finalLines.push(createInterlude(current.endTime + 0.05, next.startTime - 0.05))
    }
  }
  return finalLines
}

/**
 * Parses standard LRC, enhanced word-timed LRC (`<mm:ss.xx>` or inline `[mm:ss.xx]` after text) and Netease's
 * JSON-line lyric format. Line-level lines get synthesized `words` so every Line matches Folia's shape.
 */
export function parseLrc(input: string, options: ParseLrcOptions = {}): LyricDocument {
  const text = typeof input === 'string' ? input : String(input ?? '')
  const metadata: Record<string, string> = {}
  const drafts: DraftLine[] = []
  let hasNeteaseJson = false
  let hasWordTiming = false

  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    if (line.startsWith('{')) {
      const jsonDraft = tryParseNeteaseJsonDraft(line)
      if (jsonDraft !== undefined) {
        hasNeteaseJson = true
        if (jsonDraft) drafts.push(jsonDraft)
        continue
      }
    }

    if (consumeMetadataOnlyLine(line, metadata)) continue

    const { times, rest } = consumeLeadingTimes(line)
    if (times.length === 0) {
      // Some enhanced LRC writers omit the line timestamp and only emit per-word <mm:ss.xx> tags.
      if (line.startsWith('<')) {
        const angleOnly = buildAngleWordDraft(line, undefined)
        if (angleOnly) {
          hasWordTiming = true
          drafts.push(angleOnly)
        }
      }
      continue
    }

    const angleDraft = rest.includes('<') ? buildAngleWordDraft(rest, times[0]) : null
    if (angleDraft) {
      hasWordTiming = true
      drafts.push(angleDraft)
      continue
    }

    if (new RegExp(TIME_TAG_SOURCE).test(rest)) {
      const inlineDraft = buildInlineBracketWordDraft(rest, times[0])
      if (inlineDraft) {
        hasWordTiming = true
        drafts.push(inlineDraft)
        continue
      }
    }

    const body = rest.trim()
    if (!body) continue
    for (const time of times) drafts.push({ words: [], wordTimed: false, startTime: time, fullText: body })
  }

  drafts.sort((left, right) => left.startTime - right.startTime)
  const startTimes = drafts.map((draft) => draft.startTime)
  const translationEntries = parseTimedAlternateEntries(options.translations)
  const romanizationEntries = parseTimedAlternateEntries(options.romanization)
  const translations = matchAlternateTexts(startTimes, translationEntries)
  const romanizations = matchAlternateTexts(startTimes, romanizationEntries)

  const lines: Line[] = drafts.map((draft, index) => {
    const nextStartTime = drafts[index + 1]?.startTime
    const startTime = draft.startTime
    let endTime: number
    let words: Word[]

    if (draft.wordTimed) {
      endTime = Math.max(draft.endTime ?? nextStartTime ?? startTime + 5, startTime + 0.001)
      words = draft.words.map((word, wordIndex) => {
        const nextWordStart = draft.words[wordIndex + 1]?.startTime
        const fallbackEnd = nextWordStart ?? endTime
        return {
          text: word.text,
          startTime: word.startTime,
          endTime: Math.max(word.endTime ?? fallbackEnd, word.startTime + 0.001),
        }
      })
      if (words.length > 0) endTime = Math.max(endTime, words[words.length - 1].endTime)
    } else {
      endTime = estimateLrcLineEndTime(draft.fullText, startTime, nextStartTime)
      words = buildTimedWords(draft.fullText, startTime, endTime)
    }

    const line: Line = { words, startTime, endTime, fullText: draft.fullText }
    if (translations[index]) line.translation = translations[index]
    if (romanizations[index]) line.romanization = romanizations[index]
    return line
  })

  const includeInterludes = options.includeInterludes !== false
  const finalLines = includeInterludes ? attachInterludes(lines) : lines
  const format: LyricFormat = hasWordTiming ? 'enhanced-lrc' : hasNeteaseJson ? 'netease-json' : 'lrc'

  const document: LyricDocument = {
    lines: finalLines,
    isWordByWord: hasWordTiming,
    format,
  }
  if (options.source) document.source = options.source
  if (options.songId) document.songId = options.songId
  const title = options.title ?? (metadata.ti || undefined)
  const artist = options.artist ?? (metadata.ar || undefined)
  const album = options.album ?? (metadata.al || undefined)
  if (title) document.title = title
  if (artist) document.artist = artist
  if (album) document.album = album
  if (typeof options.durationMs === 'number' && Number.isFinite(options.durationMs) && options.durationMs > 0) {
    document.durationMs = Math.round(options.durationMs)
  }
  if (Object.keys(metadata).length > 0) document.metadata = metadata

  const marker = detectExplicitInstrumentalMarker(text) ?? detectExplicitInstrumentalMarker(finalLines.map((line) => line.fullText))
  if (marker) document.explicitInstrumentalMarker = marker
  return document
}
