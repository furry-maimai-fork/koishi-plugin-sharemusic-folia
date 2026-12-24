/** Pure command-token and real-preview-time choices shared by the Koishi adapter and tests. */

import type { MusicSource } from './types'

export interface LyricLineLike {
  fullText?: string
  startTime: number
  endTime: number
}

export function parseSearchInput(raw: string, defaultSource: MusicSource = 'netease'): { source: MusicSource; keyword: string } {
  return { source: defaultSource, keyword: String(raw ?? '').trim() }
}

export function optionCommand(flowId: string, version: number, option: number): string {
  if (!Number.isInteger(option) || option < 1) throw new RangeError('option index must be a positive integer')
  return `smpick ${flowId} ${version} ${option}`
}

export function confirmCommand(flowId: string, version: number): string {
  return `smconfirm ${flowId} ${version}`
}

export function trialCommand(flowId: string, version: number): string {
  return `smtrial ${flowId} ${version}`
}

/** Button value is an ordinary editable command; replace the example range before sending. */
export function timelineCommand(flowId: string, version: number, example = '00:00-00:60'): string {
  return `smrange ${flowId} ${version} ${example}`
}

export interface TimelineRange { startSec: number; endSec: number; durationSec: number }

/** Parse mm:ss-mm:ss (seconds may be written as 60 at a minute boundary). */
export function parseTimelineRange(raw: unknown): TimelineRange | null {
  const match = /^\s*(\d{1,3}):([0-5]?\d|60)\s*[-–—~至]\s*(\d{1,3}):([0-5]?\d|60)\s*$/u.exec(String(raw ?? ''))
  if (!match) return null
  const startSec = Number(match[1]) * 60 + Number(match[2])
  const endSec = Number(match[3]) * 60 + Number(match[4])
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) return null
  return { startSec, endSec, durationSec: Number((endSec - startSec).toFixed(3)) }
}

export function playCommand(flowId: string, version: number, option: number): string {
  if (!Number.isInteger(option) || option < 1) throw new RangeError('option index must be a positive integer')
  return `smplay ${flowId} ${version} ${option}`
}

export function downloadCommand(flowId: string, version: number, option: number): string {
  if (!Number.isInteger(option) || option < 1) throw new RangeError('option index must be a positive integer')
  return `smdownload ${flowId} ${version} ${option}`
}

export function downloadFileCommand(flowId: string, version: number, option: number, quality: string): string {
  if (!Number.isInteger(option) || option < 1) throw new RangeError('option index must be a positive integer')
  if (!/^[a-z0-9]+$/.test(quality)) throw new RangeError('download quality must be lowercase alphanumeric')
  return `smget ${flowId} ${version} ${option} ${quality}`
}

export function backCommand(flowId: string, version: number): string {
  return `smback ${flowId} ${version}`
}

export function stylePageCommand(flowId: string, version: number, page: number): string {
  if (!Number.isInteger(page) || page < 1) throw new RangeError('style page must be a positive integer')
  return `smstyle ${flowId} ${version} ${page}`
}

/** Strip Folia-generated interlude markers and punctuation-only rows; they are not singable lyrics. */
export function hasRenderableLyricText(line: LyricLineLike): boolean {
  const text = String(line.fullText ?? '').trim()
  if (!text || /^[.。…·\s]+$/u.test(text)) return false
  if (!/[\p{L}\p{N}]/u.test(text)) return false
  return Number.isFinite(line.startTime) && Number.isFinite(line.endTime) && line.endTime > line.startTime
}

export interface PreviewTimeChoice {
  lineIndex: number
  timeSec: number
  lineText: string
  eligibleLineCount: number
}

export interface TrialWindowChoice {
  /** Song-time offset of the first trial frame / audio sample. */
  startSec: number
  /** Active-lyric boundary included inside the trial clip. */
  changeAtSec: number
  lineIndex: number
}

/**
 * Place a short free trial around a real active-lyric change (some lead-in before it, sung
 * progression and a hand-off to the next line after it). Never default to a silent intro.
 */
