/** Owner-only Netease QR login for the self-hosted API. Cookie stays in the plugin data dir and is never logged. */

import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

export interface NeteaseAuthProfile {
  userId?: string | number
  nickname?: string
  vipType?: number
}

export interface NeteaseQrTicket {
  key: string
  qrurl: string
  /** data:image/png;base64,... from /login/qr/create?qrimg=true */
  qrimg: string
  expiresAt: number
}

export interface NeteaseAuthOptions {
  baseUrl: string
  filePath: string
  /** Injectable for unit tests; defaults to globalThis.fetch at call time. */
  fetch?: typeof fetch
  pollIntervalMs?: number
  qrTtlMs?: number
  now?: () => number
  onWarning?: (message: string) => void
}

export interface NeteaseLoginEvents {
  /** 802: phone scanned, waiting for confirmation in the Netease app. */
  onScanned?: () => void | Promise<void>
  onSuccess?: (profile: NeteaseAuthProfile) => void | Promise<void>
  onError?: (error: Error) => void | Promise<void>
}

export interface NeteaseAuthStatus {
  loggedIn: boolean
  savedAt?: number
  profile?: NeteaseAuthProfile
}

interface StoredAuthFile {
  version: 1
  cookie: string
  savedAt: number
  profile?: NeteaseAuthProfile
}

export class NeteaseAuthError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'NeteaseAuthError'
    this.code = code
  }
}

const COOKIE_ATTRIBUTES = new Set(['max-age', 'expires', 'path', 'domain', 'secure', 'httponly', 'samesite', 'priority', 'partitioned'])

/**
 * Some self-hosted API builds return concatenated Set-Cookie headers (with repeated
 * Max-Age/Expires/Path attributes) in `/login/qr/check`'s `cookie` field. Browsers
 * would turn these into a Cookie header of just name=value pairs; doing the same
 * here is essential or Netease treats the session as anonymous (43s trial only).
 */
export function normalizeNeteaseCookie(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw || raw.length > 65536 || /[\r\n\0]/.test(raw)) return undefined
  const pairs = new Map<string, string>()
  for (const segment of raw.split(';')) {
    const text = segment.trim()
    const eq = text.indexOf('=')
    if (eq <= 0) continue
    const name = text.slice(0, eq).trim()
    const value = text.slice(eq + 1).trim()
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || COOKIE_ATTRIBUTES.has(name.toLowerCase())) continue
    if (!value) continue
    pairs.set(name, value)
  }
  if (pairs.size === 0) return undefined
  const normalized = [...pairs].map(([name, value]) => `${name}=${value}`).join('; ')
  return normalized.length <= 16384 ? normalized : undefined
}

/** Synchronous reader used by the isolated render worker; returns undefined when absent/corrupt. */
export function readStoredNeteaseCookie(filePath: string): string | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<StoredAuthFile>
    return parsed.version === 1 ? normalizeNeteaseCookie(parsed.cookie) : undefined
  } catch {
    return undefined
  }
}

export class NeteaseAdminAuth {
  readonly baseUrl: string
  readonly filePath: string
  private readonly fetchImpl: typeof fetch | undefined
  private readonly pollIntervalMs: number
  private readonly qrTtlMs: number
  private readonly now: () => number
  private readonly onWarning: (message: string) => void
  private cookie?: string
  private savedAt?: number
  private profile?: NeteaseAuthProfile
  private pollController: AbortController | null = null
  private pollToken = 0

