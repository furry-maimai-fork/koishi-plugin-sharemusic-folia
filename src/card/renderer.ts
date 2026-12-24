import template from 'art-template'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import {
  CARD_CSS_TEMPLATE_WIDTH,
  CARD_RESOURCE_ROOT,
  CARD_TEMPLATE_SCALE,
  SONG_CARD_WIDTH,
  contentTypeFor,
  resolveBrowserExecutable,
} from './assets'
import { sniffImageMime } from './cover'
import { buildSongCardData } from './now-playing'
import type {
  RenderSongCardOptions,
  SongCardInfo,
  SongCardInput,
  SongCardRenderResult,
  SongCardSize,
  SongCardViewModel,
} from './types'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const DEFAULT_TIMEOUT_MS = 30_000

/** Static layout facts: width is fixed by upstream CSS; height depends on lyrics and wrapping. */
export const SONG_CARD_LAYOUT = Object.freeze({
  width: SONG_CARD_WIDTH,
  cssWidth: CARD_CSS_TEMPLATE_WIDTH,
  transformScale: CARD_TEMPLATE_SCALE,
  height: 'dynamic' as const,
})

/** The PNG IHDR reader used both for result metadata and cheap validation. */
export function readPngSize(png: Uint8Array): SongCardSize {
  const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength)
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error('card render did not produce a valid PNG')
  }
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (!width || !height) throw new Error('card PNG has invalid dimensions')
  return { width, height }
}

/** Render the original art-template layout with no browser-specific Yunzai helpers. */
export function renderSongCardHtml(data: SongCardViewModel): string {
  return template(data.tplFile, data) as string
}

function abortError(): Error {
  const error = new Error('song card rendering was aborted')
  error.name = 'AbortError'
  return error
}

const cardAssetCache = new Map<string, { bytes: Buffer; contentType: string }>()

async function loadCardAsset(filePath: string): Promise<{ bytes: Buffer; contentType: string }> {
  let cached = cardAssetCache.get(filePath)
  if (!cached) {
    const bytes = await readFile(filePath)
    let contentType = contentTypeFor(filePath)
    // The original resource set contains a few WebP/JPEG payloads with .png names.
    // Sniffing preserves those bytes and gives Chromium the truthful image MIME type.
    if (/\.(?:png|jpe?g|webp|gif|avif)$/i.test(filePath)) contentType = sniffImageMime(bytes) || contentType
    cached = { bytes, contentType }
    if (cardAssetCache.size < 256) cardAssetCache.set(filePath, cached)
  }
  return cached
}

interface CardPageServer {
  origin: string
  setHtml(html: string): void
  close(): Promise<void>
}

async function startCardPageServer(): Promise<CardPageServer> {
  let currentHtml = ''
  const server = createServer((request, response) => {
    void (async () => {
      const reply = (status: number, body: string | Buffer = '', contentType = 'text/plain; charset=utf-8') => {
        response.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(body)) })
        response.end(body)
      }
      if (request.method !== 'GET') return reply(405, 'Method Not Allowed')
      let url: URL
      try {
        url = new URL(request.url ?? '/', 'http://127.0.0.1')
      } catch {
        return reply(400, 'Bad Request')
      }
      if (url.pathname === '/rendered.html') {
        if (!currentHtml) return reply(404, 'Not Found')
        return reply(200, currentHtml, 'text/html; charset=utf-8')
      }
      if (url.pathname === '/favicon.ico') return reply(204)
      if (!url.pathname.startsWith('/resources/')) return reply(404, 'Not Found')
      let relativePath: string
      try {
        relativePath = decodeURIComponent(url.pathname.slice('/resources/'.length))
      } catch {
        return reply(400, 'Bad Request')
      }
      const filePath = resolve(CARD_RESOURCE_ROOT, relativePath)
      if (!filePath.startsWith(`${CARD_RESOURCE_ROOT}${sep}`)) return reply(403, 'Forbidden')
      try {
        const cached = await loadCardAsset(filePath)
        return reply(200, cached.bytes, cached.contentType)
      } catch {
        return reply(404, 'Not Found')
      }
    })().catch(() => { try { response.destroy() } catch { /* already closed */ } })
  })
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => resolveListen())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('card server did not expose a TCP port')
  return {
    origin: `http://127.0.0.1:${address.port}`,
    setHtml: value => { currentHtml = value },
    close: () => new Promise<void>(resolveClose => server.close(() => resolveClose())),
  }
}