export function chooseTrialWindow(
  lines: readonly LyricLineLike[], durationSec: number, clipSeconds = 5,
): TrialWindowChoice {
  const duration = Math.max(0, Number(durationSec) || 0)
  const clip = Math.min(Math.max(0.5, Number(clipSeconds) || 5), duration || Number(clipSeconds) || 5)
  // Leave enough lead-in for the short offline dolly (1.5s) to finish before the actual line
  // change; the rest of the clip shows the hand-off and the next lyric.
  const lead = Math.min(2.0, clip * 0.4)
  const candidates: Array<TrialWindowChoice & { score: number }> = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!hasRenderableLyricText(line)) continue
    const boundary = Number(line.startTime)
    if (!Number.isFinite(boundary) || boundary < lead || boundary > duration - 0.35) continue
    if (index === 0) continue
    let prior = index - 1
    while (prior >= 0 && !hasRenderableLyricText(lines[prior])) prior -= 1
    if (prior < 0) continue
    const startSec = Math.max(0, Math.min(duration - clip, boundary - lead))
    if (boundary - startSec < 0.25 || boundary - startSec > clip - 0.35) continue
    const chars = Array.from(String(line.fullText ?? '').trim()).length
    // Prefer substantial lines, slightly favour an early-middle point so the preview shows
    // both the outgoing and incoming phrases quickly.
    const score = Math.min(chars, 14) + Math.min(4, (boundary - startSec) * 2) - Math.abs(boundary / duration - 0.3) * 6
    candidates.push({ startSec: Number(startSec.toFixed(3)), changeAtSec: Number(boundary.toFixed(3)), lineIndex: index, score })
  }
  candidates.sort((a, b) => b.score - a.score || a.changeAtSec - b.changeAtSec)
  const best = candidates[0]
  if (best) return { startSec: best.startSec, changeAtSec: best.changeAtSec, lineIndex: best.lineIndex }
  // Degenerate lyric timing: at least avoid the leading blank portion when possible.
  const first = lines.find(line => hasRenderableLyricText(line))
  const fallback = Math.max(0, Math.min(duration - clip, first ? first.startTime : 0))
  return { startSec: Number(fallback.toFixed(3)), changeAtSec: Number((first?.startTime ?? fallback).toFixed(3)), lineIndex: lines.indexOf(first as any) }
}

/**
 * Pick one real timed lyric line at random and sample its middle.
 * The frame itself is then rendered by the real Folia engine (never a fake poster).
 */
export function choosePreviewTime(lines: readonly LyricLineLike[], random: () => number = Math.random): PreviewTimeChoice {
  const eligible: number[] = []
  for (let index = 0; index < lines.length; index += 1) {
    if (hasRenderableLyricText(lines[index])) eligible.push(index)
  }
  if (!eligible.length) throw new RangeError('NO_RENDERABLE_LYRICS')
  const raw = Number(random())
  const normalized = Number.isFinite(raw) ? Math.min(0.999999999, Math.max(0, raw)) : 0
  const lineIndex = eligible[Math.floor(normalized * eligible.length)]
  const line = lines[lineIndex]
  // Mid-line gives line-timed LRC a visible active line and word-timed styles a genuinely mid-sung frame.
  const timeSec = line.startTime + (line.endTime - line.startTime) * 0.5
  return {
    lineIndex,
    timeSec: Math.max(0, Number(timeSec.toFixed(3))),
    lineText: String(line.fullText ?? '').trim(),
    eligibleLineCount: eligible.length,
  }
}

export function scopeKeyOf(parts: { platform: string; selfId?: string | null; channelId: string; userId: string }): string {
  return [parts.platform, parts.selfId ?? '', parts.channelId, parts.userId].join(':')
}

export function userKeyOf(parts: { platform: string; selfId?: string | null; userId: string }): string {
  return [parts.platform, parts.selfId ?? '', parts.userId].join(':')
}
