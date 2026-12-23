/** Small fetch wrapper with injectable fetch/clock, abort+timeout handling and consistent typed errors. */

import { MusicError, errorMessage } from './errors'
import type {
  FetchInitLike,
  FetchLike,
  FetchResponseLike,
  MusicClock,
} from './types'

export const systemClock: MusicClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** Uses whatever fetch is installed when the call runs, so tests may stub globalThis.fetch too. */
export const defaultFetch: FetchLike = (url, init) => {
  const impl = globalThis.fetch
  if (typeof impl !== 'function') {
    throw new MusicError('network', 'No fetch implementation is available')
  }
  return impl(url, init as RequestInit | undefined) as unknown as Promise<FetchResponseLike>
}

export interface HttpTransportOptions {
  fetch: FetchLike
  clock: MusicClock
  timeoutMs: number
  /** Extra attempts for transient connection/timeout errors (idempotent GET requests only). Default 0 for low-level callers. */
  maxRetries?: number
  /** Base backoff; retries use delay, 2*delay, ... Default 600ms. */
  retryDelayMs?: number
}

export interface RequestOptions {
  signal?: AbortSignal
  timeoutMs?: number
  redirect?: 'follow' | 'manual' | 'error'
}

/** Upgrades http URLs to https; rejects anything that is not an absolute http(s) URL. */
export function toHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!/^https?:\/\//i.test(text)) return undefined
  return text.replace(/^http:\/\//i, 'https://')
}

/** Keeps the URL's protocol (http or https); rejects anything that is not an absolute http(s) URL. */
export function toHttpUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return /^https?:\/\/\S+$/i.test(text) ? text : undefined
}

/** Resolves a Location header against the request URL and keeps only http(s). */
export function resolveHttpLocation(requestUrl: string, location: string): string {
  try {
    const resolved = new URL(location, requestUrl)
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      throw new Error(`unsupported protocol ${resolved.protocol}`)
    }
    return resolved.toString()
  } catch (error) {
    throw new MusicError('bad-response', `Invalid redirect location: ${location}`, { cause: error })
  }
}

function snippet(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 200)
}

export class HttpTransport {
  private readonly fetchImpl: FetchLike
  private readonly clock: MusicClock
  private readonly timeoutMs: number
  private readonly maxRetries: number
  private readonly retryDelayMs: number

  constructor(options: HttpTransportOptions) {
    this.fetchImpl = options.fetch
    this.clock = options.clock
    this.timeoutMs = options.timeoutMs
    this.maxRetries = Math.max(0, Math.min(6, Math.trunc(options.maxRetries ?? 0) || 0))
    this.retryDelayMs = Math.max(0, Math.min(10000, Number.isFinite(options.retryDelayMs) ? Number(options.retryDelayMs) : 600))
  }

  now(): number {
    return this.clock.now()
  }

  /** Performs a GET with retries for transient network/timeout failures. HTTP status is left to the caller. */
  async request(url: string, options: RequestOptions = {}): Promise<FetchResponseLike> {
    const attempts = this.maxRetries + 1
    let lastError: unknown
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await this.requestOnce(url, options)
      } catch (error) {
        lastError = error
        const retryable = error instanceof MusicError && (error.code === 'network' || error.code === 'timeout')
        if (!retryable || options.signal?.aborted || attempt >= attempts - 1) throw error
        await this.waitForRetry(this.retryDelayMs * (2 ** attempt), options.signal)
      }
    }
    throw lastError
  }

  private async waitForRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
    if (delayMs <= 0) return
    await new Promise<void>((resolve, reject) => {
      let timer: unknown
      const onAbort = () => {
        this.clock.clearTimeout(timer)
        reject(new MusicError('aborted', 'Request aborted during retry backoff', { cause: signal?.reason }))
      }
      timer = this.clock.setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, delayMs)
      if (signal?.aborted) onAbort()
      else signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** One request; network and timeout failures become MusicError. HTTP status is left to the caller. */
  private async requestOnce(url: string, options: RequestOptions = {}): Promise<FetchResponseLike> {
    const { signal: outerSignal } = options
    if (outerSignal?.aborted) {
      throw new MusicError('aborted', `Request aborted: ${url}`, { cause: outerSignal.reason })
    }

    const timeoutMs = options.timeoutMs ?? this.timeoutMs
    const controller = new AbortController()
    let timedOut = false
    const timer = timeoutMs > 0
      ? this.clock.setTimeout(() => {
          timedOut = true
          controller.abort()
        }, timeoutMs)
      : undefined
    const onOuterAbort = () => controller.abort(outerSignal?.reason)
    outerSignal?.addEventListener('abort', onOuterAbort, { once: true })

    const init: FetchInitLike = { method: 'GET', signal: controller.signal }
    if (options.redirect) init.redirect = options.redirect

    try {
      return await this.fetchImpl(url, init)
    } catch (error) {
      if (timedOut) {
        throw new MusicError('timeout', `Request timed out after ${timeoutMs}ms: ${logUrl(url)}`, { cause: error })
      }
      if (outerSignal?.aborted) {
        throw new MusicError('aborted', `Request aborted: ${logUrl(url)}`, { cause: error })
      }
      if (error instanceof MusicError) throw error
      const causeCode = findNetworkCode(error)
      throw new MusicError('network', `Request failed: ${errorMessage(error)}${causeCode ? ` [${causeCode}]` : ''} (${logUrl(url)})`, { cause: error })
    } finally {
      if (timer !== undefined) this.clock.clearTimeout(timer)
      outerSignal?.removeEventListener('abort', onOuterAbort)
    }
  }

  private async readBody(response: FetchResponseLike, url: string): Promise<string> {
    try {
      return await response.text()
    } catch (error) {
      throw new MusicError('network', `Failed to read response body from ${url}: ${errorMessage(error)}`, { cause: error })
    }
  }

  async getText(url: string, options: RequestOptions = {}): Promise<string> {
    const response = await this.request(url, { ...options, redirect: options.redirect ?? 'follow' })
    const text = await this.readBody(response, url)
    if (!response.ok) {
      throw new MusicError('http', `HTTP ${response.status} for ${url}${snippet(text) ? `: ${snippet(text)}` : ''}`, {
        httpStatus: response.status,
      })
    }
    return text
  }

  async getJson<T = unknown>(url: string, options: RequestOptions = {}): Promise<T> {
    const text = await this.getText(url, { ...options, redirect: options.redirect ?? 'follow' })
    const normalized = text.replace(/^\uFEFF/, '')
    try {
      return JSON.parse(normalized) as T
    } catch (error) {
      throw new MusicError('bad-response', `Expected JSON from ${url}, got: ${snippet(normalized) || '(empty)'}`, {
        cause: error,
      })
    }
  }
}

/** Strip query strings from logs/errors so a keyword or transient signed token is not echoed. */
function logUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch {
    return url.split('?')[0] ?? url
  }
}

/** Node's fetch reports only "fetch failed"; the useful ENOTFOUND/ECONNRESET/UND_ERR_* code lives on cause. */
function findNetworkCode(error: unknown): string | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth += 1) {
    const record = current as { code?: unknown; errno?: unknown; cause?: unknown }
    if (typeof record.code === 'string' && record.code) return record.code
    if (typeof record.errno === 'string' && record.errno) return record.errno
    current = record.cause
  }
  return undefined
}