interface WarmCardLane {
  context: BrowserContext
  page: Page
  errors: string[]
}

interface SharedCardBrowser {
  browser: Browser
  executablePath: string
  idle: NodeJS.Timeout | null
  server: CardPageServer
  lanes: Map<string, WarmCardLane>
}

// Card rendering is latency-sensitive. A cold browser launch and a fresh Playwright page both
// cost hundreds of milliseconds here (page.route interception adds ~2s). Keep one warm browser
// plus one reusable page per device scale, and serve assets through a loopback HTTP server.
const CARD_BROWSER_IDLE_MS = 180_000
let sharedCardBrowser: SharedCardBrowser | null = null
let sharedCardBrowserLaunch: Promise<SharedCardBrowser> | null = null
let sharedCardBrowserLaunchPath = ''
let cardRenderTail: Promise<void> = Promise.resolve()

async function withCardRenderLock<T>(task: () => Promise<T>): Promise<T> {
  const previous = cardRenderTail
  let release!: () => void
  cardRenderTail = new Promise<void>(resolve => { release = resolve })
  await previous.catch(() => undefined)
  try {
    return await task()
  } finally {
    release()
  }
}

function armIdleClose(shared: NonNullable<typeof sharedCardBrowser>): void {
  if (shared.idle) clearTimeout(shared.idle)
  shared.idle = setTimeout(() => { void closeSharedCardBrowser() }, CARD_BROWSER_IDLE_MS)
  shared.idle.unref?.()
}

async function disposeSharedCardBrowser(shared: SharedCardBrowser): Promise<void> {
  if (shared.idle) clearTimeout(shared.idle)
  await shared.browser.close().catch(() => undefined)
  await shared.server.close().catch(() => undefined)
  for (const lane of shared.lanes.values()) await lane.context.close().catch(() => undefined)
  shared.lanes.clear()
}

/** Shared warm Chromium plus its loopback asset server. */
async function acquireSharedCardBrowser(executablePath: string, timeoutMs: number): Promise<SharedCardBrowser> {
  if (sharedCardBrowser?.browser.isConnected() && sharedCardBrowser.executablePath === executablePath) {
    armIdleClose(sharedCardBrowser)
    return sharedCardBrowser
  }
  if (sharedCardBrowser) {
    const stale = sharedCardBrowser
    sharedCardBrowser = null
    await disposeSharedCardBrowser(stale)
  }
  if (sharedCardBrowserLaunch && sharedCardBrowserLaunchPath === executablePath) return sharedCardBrowserLaunch
  if (sharedCardBrowserLaunch) await sharedCardBrowserLaunch.catch(() => undefined)
  sharedCardBrowserLaunchPath = executablePath
  sharedCardBrowserLaunch = (async () => {
    const browser = await chromium.launch({
      executablePath, headless: true, timeout: timeoutMs,
      args: ['--disable-gpu', '--hide-scrollbars', '--force-color-profile=srgb'],
    })
    if (!browser.isConnected()) throw new Error('card browser disconnected during warm-up')
    let server: CardPageServer
    try {
      server = await startCardPageServer()
    } catch (error) {
      await browser.close().catch(() => undefined)
      throw error
    }
    const shared: SharedCardBrowser = { browser, executablePath, idle: null, server, lanes: new Map() }
    sharedCardBrowser = shared
    armIdleClose(shared)
    browser.on('disconnected', () => {
      if (sharedCardBrowser !== shared) return
      sharedCardBrowser = null
      if (shared.idle) clearTimeout(shared.idle)
      void shared.server.close().catch(() => undefined)
      shared.lanes.clear()
    })
    return shared
  })().finally(() => { sharedCardBrowserLaunch = null })
  return sharedCardBrowserLaunch
}