  constructor(options: NeteaseAuthOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.filePath = options.filePath
    this.fetchImpl = options.fetch
    this.pollIntervalMs = Math.max(50, options.pollIntervalMs ?? 1800)
    this.qrTtlMs = Math.max(1000, options.qrTtlMs ?? 300000)
    this.now = options.now ?? Date.now
    this.onWarning = options.onWarning ?? (() => {})
    this.loadFromDisk()
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<StoredAuthFile>
      if (parsed.version !== 1) return
      const normalized = normalizeNeteaseCookie(parsed.cookie)
      if (!normalized) return
      this.cookie = normalized
      this.savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : undefined
      this.profile = parsed.profile && typeof parsed.profile === 'object' ? parsed.profile : undefined
      if (normalized !== parsed.cookie) {
        try { this.saveToDisk() } catch { this.onWarning('本机音乐服务登录凭据已清洗但写回失败，本次仍会使用清洗后的内存 Cookie。') }
      }
    } catch {
      this.onWarning('本机音乐服务登录凭据文件无法读取，将按未登录处理。')
    }
  }

  getCookie(): string | undefined {
    return this.cookie
  }

  status(): NeteaseAuthStatus {
    if (!this.cookie) return { loggedIn: false }
    return { loggedIn: true, savedAt: this.savedAt, profile: this.profile ? { ...this.profile } : undefined }
  }

  private requestFetch(): typeof fetch {
    const impl = this.fetchImpl ?? globalThis.fetch
    if (typeof impl !== 'function') throw new NeteaseAuthError('fetch-unavailable', '当前 Node 没有可用的 fetch')
    return impl
  }

  private async json(url: string, cookie?: string, signal?: AbortSignal): Promise<any> {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (cookie) headers.cookie = cookie
    let response: Response
    try {
      response = await this.requestFetch()(url, { headers, signal })
    } catch (error) {
      if (signal?.aborted) throw new NeteaseAuthError('aborted', '登录轮询已取消')
      throw new NeteaseAuthError('network', `无法连接自建本机音乐服务 API：${error instanceof Error ? error.message : String(error)}`)
    }
    const text = await response.text()
    let payload: any
    try {
      payload = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch {
      throw new NeteaseAuthError('bad-response', `自建本机音乐服务 API 返回非 JSON（HTTP ${response.status}）`)
    }
    if (!response.ok && payload?.code === undefined) {
      throw new NeteaseAuthError('http', `自建本机音乐服务 API HTTP ${response.status}`)
    }
    return payload
  }

  private endpoint(pathname: string, params: Record<string, string> = {}): string {
    const url = new URL(pathname, `${this.baseUrl}/`)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    url.searchParams.set('timestamp', String(this.now()))
    return url.toString()
  }

  /** Ask the self-hosted API for a fresh QR; starts one background polling loop and replaces any older one. */
  async beginQrLogin(events: NeteaseLoginEvents = {}): Promise<NeteaseQrTicket> {
    this.cancelPolling()
    const keyPayload = await this.json(this.endpoint('/login/qr/key'))
    const key = keyPayload?.data?.unikey
    if (typeof key !== 'string' || !key) throw new NeteaseAuthError('key-failed', '本机音乐服务 API 未返回二维码 key')
    const created = await this.json(this.endpoint('/login/qr/create', { key, qrimg: 'true' }))
    const qrurl = created?.data?.qrurl
    const qrimg = created?.data?.qrimg
    if (typeof qrurl !== 'string' || typeof qrimg !== 'string' || !qrimg.startsWith('data:image/png;base64,')) {
      throw new NeteaseAuthError('qr-failed', '本机音乐服务 API 未返回二维码图片；请确认 API 支持 /login/qr/key 与 /login/qr/create')
    }
    const expiresAt = this.now() + this.qrTtlMs
    const controller = new AbortController()
    const token = ++this.pollToken
    this.pollController = controller
    void this.pollQr(key, token, controller, expiresAt, events)
    return { key, qrurl, qrimg, expiresAt }
  }

  private async pollQr(key: string, token: number, controller: AbortController, expiresAt: number, events: NeteaseLoginEvents): Promise<void> {
    let scannedSent = false
    let transientErrors = 0
    const stop = () => token !== this.pollToken || controller.signal.aborted
    try {
      while (!stop()) {
        if (this.now() >= expiresAt) throw new NeteaseAuthError('qr-expired', '二维码已过期，请重新发送 /smadmin login')
        await this.sleep(this.pollIntervalMs, controller.signal)
        if (stop()) return
        let payload: any
        try {
          payload = await this.json(this.endpoint('/login/qr/check', { key }), undefined, controller.signal)
          transientErrors = 0
        } catch (error) {
          if (stop() || error instanceof NeteaseAuthError && error.code === 'aborted') return
          transientErrors += 1
          if (transientErrors >= 5) throw error
          continue
        }
        const code = Number(payload?.code ?? payload?.data?.code)
        if (code === 801) continue
        if (code === 802) {
          if (!scannedSent) {
            scannedSent = true
            try { await events.onScanned?.() } catch { /* notification failure must not stop the login */ }
          }
          continue
        }
        if (code === 803) {
          const cookie = payload?.cookie ?? payload?.data?.cookie
          const normalizedCookie = normalizeNeteaseCookie(cookie)
          if (!normalizedCookie) throw new NeteaseAuthError('cookie-missing', '扫码成功但 API 未返回有效登录 Cookie')
          this.cookie = normalizedCookie
          this.savedAt = this.now()
          this.profile = await this.fetchProfile(normalizedCookie, controller.signal).catch(() => undefined)
          this.saveToDisk()
          if (!stop()) {
            this.pollController = null
            try { await events.onSuccess?.(this.status().profile ?? {}) } catch { /* login already succeeded and persisted */ }
          }
          return
        }
        if (code === 800) throw new NeteaseAuthError('qr-expired', '二维码已过期，请重新发送 /smadmin login')
        const detail = typeof payload?.message === 'string' ? payload.message : `代码 ${String(code)}`
        throw new NeteaseAuthError('qr-failed', `本机音乐服务扫码登录失败：${detail}`)
      }
    } catch (error) {
      if (stop()) return
      this.pollController = null
      const normalized = error instanceof Error ? error : new Error(String(error))
      try { await events.onError?.(normalized) } catch { /* ignore notification failure */ }
    }
  }

  private async fetchProfile(cookie: string, signal?: AbortSignal): Promise<NeteaseAuthProfile | undefined> {
    const payload = await this.json(this.endpoint('/login/status'), cookie, signal)
    const data = payload?.data ?? payload
    const account = data?.account
    const profile = data?.profile
    if (!profile || account?.anonimousUser === true) return undefined
    const out: NeteaseAuthProfile = {}
    const id = profile.userId ?? account?.id
    if (typeof id === 'number' || typeof id === 'string') out.userId = id
    if (typeof profile.nickname === 'string') out.nickname = profile.nickname
    if (typeof account?.vipType === 'number') out.vipType = account.vipType
    return out
  }

  private saveToDisk(): void {
    if (!this.cookie) return
    const dir = path.dirname(this.filePath)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const payload: StoredAuthFile = { version: 1, cookie: this.cookie, savedAt: this.savedAt ?? this.now(), profile: this.profile }
    const temp = path.join(dir, `.netease-auth-${process.pid}-${randomBytes(4).toString('hex')}.tmp`)
    fs.writeFileSync(temp, JSON.stringify(payload), { mode: 0o600 })
    fs.renameSync(temp, this.filePath)
    try { fs.chmodSync(this.filePath, 0o600) } catch { /* mode is best-effort on Windows */ }
  }

  /** Best-effort remote logout plus definite local cookie removal. */
  async logout(): Promise<boolean> {
    const hadCookie = Boolean(this.cookie)
    const cookie = this.cookie
    this.cancelPolling()
    this.cookie = undefined
    this.savedAt = undefined
    this.profile = undefined
    try { fs.rmSync(this.filePath, { force: true }) } catch { /* ignore */ }
    if (cookie) {
      try { await this.json(this.endpoint('/logout'), cookie) } catch { /* local logout still succeeds */ }
    }
    return hadCookie
  }

  private cancelPolling(): void {
    this.pollToken += 1
    this.pollController?.abort()
    this.pollController = null
  }

  dispose(): void {
    this.cancelPolling()
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms)
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
    })
  }
}
