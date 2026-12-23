/** Typed errors for the anonymous music layer; callers can branch on `code` / `reason` without matching messages. */

import type { MusicSource } from './types'

export type MusicErrorCode =
  | 'invalid-input'
  | 'timeout'
  | 'aborted'
  | 'network'
  | 'http'
  | 'bad-response'
  | 'api'
  | 'not-found'
  | 'audio-unavailable'
  | 'cover-unavailable'
  | 'instrumental'

export interface MusicErrorDetails {
  cause?: unknown
  source?: MusicSource
  songId?: string
  httpStatus?: number
  upstreamCode?: number | string
}

export class MusicError extends Error {
  readonly code: MusicErrorCode
  readonly source?: MusicSource
  readonly songId?: string
  readonly httpStatus?: number
  readonly upstreamCode?: number | string

  constructor(code: MusicErrorCode, message: string, details: MusicErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause })
    this.name = 'MusicError'
    this.code = code
    if (details.source !== undefined) this.source = details.source
    if (details.songId !== undefined) this.songId = details.songId
    if (details.httpStatus !== undefined) this.httpStatus = details.httpStatus
    if (details.upstreamCode !== undefined) this.upstreamCode = details.upstreamCode
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export type InstrumentalReason = 'explicit-marker' | 'no-timed-lyrics'

/** The track is instrumental / pure music, or has no timed non-empty lyric to render. */
export class InstrumentalError extends MusicError {
  readonly reason: InstrumentalReason
  /** The pure-music notice or provider flag, when `reason` is `explicit-marker`. */
  readonly marker?: string

  constructor(reason: InstrumentalReason, message: string, details: MusicErrorDetails & { marker?: string } = {}) {
    super('instrumental', message, details)
    this.name = 'InstrumentalError'
    this.reason = reason
    if (details.marker !== undefined) this.marker = details.marker
  }
}

export class AudioUnavailableError extends MusicError {
  constructor(message: string, details: MusicErrorDetails = {}) {
    super('audio-unavailable', message, details)
    this.name = 'AudioUnavailableError'
  }
}

/** The API returned only a short audition clip instead of the full track (typically invalid/expired login or no VIP privilege). */
export class TrialOnlyError extends AudioUnavailableError {
  readonly trialMs?: number
  readonly durationMs?: number
  readonly trialSeconds?: number
  constructor(message: string, details: MusicErrorDetails & { trialMs?: number; durationMs?: number; trialSeconds?: number } = {}) {
    super(message, details)
    this.name = 'TrialOnlyError'
    this.trialMs = details.trialMs
    this.durationMs = details.durationMs
    this.trialSeconds = details.trialSeconds
  }
}

export class CoverUnavailableError extends MusicError {
  constructor(message: string, details: MusicErrorDetails = {}) {
    super('cover-unavailable', message, details)
    this.name = 'CoverUnavailableError'
  }
}

export class SongNotFoundError extends MusicError {
  constructor(message: string, details: MusicErrorDetails = {}) {
    super('not-found', message, details)
    this.name = 'SongNotFoundError'
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
