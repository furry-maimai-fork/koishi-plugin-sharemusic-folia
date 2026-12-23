import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Directory containing the copied, runtime-required original ShareMusic resources. */
export const CARD_ASSET_ROOT = resolve(__dirname, '..', '..', 'assets', 'sharemusic-card')
export const CARD_RESOURCE_ROOT = join(CARD_ASSET_ROOT, 'resources')

/** Virtual same-origin URL used only inside the isolated Playwright page. */
export const CARD_PAGE_ORIGIN = 'http://sharemusic-card.local'
export const CARD_PLURESPATH = `${CARD_PAGE_ORIGIN}/resources/`

export const CARD_TEMPLATE_PLAYING = join(CARD_RESOURCE_ROOT, 'music', 'html', 'playing.html')
export const CARD_LAYOUT_DEFAULT = join(CARD_RESOURCE_ROOT, 'common', 'html', 'default.html')
export const CARD_LAYOUT_MUSIC = join(CARD_RESOURCE_ROOT, 'common', 'html', 'music.html')

export const CARD_CSS_TEMPLATE_WIDTH = 680
export const CARD_TEMPLATE_SCALE = 1.5
export const SONG_CARD_WIDTH = Math.round(CARD_CSS_TEMPLATE_WIDTH * CARD_TEMPLATE_SCALE)

const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]

/** Resolve Edge using an explicit override first, then standard install paths. */
export function resolveBrowserExecutable(explicitPath?: string): string {
  if (explicitPath) {
    if (!existsSync(explicitPath)) throw new Error(`Chromium/Edge executable not found: ${explicitPath}`)
    return explicitPath
  }
  const configured = process.env.SHAREMUSIC_CARD_BROWSER || process.env.EDGE_PATH
  if (configured) {
    if (!existsSync(configured)) throw new Error(`Configured Chromium/Edge executable not found: ${configured}`)
    return configured
  }
  for (const candidate of EDGE_CANDIDATES) {
    if (existsSync(candidate)) return candidate
  }
  for (const candidate of [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/microsoft-edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error('Microsoft Edge was not found in its standard location. Pass options.executablePath or set SHAREMUSIC_CARD_BROWSER.')
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
}

export function contentTypeFor(filePath: string): string {
  const dot = filePath.lastIndexOf('.')
  return (dot >= 0 ? MIME_TYPES[filePath.slice(dot).toLowerCase()] : undefined) || 'application/octet-stream'
}
