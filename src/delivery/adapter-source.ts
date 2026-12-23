/** Convert local media paths into data URLs that adapter-qq-crack can read without Cordis HTTP's Windows-path bug. */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { h } from 'koishi'

const MIME_BY_TYPE: Record<string, string> = {
  video: 'video/mp4',
  audio: 'audio/mpeg',
  image: 'image/png',
  img: 'image/png',
  file: 'application/octet-stream',
}

/**
 * adapter-qq-crack's sendFile() recognizes `data:<mime>;base64,...` before its
 * `ctx.http.file()` local branch. Cordis HTTP classifies a Windows path as a
 * `d:` URL and then calls fetch('d:\\...'), which fails before any QQ request.
 * Inlining bytes keeps adapter behavior (chunkedUpload with Buffer) intact.
 *
 * Existing data: URLs and http(s) sources are returned unchanged.
 */
export function inlineLocalMediaForQqAdapter<Element extends h>(element: Element, fallbackFilename?: string): Element {
  const type = element.type
  if (!['video', 'file', 'audio', 'image', 'img'].includes(type)) return element
  const attrs = element.attrs as Record<string, any>
  const raw = attrs.src ?? attrs.url
  if (typeof raw !== 'string' || !raw) return element
  if (/^https?:\/\//i.test(raw) || /^data:/i.test(raw)) return element
  let localPath = raw
  if (/^file:\/\//i.test(raw)) {
    try { localPath = fileURLToPath(raw) } catch { return element }
  }
  let bytes: Buffer
  try {
    bytes = fs.readFileSync(localPath)
  } catch (error) {
    throw new Error(`交付前读取本地成片失败：${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  const mime = MIME_BY_TYPE[type] ?? 'application/octet-stream'
  const filename = attrs.filename || attrs.title || attrs.name || fallbackFilename || path.basename(localPath)
  const next = {
    src: `data:${mime};base64,${bytes.toString('base64')}`,
    ...(filename ? { filename } : {}),
  }
  // video needs the explicit .mp4 filename too: adapter otherwise invents "file_<timestamp>" without extension.
  return h(type, next) as Element
}
