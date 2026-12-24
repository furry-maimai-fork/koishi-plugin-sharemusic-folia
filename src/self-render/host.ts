/** Public HTTP host for the browser self-render page, powered by the unmodified Folia-Lite web UI. */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { DEFAULT_FOLIA_THEME, normalizeExportConfig, type FoliaTheme } from '../render/folia-browser'
import type { SelfRenderShare, SelfRenderShareInput, SelfRenderShareStore } from './share'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.bin': 'application/octet-stream', '.wasm': 'application/wasm', '.fpx': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
}

export interface LiteHostMod {
  id: string
  name: string
  version?: string | null
  author?: string | null
  description?: string | null
  clientRelative: string
  dirPath: string
  hasMain?: boolean
}

export interface SelfRenderHostOptions {
  publicUrl: string
  host: string
  port: number
  runtimeDir: string
  pageDir: string
  shares: SelfRenderShareStore
  resolveAudio: (song: SelfRenderShare['song']) => Promise<{ url: string }>
  /** Host-side Folia mod registry records exposed to the original Lite mod tab. */
  getLiteMods?: () => LiteHostMod[]
  log?: (message: string) => void
}

export interface SelfRenderHost {
  readonly baseUrl: string
  readonly origin: string
  createLink(input: SelfRenderShareInput): string
  close(): Promise<void>
}

function json(res: http.ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(body)) })
  res.end(body)
}

function safeFile(root: string, relative: string): string | undefined {
  let decoded: string
  try { decoded = decodeURIComponent(relative) } catch { return undefined }
  const file = path.resolve(root, decoded)
  return file === root || file.startsWith(root + path.sep) ? file : undefined
}

function themeWithBackground(base: Partial<FoliaTheme> | undefined, background: string): FoliaTheme {
  const theme = { ...DEFAULT_FOLIA_THEME, ...(base ?? {}) }
  if (background === 'paper') return { ...theme, name: '雾纸', backgroundColor: '#f5f1e8', primaryColor: '#20242b', accentColor: '#a34d25', secondaryColor: '#596270', fontStyle: 'serif' }
  if (background === 'ocean') return { ...theme, name: '深海', backgroundColor: '#061522', primaryColor: '#eaf7ff', accentColor: '#67d2ff', secondaryColor: '#7aa6bf', fontStyle: 'sans' }
  if (background === 'sunset') return { ...theme, name: '暮色', backgroundColor: '#1b0e19', primaryColor: '#fff2e8', accentColor: '#ffb56f', secondaryColor: '#c99ca3', fontStyle: 'sans' }
  if (background === 'forest') return { ...theme, name: '森夜', backgroundColor: '#0b1713', primaryColor: '#effff6', accentColor: '#82e6b5', secondaryColor: '#78aa94', fontStyle: 'sans' }
  return theme
}

interface LiteTrack {
  key: string
  title: string
  artist: string
  album: string
  duration: number
  cover?: string
}

/** Convert plugin lyric lines (seconds) into Folia-Lite's native lyric document (milliseconds). */
export function toLiteLyric(share: SelfRenderShare, track: LiteTrack): Record<string, unknown> {
  const ms = (seconds: unknown): number => Math.max(0, Math.round((Number(seconds) || 0) * 1000))
  const rawLines = Array.isArray(share.lyrics) ? share.lyrics as Array<Record<string, unknown>> : []
  let hasWords = false
  const lines = rawLines.map(line => {
    const text = String(line.fullText ?? line.text ?? '')
    const words = Array.isArray(line.words)
      ? (line.words as Array<Record<string, unknown>>).map(word => ({ t: String(word.text ?? word.t ?? ''), s: ms(word.startTime ?? word.s), e: ms(word.endTime ?? word.e) })).filter(word => word.t)
      : []
    if (words.length) hasWords = true
    const out: Record<string, unknown> = { s: ms(line.startTime ?? line.s), e: ms(line.endTime ?? line.e), t: text }
    if (words.length) out.w = words
    if (typeof line.translation === 'string' && line.translation) out.tr = line.translation
    if (typeof line.romanization === 'string' && line.romanization) out.ro = line.romanization
    return out
  })
  return {
    rev: 3,
    trackKey: track.key,
    source: '网易云音乐',
    manual: false,
    cacheSize: 0,
    cacheCount: 0,
    matching: false,
    offset: 0,
    wordLevel: hasWords,
    lines,
  }
}

