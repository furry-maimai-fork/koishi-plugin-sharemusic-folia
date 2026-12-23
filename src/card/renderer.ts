import template from 'art-template'
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright-core'
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import {
  CARD_CSS_TEMPLATE_WIDTH,
  CARD_PAGE_ORIGIN,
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

async function serveCardAsset(route: Route, html: string): Promise<void> {
  const request = route.request()
  if (request.method() !== 'GET') {
    await route.fulfill({ status: 405, body: 'Method Not Allowed' })
    return
  }
  let url: URL
  try {
    url = new URL(request.url())
  } catch {
    await route.fulfill({ status: 400, body: 'Bad Request' })
    return
  }
  if (url.origin !== CARD_PAGE_ORIGIN) {
    await route.abort()
    return
  }
  if (url.pathname === '/rendered.html') {
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
    return
  }
  if (url.pathname === '/favicon.ico') {
    await route.fulfill({ status: 204, body: '' })
    return
  }
  if (!url.pathname.startsWith('/resources/')) {
    await route.fulfill({ status: 404, body: 'Not Found' })
    return
  }
  let relativePath: string
  try {
    relativePath = decodeURIComponent(url.pathname.slice('/resources/'.length))
  } catch {
    await route.fulfill({ status: 400, body: 'Bad Request' })
    return
  }
  const filePath = resolve(CARD_RESOURCE_ROOT, relativePath)
  if (!filePath.startsWith(`${CARD_RESOURCE_ROOT}${sep}`)) {
    await route.fulfill({ status: 403, body: 'Forbidden' })
    return
  }
  try {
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
    await route.fulfill({
      status: 200,
      contentType: cached.contentType,
      body: cached.bytes,
      headers: { 'cache-control': 'no-store' },
    })
  } catch {
    await route.fulfill({ status: 404, body: 'Not Found' })
  }
}

async function closeQuietly(_browser: Browser | undefined, context: BrowserContext | undefined): Promise<void> {
  if (context) await context.close().catch(() => {})
}

// Card rendering is latency-sensitive and previously paid a full Chromium cold launch for every
// card. Keep one warm browser per plugin process; each render still gets a fresh isolated context
// and its own local-only router. Idle shutdown releases memory after a quiet period.
const CARD_BROWSER_IDLE_MS = 180_000
let sharedCardBrowser: { browser: Browser; executablePath: string; idle: NodeJS.Timeout | null } | null = null
let sharedCardBrowserLaunch: Promise<Browser> | null = null
let sharedCardBrowserLaunchPath = ''

function armIdleClose(shared: NonNullable<typeof sharedCardBrowser>): void {
  if (shared.idle) clearTimeout(shared.idle)
  shared.idle = setTimeout(() => { void closeSharedCardBrowser() }, CARD_BROWSER_IDLE_MS)
  shared.idle.unref?.()
}

/** Shared warm Chromium for card screenshots. Returns in ~tens of ms instead of a cold launch. */
async function acquireSharedCardBrowser(executablePath: string, timeoutMs: number): Promise<Browser> {
  if (sharedCardBrowser?.browser.isConnected() && sharedCardBrowser.executablePath === executablePath) {
    armIdleClose(sharedCardBrowser)
    return sharedCardBrowser.browser
  }
  if (sharedCardBrowser) await closeSharedCardBrowser()
  if (sharedCardBrowserLaunch && sharedCardBrowserLaunchPath === executablePath) return sharedCardBrowserLaunch
  if (sharedCardBrowserLaunch) await sharedCardBrowserLaunch.catch(() => undefined)
  sharedCardBrowserLaunchPath = executablePath
  sharedCardBrowserLaunch = chromium.launch({
    executablePath, headless: true, timeout: timeoutMs,
    args: ['--disable-gpu', '--hide-scrollbars', '--force-color-profile=srgb'],
  }).then(browser => {
    if (!browser.isConnected()) throw new Error('card browser disconnected during warm-up')
    sharedCardBrowser = { browser, executablePath, idle: null }
    armIdleClose(sharedCardBrowser)
    browser.on('disconnected', () => { if (sharedCardBrowser?.browser === browser) sharedCardBrowser = null })
    return browser
  }).finally(() => { sharedCardBrowserLaunch = null })
  return sharedCardBrowserLaunch
}

/** Close the warm card browser (plugin unload / tests / idle memory release). */
export async function closeSharedCardBrowser(): Promise<void> {
  const current = sharedCardBrowser
  sharedCardBrowser = null
  if (!current) return
  if (current.idle) clearTimeout(current.idle)
  await current.browser.close().catch(() => undefined)
}

/**
 * Render fully-formed ShareMusic HTML into a PNG Buffer using installed Microsoft Edge.
 * Uses an isolated Playwright context, serves only the copied local resources and captures
 * the transformed 1020px card bounds with a transparent background.
 */
export async function rasterizeSongCardHtml(html: string, options: RenderSongCardOptions = {}): Promise<Buffer> {
  if (options.signal?.aborted) throw abortError()
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('timeoutMs must be a positive number')
  const deviceScaleFactor = options.deviceScaleFactor ?? 1
  if (!Number.isFinite(deviceScaleFactor) || deviceScaleFactor < 1 || deviceScaleFactor > 4) {
    throw new RangeError('deviceScaleFactor must be between 1 and 4')
  }
  const executablePath = resolveBrowserExecutable(options.executablePath)

  let browser: Browser | undefined
  let context: BrowserContext | undefined
  let page: Page | undefined
  const onAbort = (): void => { void context?.close().catch(() => {}) }
  options.signal?.addEventListener('abort', onAbort, { once: true })

  try {
    browser = await acquireSharedCardBrowser(executablePath, timeoutMs)
    context = await browser.newContext({
      viewport: { width: SONG_CARD_WIDTH + 80, height: 960 },
      deviceScaleFactor,
      locale: 'zh-CN',
      colorScheme: 'light',
      javaScriptEnabled: true,
    })
    context.setDefaultTimeout(timeoutMs)
    page = await context.newPage()
    page.setDefaultTimeout(timeoutMs)
    const pageErrors: string[] = []
    page.on('pageerror', error => pageErrors.push(error.message))
    await page.route('**/*', route => serveCardAsset(route, html))

    await page.goto(`${CARD_PAGE_ORIGIN}/rendered.html`, { waitUntil: 'load', timeout: timeoutMs })
    await page.evaluate(async () => { await document.fonts.ready })
    await page.waitForFunction(() => {
      const images = Array.from(document.images)
      return images.length > 0 && images.every(image => image.complete && image.naturalWidth > 0)
    }, undefined, { timeout: timeoutMs })
    // Upstream's inline optical script installs --lg-rim at the window load event.
    // On the target Edge build it is synchronous; wait for it explicitly so paint matches.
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
    return await page.screenshot({
      type: 'png',
      omitBackground: true,
      animations: 'disabled',
      clip: { x: rect.x, y: rect.y, width: clipWidth, height: clipHeight },
    })
  } catch (error) {
    if (options.signal?.aborted) throw abortError()
    throw error
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
    await closeQuietly(browser, context)
  }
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
