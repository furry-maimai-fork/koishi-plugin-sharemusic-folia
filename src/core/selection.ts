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

export function playCommand(flowId: string, version: number, option: number): string {
  if (!Number.isInteger(option) || option < 1) throw new RangeError('option index must be a positive integer')
  return `smplay ${flowId} ${version} ${option}`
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
