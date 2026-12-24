/** Public HTTP host for browser-side Folia rendering (static player + one-song data/audio APIs). */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { DEFAULT_FOLIA_THEME, normalizeExportConfig, type FoliaTheme } from '../render/folia-browser'
import type { SelfRenderShare, SelfRenderShareInput, SelfRenderShareStore } from './share'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.bin': 'application/octet-stream', '.wasm': 'application/wasm',
}

export interface SelfRenderHostOptions {
  publicUrl: string
  host: string
  port: number
  runtimeDir: string
  pageDir: string
  shares: SelfRenderShareStore
  resolveAudio: (song: SelfRenderShare['song']) => Promise<{ url: string }>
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

export async function startSelfRenderHost(options: SelfRenderHostOptions): Promise<SelfRenderHost> {
  const publicOrigin = new URL(options.publicUrl)
  if (publicOrigin.protocol !== 'http:' && publicOrigin.protocol !== 'https:') throw new Error('selfRender.publicUrl 必须是 http(s) 地址')
  const basePath = publicOrigin.pathname.replace(/\/+$/, '')
  const publicBase = `${publicOrigin.origin}${basePath}`
  const runtimeAssets = path.join(options.runtimeDir, 'assets')
  const exportHtml = fs.readFileSync(path.join(options.runtimeDir, 'mod-export.html'), 'utf-8')
  const runtimeHeadStart = exportHtml.indexOf('<script>')
  const runtimeHeadEnd = exportHtml.indexOf('</head>')
  if (runtimeHeadStart < 0 || runtimeHeadEnd < runtimeHeadStart) throw new Error('Folia 运行时模板异常：找不到 mod-export 的启动脚本')
  const runtimeHead = exportHtml.slice(runtimeHeadStart, runtimeHeadEnd)
  const pageHtml = fs.readFileSync(path.join(options.pageDir, 'index.html'), 'utf-8').replace('<!--FOLIA_RUNTIME_HEAD-->', runtimeHead)
  const appJs = fs.readFileSync(path.join(options.pageDir, 'app.js'))
  const appCss = fs.readFileSync(path.join(options.pageDir, 'style.css'), 'utf-8')
  const log = options.log ?? (() => undefined)

  const server = http.createServer((req, res) => {
    void (async () => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method-not-allowed' })
      let url: URL
      try { url = new URL(req.url ?? '/', 'http://127.0.0.1') } catch { return json(res, 400, { error: 'bad-request' }) }
      let pathname = url.pathname
      if (basePath) {
        if (pathname !== basePath && !pathname.startsWith(`${basePath}/`)) return json(res, 404, { error: 'not-found' })
        pathname = pathname.slice(basePath.length) || '/'
      }
      const headOnly = req.method === 'HEAD'
      const reply = (status: number, body: string | Buffer, type: string, cache = 'no-store') => {
        res.writeHead(status, { 'content-type': type, 'cache-control': cache, 'content-length': String(Buffer.byteLength(body)) })
        res.end(headOnly ? undefined : body)
      }
      try {
        if (pathname === '/' || pathname === '/index.html') {
          return reply(200, '<!doctype html><meta charset="utf-8"><title>ShareMusic 自助渲染</title><style>body{font:16px system-ui;padding:32px;background:#101318;color:#eef}code{color:#ffd86a}</style><h1>ShareMusic · 在自己的浏览器中渲染</h1><p>请通过 QQ 卡片里的「在自己的浏览器中渲染」按钮打开专属链接。</p>', 'text/html; charset=utf-8')
        }
        if (pathname === '/healthz') return json(res, 200, { ok: true, service: 'sharemusic-folia-self-render' })
        if (pathname === '/registerSW.js' || pathname === '/favicon.ico') { res.writeHead(204); res.end(); return }
        if (pathname === '/app.js') return reply(200, appJs, MIME['.js'], 'public, max-age=300')
        if (pathname === '/style.css') return reply(200, appCss, MIME['.css'], 'public, max-age=300')
        const pageRoute = /^\/s\/([a-f0-9]{32,96})$/.exec(pathname)
        if (pageRoute) {
          if (!options.shares.read(pageRoute[1])) return reply(404, '链接不存在或已过期', 'text/plain; charset=utf-8')
          const html = pageHtml.replaceAll('__SHAREMUSIC_BASE_JSON__', JSON.stringify(basePath)).replaceAll('__SHAREMUSIC_TOKEN_JSON__', JSON.stringify(pageRoute[1]))
          return reply(200, html, 'text/html; charset=utf-8')
        }
        const apiRoute = /^\/api\/self-render\/([a-f0-9]{32,96})(\/audio)?$/.exec(pathname)
        if (apiRoute) {
          const share = options.shares.read(apiRoute[1])
          if (!share) return json(res, 404, { error: 'expired', message: '分享链接不存在或已过期，请回 QQ 重新选择歌曲。' })
          if (apiRoute[2]) {
            try {
              const audio = await options.resolveAudio(share.song)
              if (headOnly) { res.writeHead(302, { location: audio.url, 'cache-control': 'no-store' }); res.end(); return }
              res.writeHead(302, { location: audio.url, 'cache-control': 'no-store' })
              res.end()
              return
            } catch (error) {
              log(`self-render audio failed: ${error instanceof Error ? error.message : String(error)}`)
              return json(res, 502, { error: 'audio-unavailable', message: '暂时无法获取这首歌的浏览器播放音频。' })
            }
          }
          const style = share.styles[0]?.mode ?? 'classic'
          const baseConfig = normalizeExportConfig({
            lines: share.lyrics as any,
            visualizerMode: style,
            theme: DEFAULT_FOLIA_THEME,
            songMeta: { title: share.song.title, artist: share.song.artists?.map(artist => artist.name).filter(Boolean).join(' / ') || '', duration: Math.max(0, Number(share.song.durationMs) || 0) / 1000 },
            seed: `${share.song.source}:${share.song.id}`,
            coverUrl: share.coverDataUrl ?? null,
            backgroundMode: 'theme',
          }, { origin: publicBase, modClients: [] })
          res.setHeader('x-content-type-options', 'nosniff')
          return json(res, 200, {
            token: apiRoute[1],
            expiresAt: share.expiresAt,
            song: { title: share.song.title, artist: baseConfig.songMeta?.artist ?? '', durationMs: share.song.durationMs },
            styles: share.styles,
            config: baseConfig,
            theme: DEFAULT_FOLIA_THEME,
            backgrounds: ['obsidian', 'ocean', 'sunset', 'forest', 'paper'],
          })
        }
        const assets = /^\/assets\/(.+)$/.exec(pathname)
        if (assets) {
          const file = safeFile(runtimeAssets, assets[1])
          if (!file) return json(res, 403, { error: 'forbidden' })
          let body: Buffer
          try { body = fs.readFileSync(file) } catch { return json(res, 404, { error: 'not-found' }) }
          return reply(200, body, MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'public, max-age=3600')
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

/** The background IDs exposed by the Lite-style floating panel. */
export const SELF_RENDER_BACKGROUNDS = ['obsidian', 'ocean', 'sunset', 'forest', 'paper'] as const

export function selfRenderTheme(background: string, theme?: Partial<FoliaTheme>): FoliaTheme {
  return themeWithBackground(theme, background)
}