/** Turn a stored one-song share into the exact window.__LITE_INIT snapshot the original UI reads. */
export function buildLiteSnapshot(
  defaults: Record<string, any>,
  share: SelfRenderShare,
  mods: LiteHostMod[],
): Record<string, unknown> {
  const state = JSON.parse(JSON.stringify(defaults.state ?? {})) as Record<string, any>
  const artist = share.song.artists?.map(item => item.name).filter(Boolean).join(' / ') || ''
  const track: LiteTrack = {
    key: `netease:${share.song.id}`,
    title: share.song.title,
    artist,
    album: share.song.album?.name ?? '',
    duration: Math.max(0, Number(share.song.durationMs) || 0),
  }
  if (share.coverDataUrl) track.cover = share.coverDataUrl
  state.track = track
  state.previous = null
  state.playing = false
  state.position = 0
  state.buffering = false
  state.speed = 1
  state.aiLyricMatchEnabled = false
  state.lastMusicPackage = 'netease'
  state.knownMusicApps = [{ package: 'netease', label: 'ShareMusic' }]
  state.lyricStatus = '网易云音乐'
  state.lyricRev = 3
  state.version = 'Folia-Lite 2.3.6 · ShareMusic'
  const queueEntries = [{ ...track, packageName: 'netease' }]
  state.queue = { entries: queueEntries, cursor: 0, error: '' }
  const lyric = toLiteLyric(share, track)
  const liteMods = mods.map(mod => ({
    dir: mod.id,
    id: mod.id,
    name: mod.name,
    version: mod.version || '',
    author: mod.author || '',
    description: mod.description || '',
    client: mod.clientRelative,
    // Original Lite loads client-only registrations: hasMain MUST stay false for
    // visualizer/background client mods even though they have a client entry.
    main: mod.hasMain ? (mod.clientRelative || 'main.js') : '',
    hasMain: Boolean(mod.hasMain),
    enabled: true,
  }))
  // The upstream bridge expects serialized JSON strings for most slots.
  const theme = share.theme
  const hasHighlight = Boolean(theme && ((theme.dark?.wordColors as unknown[] | undefined)?.length || (theme.light?.wordColors as unknown[] | undefined)?.length))
  const themeCache = theme ? JSON.stringify({ dual: theme, mode: hasHighlight ? 'ai' : 'custom', songKey: track.key }) : ''
  return {
    ...defaults,
    state: JSON.stringify(state),
    lyric: JSON.stringify(lyric),
    queue: JSON.stringify({ entries: queueEntries, cursor: 0, error: '' }),
    mods: JSON.stringify(liteMods),
    apps: '[]',
    font: '{}',
    video: '{}',
    cappella: { avatars: '[]', emoji: '[]' },
    themeCache,
    ai: JSON.stringify({ baseUrl: '', model: '', hasKey: false }),
    modsPath: mods.length ? '宿主已加载模组' : '',
    // System lets the original spectrum panel stay On; lite-bridge.js feeds real analyser
    // values through the same __foliaSpectrum native entry instead of native screen capture.
    spectrum: JSON.stringify({ enabled: true, source: 'system', fileName: '', audioName: '', updatedAt: 0, gain: 1 }),
    aiThemes: {},
    searches: {},
    previews: {},
    appFilters: {},
  }
}