async function getWarmCardLane(shared: SharedCardBrowser, deviceScaleFactor: number): Promise<WarmCardLane> {
  const key = String(deviceScaleFactor)
  const existing = shared.lanes.get(key)
  if (existing && !existing.page.isClosed()) return existing
  if (existing) {
    shared.lanes.delete(key)
    await existing.context.close().catch(() => undefined)
  }
  const context = await shared.browser.newContext({
    viewport: { width: SONG_CARD_WIDTH + 80, height: 960 },
    deviceScaleFactor,
    locale: 'zh-CN',
    colorScheme: 'light',
    javaScriptEnabled: true,
  })
  try {
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const lane: WarmCardLane = { context, page, errors }
    shared.lanes.set(key, lane)
    return lane
  } catch (error) {
    await context.close().catch(() => undefined)
    throw error
  }
}

interface ShotiumModule {
  start(options?: { cacheDir?: string | null }): unknown
  stop(): Promise<void>
  screenshot(options: {
    file: string
    type: 'png'
    selector: string
    omitBackground: boolean
    scale: number
    viewport: { width: number; height: number }
    pageGotoParams: { timeout: number; waitUntil: 'load' }
  }): Promise<{ image: Buffer | null; stats?: { timing?: Record<string, number> } }>
}

// Shotium renders static HTML/CSS with Blink + Skia in-process and skips V8 entirely.
// It is the primary card backend; the warm Playwright implementation above stays as a fallback.
let shotiumModule: ShotiumModule | null | undefined
let shotiumEngineStarted = false
let shotiumCardServer: Promise<CardPageServer> | null = null
let shotiumIdle: NodeJS.Timeout | null = null

function loadShotium(): ShotiumModule | null {
  if (shotiumModule !== undefined) return shotiumModule
  try {
    shotiumModule = require('@pixel.js/shotium') as ShotiumModule
  } catch {
    shotiumModule = null
  }
  return shotiumModule
}

async function getShotiumCardServer(): Promise<CardPageServer> {
  if (!shotiumCardServer) {
    shotiumCardServer = startCardPageServer().catch(error => {
      shotiumCardServer = null
      throw error
    })
  }
  return shotiumCardServer
}

function armShotiumIdle(): void {
  if (shotiumIdle) clearTimeout(shotiumIdle)
  shotiumIdle = setTimeout(() => { void closeSharedCardBrowser() }, CARD_BROWSER_IDLE_MS)
  shotiumIdle.unref?.()
}

async function closeShotium(): Promise<void> {
  if (shotiumIdle) {
    clearTimeout(shotiumIdle)
    shotiumIdle = null
  }
  if (shotiumCardServer) {
    const pending = shotiumCardServer
    shotiumCardServer = null
    await pending.then(server => server.close()).catch(() => undefined)
  }
  const api = shotiumModule
  if (api && shotiumEngineStarted) {
    shotiumEngineStarted = false
    await api.stop().catch(() => undefined)
  }
}

// The former art-directed webfonts total ~17 MB and made Shotium wait ~1s per capture.
// The flat system-font stack keeps the same glass surfaces, layout and typography scale.
const SHOTIUM_SYSTEM_FONT_CSS = '<style data-card-runtime="shotium">'
  + 'body,.container{font-family:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif !important}'
  + '.container{--font-display:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif;'
  + '--font-ui:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif;'
  + '--font-body:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif}'
  + '</style>'

function withShotiumSystemFonts(html: string): string {
  const head = html.indexOf('</head>')
  return head < 0 ? SHOTIUM_SYSTEM_FONT_CSS + html : html.slice(0, head) + SHOTIUM_SYSTEM_FONT_CSS + html.slice(head)
}

