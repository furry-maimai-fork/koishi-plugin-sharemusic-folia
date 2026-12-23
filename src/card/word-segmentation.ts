/**
 * Card-side port of Folia upstream src/utils/lyrics/wordSegmentation.ts.
 * Honors saved wordSegments / baked autoWordSegments, otherwise Intl.Segmenter word segmentation
 * (which handles both Chinese and English). Durations come from the real per-word lyric timestamps.
 */

export interface UpstreamWordSegment { segment: string; index: number; isWordLike: boolean }
export interface TimedWordLike { text: string; startTime: number; endTime: number }
export interface CardWordTiming { text: string; durationMs: number }

const PUNCTUATION_ONLY = /^[\s\p{P}\p{S}]+$/u
const isWordLikeText = (text: string) => !PUNCTUATION_ONLY.test(text)

function segmentsFromBoundaries(boundaries: string[]): UpstreamWordSegment[] {
  let cursor = 0
  return boundaries.map(segment => {
    const part = { segment, index: cursor, isWordLike: isWordLikeText(segment) }
    cursor += segment.length
    return part
  })
}

export function segmentTextWords(text: string): UpstreamWordSegment[] {
  if (!text) return []
  const Segmenter = typeof Intl !== 'undefined' ? (Intl as any).Segmenter : undefined
  if (Segmenter) {
    try {
      return Array.from(new Segmenter(undefined, { granularity: 'word' }).segment(text), (part: any) => ({
        segment: part.segment, index: part.index, isWordLike: part.isWordLike ?? isWordLikeText(part.segment),
      }))
    } catch { /* grapheme fallback below */ }
  }
  return Array.from(text).map((segment, index) => ({ segment, index, isWordLike: isWordLikeText(segment) }))
}

const validBoundaries = (text: string, boundaries: unknown): boundaries is string[] =>
  Array.isArray(boundaries) && boundaries.length > 0 && boundaries.every(part => typeof part === 'string') && boundaries.join('') === text

const splitEdgeWhitespace = (boundaries: string[]): string[] => boundaries.flatMap(boundary => {
  const match = /^(\s*)(.*?)(\s*)$/su.exec(boundary)
  const [, lead, core, trail] = match ?? []
  return core ? [lead, core, trail].filter(Boolean) : [boundary].filter(Boolean)
})

export function segmentLyricWords(line: { fullText: string; wordSegments?: string[]; autoWordSegments?: string[] }): UpstreamWordSegment[] {
  if (validBoundaries(line.fullText, line.wordSegments)) return segmentsFromBoundaries(splitEdgeWhitespace(line.wordSegments!))
  if (validBoundaries(line.fullText, line.autoWordSegments)) return segmentsFromBoundaries(line.autoWordSegments!)
  return segmentTextWords(line.fullText)
}

/** Map segmented words back to real timed source words; punctuation-only/whitespace segments are not emitted. */
export function buildCardWordTimings(
  fullText: string, words: readonly TimedWordLike[], wordSegments?: string[], autoWordSegments?: string[],
): CardWordTiming[] {
  const timed = words.map(word => ({ ...word })).filter(word => word && typeof word.text === 'string' && word.text.length > 0
    && Number.isFinite(word.startTime) && Number.isFinite(word.endTime) && word.endTime >= word.startTime)
    .sort((a, b) => a.startTime - b.startTime || b.text.length - a.text.length)
  const spans: Array<{ start: number; end: number; startTime: number; endTime: number }> = []
  let cursor = 0
  for (const word of timed) {
    let index = fullText.indexOf(word.text, cursor)
    if (index < 0) index = fullText.indexOf(word.text)
    if (index < 0) continue
    spans.push({ start: index, end: index + word.text.length, startTime: word.startTime, endTime: word.endTime })
    cursor = index + word.text.length
  }
  if (spans.length === 0) return []
  return segmentLyricWords({ fullText, wordSegments, autoWordSegments }).flatMap(segment => {
    if (!segment.isWordLike) return []
    const start = segment.index, end = segment.index + segment.segment.length
    const hits = spans.filter(span => span.start < end && span.end > start)
    if (!hits.length) return []
    const startTime = Math.min(...hits.map(hit => hit.startTime)), endTime = Math.max(...hits.map(hit => hit.endTime))
    return [{ text: segment.segment, durationMs: Math.max(0, Math.round((endTime - startTime) * 1000)) }]
  })
}