export async function startSelfRenderHost(options: SelfRenderHostOptions): Promise<SelfRenderHost> {
  const publicOrigin = new URL(options.publicUrl)
  if (publicOrigin.protocol !== 'http:' && publicOrigin.protocol !== 'https:') throw new Error('selfRender.publicUrl 必须是 http(s) 地址')
  const basePath = publicOrigin.pathname.replace(/\/+$/, '')
  const publicBase = `${publicOrigin.origin}${basePath}`
  const liteRoot = path.join(options.pageDir, 'lite')
  const liteIndexFile = path.join(liteRoot, 'index.html')
  if (!fs.existsSync(liteIndexFile)) throw new Error('缺少 Folia-Lite 前端构建：assets/self-render/lite/index.html')
  const liteIndex = fs.readFileSync(liteIndexFile, 'utf-8')
  const liteDefaults = JSON.parse(fs.readFileSync(path.join(options.pageDir, 'lite-default-snapshot.json'), 'utf-8'))
  const liteShim = fs.readFileSync(path.join(liteRoot, 'shim.js'))
  const liteBridge = fs.readFileSync(path.join(options.pageDir, 'lite-bridge.js'))
  const log = options.log ?? (() => undefined)
  const resolvedAudio = new Map<string, { url: string; retryAfter: number }>()

  function modsNow(): LiteHostMod[] {
    try { return options.getLiteMods?.() ?? [] } catch { return [] }
  }
  function renderLitePage(token: string, share: SelfRenderShare): string {
    const snapshot = buildLiteSnapshot(liteDefaults, share, modsNow())
    const inject = `<base href="${basePath}/">`
      + `<script>window.__LITE_INIT=${JSON.stringify(snapshot).replace(/</g, '\\u003c')};window.__SHAREMUSIC_TOKEN__=${JSON.stringify(token)};window.__SHAREMUSIC_BASE__=${JSON.stringify(basePath)};</script>`
      + '<script src="/__lite/shim.js"></script><script src="/lite-bridge.js?v=0.6.2"></script>'
    const html = liteIndex.replace('<head>', `<head>${inject}`)
    return html
  }

  const server = http.createServer((req, res) => {
    void (async () => {
      let url: URL
      try { url = new URL(req.url ?? '/', 'http://127.0.0.1') } catch { return json(res, 400, { error: 'bad-request' }) }
      let pathname = url.pathname
      if (basePath) {
        if (pathname !== basePath && !pathname.startsWith(`${basePath}/`)) return json(res, 404, { error: 'not-found' })
        pathname = pathname.slice(basePath.length) || '/'
      }
      if (pathname === '/__lite/call' && req.method === 'POST') {
        let body = ''
        req.on('data', chunk => { if (body.length < 200_000) body += chunk })
        await new Promise<void>(resolve => req.on('end', () => resolve()))
        // Audio playback and preference persistence are handled in the page by lite-bridge.js.
        // This endpoint is the upstream shim's no-op echo so it never breaks on missing native hooks.
        return json(res, 200, { ok: true, result: null })
      }
      if (pathname === '/__lite/events' && req.method === 'GET') { res.writeHead(204); res.end(); return }
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method-not-allowed' })
      const headOnly = req.method === 'HEAD'
      const reply = (status: number, body: string | Buffer, type: string, cache = 'no-store') => {
        res.writeHead(status, { 'content-type': type, 'cache-control': cache, 'content-length': String(Buffer.byteLength(body)) })
        res.end(headOnly ? undefined : body)
      }
      try {
        if (pathname === '/' || pathname === '/index.html') {
          return reply(200, '<!doctype html><meta charset="utf-8"><title>ShareMusic 自助渲染</title><style>body{font:16px system-ui;padding:32px;background:#101318;color:#eef}h1{font-weight:750}</style><h1>ShareMusic · Folia-Lite 浏览器渲染</h1><p>请通过 QQ 卡片里的「在自己的浏览器中渲染」按钮打开专属链接。页面使用完整的 Folia-Lite 原生界面。</p>', 'text/html; charset=utf-8')
        }
        if (pathname === '/healthz') return json(res, 200, { ok: true, service: 'sharemusic-folia-self-render', ui: 'folia-lite' })
        if (pathname === '/registerSW.js' || pathname === '/favicon.ico') { res.writeHead(204); res.end(); return }
        if (pathname === '/__lite/shim.js') return reply(200, liteShim, MIME['.js'], 'public, max-age=300')
        if (pathname === '/lite-bridge.js') return reply(200, liteBridge, MIME['.js'], 'no-store')
        const pageRoute = /^\/s\/([a-f0-9]{32,96})$/.exec(pathname)
        if (pageRoute) {
          const share = options.shares.read(pageRoute[1])
          if (!share) return reply(404, '链接不存在或已过期', 'text/plain; charset=utf-8')
          return reply(200, renderLitePage(pageRoute[1], share), 'text/html; charset=utf-8')
        }
        const apiRoute = /^\/api\/self-render\/([a-f0-9]{32,96})(\/audio)?$/.exec(pathname)
        if (apiRoute) {
          const share = options.shares.read(apiRoute[1])
          if (!share) return json(res, 404, { error: 'expired', message: '分享链接不存在或已过期，请回 QQ 重新选择歌曲。' })
          if (apiRoute[2]) {
            try {
              const cached = resolvedAudio.get(apiRoute[1])
              const audio = cached && cached.retryAfter > Date.now()
                ? { url: cached.url }
                : await options.resolveAudio(share.song)
              if (!cached || cached.url !== audio.url) {
                // The provider signs URLs for a limited time; refresh early enough for a seek.
                const expires = Number((audio as { expiresAt?: number }).expiresAt)
                const retryAfter = Number.isFinite(expires) && expires > Date.now() + 60_000 ? expires - 30_000 : Date.now() + 5 * 60_000
                resolvedAudio.set(apiRoute[1], { url: audio.url, retryAfter })
              }
              // NetEase's CDN returns http:// links (mixed content on an HTTPS page), and some
              // browser media stacks abort its cross-origin range responses. Proxy the signed
              // stream through this same-origin endpoint and forward Range requests ourselves.
              const location = audio.url.replace(/^http:\/\//i, 'https://')
              const upstreamHeaders: Record<string, string> = {}
              if (typeof req.headers.range === 'string') upstreamHeaders.range = req.headers.range
              const upstream = await fetch(location, { headers: upstreamHeaders, redirect: 'follow' })
              if (!upstream.ok && upstream.status !== 206) {
                log(`self-render audio upstream failed: HTTP ${upstream.status}`)
                return json(res, 502, { error: 'audio-unavailable', message: '暂时无法获取这首歌的浏览器播放音频。' })
              }
              const passthrough: Record<string, string> = { 'cache-control': 'no-store', 'accept-ranges': 'bytes' }
              for (const [from, to] of [['content-type', 'content-type'], ['content-length', 'content-length'], ['content-range', 'content-range']] as const) {
                const value = upstream.headers.get(from)
                if (value) passthrough[to] = value
              }
              res.writeHead(upstream.status, passthrough)
              if (headOnly || !upstream.body) { res.end(); return }
              const reader = upstream.body.getReader()
              try {
                while (!res.destroyed) {
                  const { done, value } = await reader.read()
                  if (done) break
                  if (!value?.length) continue
                  if (!res.write(value)) {
                    // Backpressure is normal for a multi-megabyte MP3: wait for drain instead
                    // of truncating the response while Content-Length still promises the rest.
                    await new Promise<void>(resolve => {
                      const done = () => { res.off('drain', done); res.off('close', done); resolve() }
                      res.once('drain', done)
                      res.once('close', done)
                    })
                  }
                }
              } finally {
                await reader.cancel().catch(() => undefined)
                if (!res.writableEnded) res.end()
              }
              return
            } catch (error) {
              log(`self-render audio failed: ${error instanceof Error ? error.message : String(error)}`)
              if (!res.headersSent) return json(res, 502, { error: 'audio-unavailable', message: '暂时无法获取这首歌的浏览器播放音频。' })
              try { res.end() } catch { /* already closed */ }
              return
            }
          }
          const style = share.styles[0]?.mode ?? 'classic'
          const baseConfig = normalizeExportConfig({
            lines: share.lyrics as any, visualizerMode: style, theme: DEFAULT_FOLIA_THEME,
            songMeta: { title: share.song.title, artist: share.song.artists?.map(artist => artist.name).filter(Boolean).join(' / ') || '', duration: Math.max(0, Number(share.song.durationMs) || 0) / 1000 },
            seed: `${share.song.source}:${share.song.id}`, coverUrl: share.coverDataUrl ?? null, backgroundMode: 'theme',
          }, { origin: publicBase, modClients: [] })
          return json(res, 200, { token: apiRoute[1], expiresAt: share.expiresAt, song: { title: share.song.title, artist: baseConfig.songMeta?.artist ?? '', durationMs: share.song.durationMs }, styles: share.styles, config: baseConfig, theme: DEFAULT_FOLIA_THEME, ui: 'folia-lite' })
        }
        if (pathname === '/__lite/snapshot') {
          const cookie = String(req.headers.cookie || '')
          const token = /(?:^|;\s*)lite_token=([a-f0-9]{32,96})/.exec(cookie)?.[1]
          const share = token ? options.shares.read(token) : undefined
          return share ? json(res, 200, buildLiteSnapshot(liteDefaults, share, modsNow())) : json(res, 401, { error: 'unauthorized' })
        }
        const modRoute = /^\/mods\/([^/]+)\/(.+)$/.exec(pathname)
        if (modRoute) {
          const mod = modsNow().find(item => item.id === decodeURIComponent(modRoute[1]))
          if (!mod) return json(res, 404, { error: 'mod-not-found' })
          const file = safeFile(mod.dirPath, modRoute[2])
          if (!file) return json(res, 403, { error: 'forbidden' })
          try {
            const body = fs.readFileSync(file)
            return reply(200, body, MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'no-cache')
          } catch { return json(res, 404, { error: 'not-found' }) }
        }
        const assetRoute = /^\/assets\/(.+)$/.exec(pathname)
        if (assetRoute) {
          const file = safeFile(path.join(liteRoot, 'assets'), assetRoute[1])
          if (!file) return json(res, 403, { error: 'forbidden' })
          try { return reply(200, fs.readFileSync(file), MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'public, max-age=31536000, immutable') }
          catch { return json(res, 404, { error: 'not-found' }) }
        }
        return json(res, 404, { error: 'not-found' })
      } catch (error) {
        log(`self-render request failed: ${error instanceof Error ? error.message : String(error)}`)
        if (!res.headersSent) return json(res, 500, { error: 'internal-error' })
        try { res.end() } catch { /* already closed */ }
      }
    })()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, options.host, () => resolve())
  })
  let closed = false
  return {
    origin: publicOrigin.origin,
    baseUrl: `${publicBase}/`,
    createLink(input) {
      const { token } = options.shares.save(input)
      const link = `${publicBase}/s/${token}`
      log(`self-render link created: ${link}`)
      return link
    },
    async close() {
      if (closed) return
      closed = true
      server.closeAllConnections?.()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
  }
}

/** Background presets retained for the optional export-payload diagnostic endpoint. */
export const SELF_RENDER_BACKGROUNDS = ['obsidian', 'ocean', 'sunset', 'forest', 'paper'] as const

export function selfRenderTheme(background: string, theme?: Partial<FoliaTheme>): FoliaTheme {
  return themeWithBackground(theme, background)
}