async function rasterizeSongCardHtmlWithShotium(
  html: string,
  timeoutMs: number,
  deviceScaleFactor: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (signal?.aborted) throw abortError()
  const shotium = loadShotium()
  if (!shotium) throw new Error('Shotium native module is unavailable')
  if (!shotiumEngineStarted) {
    shotium.start({ cacheDir: null })
    shotiumEngineStarted = true
  }
  const server = await getShotiumCardServer()
  server.setHtml(withShotiumSystemFonts(html))
  const result = await shotium.screenshot({
    file: `${server.origin}/rendered.html`,
    type: 'png',
    selector: '.container',
    omitBackground: true,
    scale: deviceScaleFactor,
    viewport: { width: SONG_CARD_WIDTH + 80, height: 960 },
    pageGotoParams: { timeout: timeoutMs, waitUntil: 'load' },
  })
  if (!result.image) throw new Error('Shotium did not return a PNG buffer')
  if (process.env.SHAREMUSIC_CARD_DEBUG === '1') console.warn('[sharemusic-folia] Shotium timing', result.stats?.timing)
  if (signal?.aborted) throw abortError()
  armShotiumIdle()
  return result.image
}

/** Close the warm card renderers (plugin unload / tests / idle memory release). */
export async function closeSharedCardBrowser(): Promise<void> {
  await cardRenderTail.catch(() => undefined)
  await closeShotium()
  const current = sharedCardBrowser
  sharedCardBrowser = null
  if (!current) return
  await disposeSharedCardBrowser(current)
}

/**
 * Render fully-formed ShareMusic HTML into a PNG Buffer using installed Microsoft Edge.
 * Uses an isolated Playwright context, serves only the copied local resources and captures
 * the transformed 1020px card bounds with a transparent background.
 */
async function rasterizeSongCardHtmlWithPlaywright(html: string, options: RenderSongCardOptions = {}): Promise<Buffer> {
  if (options.signal?.aborted) throw abortError()
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('timeoutMs must be a positive number')
  const deviceScaleFactor = options.deviceScaleFactor ?? 1
  if (!Number.isFinite(deviceScaleFactor) || deviceScaleFactor < 1 || deviceScaleFactor > 4) {
    throw new RangeError('deviceScaleFactor must be between 1 and 4')
  }
  const executablePath = resolveBrowserExecutable(options.executablePath)

  return withCardRenderLock(async () => {
    const shared = await acquireSharedCardBrowser(executablePath, timeoutMs)
    const lane = await getWarmCardLane(shared, deviceScaleFactor)
    const { context, page, errors: pageErrors } = lane
    const laneKey = String(deviceScaleFactor)
    context.setDefaultTimeout(timeoutMs)
    page.setDefaultTimeout(timeoutMs)
    pageErrors.length = 0
    shared.server.setHtml(html)
    const onAbort = (): void => {
      if (shared.lanes.get(laneKey) !== lane) return
      shared.lanes.delete(laneKey)
      void lane.context.close().catch(() => undefined)
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      await page.setViewportSize({ width: SONG_CARD_WIDTH + 80, height: 960 })
      await page.goto(`${shared.server.origin}/rendered.html`, { waitUntil: 'load', timeout: timeoutMs })
      await page.evaluate(async () => { await document.fonts.ready })
      await page.waitForFunction(() => {
        const images = Array.from(document.images)
        return images.length > 0 && images.every(image => image.complete && image.naturalWidth > 0)
      }, undefined, { timeout: timeoutMs })
      // The restored glass template installs its optical rim at the window load event.
      await page.waitForFunction(() => {
        const element = document.querySelector<HTMLElement>('.music_title_box')
        return Boolean(element?.style.getPropertyValue('--lg-rim'))
      }, undefined, { timeout: timeoutMs })
      await page.evaluate(() => new Promise<void>(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))))
      if (pageErrors.length) throw new Error(`card page script failed: ${pageErrors[0]}`)

      const rect = await page.locator('.container').evaluate(element => {
        const bounds = element.getBoundingClientRect()
        return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
      })
      if (!Number.isFinite(rect.height) || rect.height < 100 || rect.width < SONG_CARD_WIDTH - 1) {
        throw new Error(`unexpected card bounds: ${rect.width}x${rect.height}`)
      }
      const clipWidth = Math.ceil(rect.width)
      const clipHeight = Math.ceil(rect.height)
      await page.setViewportSize({ width: clipWidth, height: clipHeight })
      await page.evaluate(() => new Promise<void>(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))))
      if (pageErrors.length) throw new Error(`card page script failed: ${pageErrors[0]}`)
      const shot = await page.screenshot({
        type: 'png',
        omitBackground: true,
        animations: 'disabled',
        clip: { x: rect.x, y: rect.y, width: clipWidth, height: clipHeight },
      })
      armIdleClose(shared)
      return shot
    } catch (error) {
      if (shared.lanes.get(laneKey) === lane) {
        shared.lanes.delete(laneKey)
        await lane.context.close().catch(() => undefined)
      }
      if (options.signal?.aborted) throw abortError()
      throw error
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
    }
  })
}

/**
 * Render fully-formed ShareMusic HTML into a PNG Buffer.
 * Shotium is tried first (fast static Blink/Skia capture); if its optional native package
 * is unavailable or fails, the warm Playwright backend above renders the same HTML.
 * Set SHAREMUSIC_CARD_BACKEND=playwright to force the fallback or =shotium to forbid it.
 */
export async function rasterizeSongCardHtml(html: string, options: RenderSongCardOptions = {}): Promise<Buffer> {
  if (options.signal?.aborted) throw abortError()
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('timeoutMs must be a positive number')
  const deviceScaleFactor = options.deviceScaleFactor ?? 1
  if (!Number.isFinite(deviceScaleFactor) || deviceScaleFactor < 1 || deviceScaleFactor > 4) {
    throw new RangeError('deviceScaleFactor must be between 1 and 4')
  }
  const backend = (process.env.SHAREMUSIC_CARD_BACKEND ?? 'auto').trim().toLowerCase()
  if (backend !== 'playwright') {
    try {
      return await withCardRenderLock(() => rasterizeSongCardHtmlWithShotium(html, timeoutMs, deviceScaleFactor, options.signal))
    } catch (error) {
      if (options.signal?.aborted) throw abortError()
      if (backend === 'shotium') throw error
      if (process.env.SHAREMUSIC_CARD_DEBUG === '1') {
        console.warn(`[sharemusic-folia] Shotium failed; using Playwright instead: ${error instanceof Error ? error.message : String(error)}`)
      }
      await closeShotium()
    }
  }
  return rasterizeSongCardHtmlWithPlaywright(html, options)
}

/**
 * Render the selected-song record card and return its PNG plus measured size/info.
 * Throws for malformed caller cover data or browser failures; cover omission is valid.
 */
export async function renderSongCardWithInfo(input: SongCardInput, options: RenderSongCardOptions = {}): Promise<SongCardRenderResult> {
  const data = await buildSongCardData(input)
  const html = renderSongCardHtml(data)
  const buffer = await rasterizeSongCardHtml(html, options)
  const { width, height } = readPngSize(buffer)
  const info: SongCardInfo = {
    mimeType: 'image/png',
    width,
    height,
    bytes: buffer.length,
    cover: data.coverKind,
    lyricMode: data.lyricMode,
    hasLyrics: data.hasLyrics,
    isInstrumental: data.isInstrumental,
    materialIndex: data.material.index,
    source: data.source,
    themeTone: data.theme.tone === 'light' ? 'light' : 'dark',
    title: data.song.title,
    artist: data.song.artist,
    vip: data.vip,
  }
  return { buffer, width, height, mimeType: 'image/png', info, data }
}

/** Public primary API: selected-song metadata -> PNG Buffer (1020px wide, transparent rounded corners). */
export async function renderSongCard(input: SongCardInput, options: RenderSongCardOptions = {}): Promise<Buffer> {
  return (await renderSongCardWithInfo(input, options)).buffer
}

/** Convenience for pipelines that need dimensions without retaining the PNG bytes. */
export async function getSongCardSize(input: SongCardInput, options: RenderSongCardOptions = {}): Promise<SongCardSize> {
  const { width, height } = await renderSongCardWithInfo(input, options)
  return { width, height }
}
