/** Safe ZIP reader/extractor for mod archives (fflate): zip-slip, symlink and zip-bomb guards. */

import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { unzipSync } from 'fflate'
import type { ModZipLimits } from './types'

export const MOD_LIMITS: Readonly<ModZipLimits> = Object.freeze({
  maxArchiveBytes: 96 * 1024 * 1024,
  maxEntries: 2000,
  maxTotalBytes: 96 * 1024 * 1024,
  maxFileBytes: 64 * 1024 * 1024,
  maxManifestBytes: 256 * 1024,
})

export function resolveZipLimits(partial?: Partial<ModZipLimits>): ModZipLimits {
  return { ...MOD_LIMITS, ...(partial ?? {}) }
}

export interface ModZipEntry {
  path: string
  segments: string[]
  bytes: Uint8Array
}

export type ModZipReadResult =
  | { ok: true; entries: ModZipEntry[] }
  | { ok: false; error: string }

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i

/** Rejects absolute/traversal/backslash/NUL/drive/ADS paths and names Windows would rewrite. */
export function isUnsafeZipPath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\')) return true
  if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)) return true
  const segments = rawPath.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.length === 0) return true
  for (const segment of segments) {
    if (segment === '..') return true
    if (segment.includes(':')) return true
    if (/[. ]$/.test(segment)) return true
    if (WINDOWS_RESERVED.test(segment)) return true
  }
  return false
}

/**
 * Inflates a ZIP in memory under the limits. Declared sizes are checked in fflate's
 * filter before each entry is inflated; real inflated bytes are checked again.
 */
export function readModZipEntries(bytes: Uint8Array | ArrayBuffer, limitsInput?: Partial<ModZipLimits>): ModZipReadResult {
  const limits = resolveZipLimits(limitsInput)
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (data.byteLength > limits.maxArchiveBytes) return { ok: false, error: 'zip-too-large' }

  let limitError: string | null = null
  let declaredTotal = 0
  let entryCount = 0
  let archive: Record<string, Uint8Array>
  try {
    archive = unzipSync(data, {
      filter: (file) => {
        if (limitError) return false
        entryCount += 1
        if (entryCount > limits.maxEntries) {
          limitError = 'zip-too-many-entries'
          return false
        }
        if (file.name.endsWith('/')) return true
        const mode = (file.attrs >>> 16) & 0o170000
        if (mode === 0o120000) {
          limitError = 'zip-symlink'
          return false
        }
        if (isUnsafeZipPath(file.name)) {
          limitError = 'zip-unsafe-path'
          return false
        }
        if (file.originalSize > limits.maxFileBytes) {
          limitError = 'zip-too-large'
          return false
        }
        declaredTotal += file.originalSize
        if (declaredTotal > limits.maxTotalBytes) {
          limitError = 'zip-too-large'
          return false
        }
        return true
      },
    })
  } catch {
    return { ok: false, error: limitError ?? 'zip-corrupt' }
  }
  if (limitError) return { ok: false, error: limitError }

  const entries: ModZipEntry[] = []
  const seen = new Set<string>()
  let inflatedTotal = 0
  for (const [rawPath, content] of Object.entries(archive)) {
    if (rawPath.endsWith('/')) continue
    if (isUnsafeZipPath(rawPath)) return { ok: false, error: 'zip-unsafe-path' }
    const segments = rawPath.split('/').filter((segment) => segment !== '' && segment !== '.')
    if (segments.length === 0) return { ok: false, error: 'zip-unsafe-path' }
    inflatedTotal += content.length
    if (content.length > limits.maxFileBytes || inflatedTotal > limits.maxTotalBytes) {
      return { ok: false, error: 'zip-too-large' }
    }
    const normalized = segments.join('/')
    if (seen.has(normalized)) return { ok: false, error: 'zip-duplicate-path' }
    seen.add(normalized)
    entries.push({ path: normalized, segments, bytes: content })
  }
  if (entries.length === 0) return { ok: false, error: 'zip-empty' }
  return { ok: true, entries }
}

export interface ModZipRootFile {
  path: string
  segments: string[]
  bytes: Uint8Array
}

export type ModZipRootResult =
  | { ok: true; rootDepth: number; manifestEntry: ModZipEntry; files: ModZipRootFile[] }
  | { ok: false; error: string }

/** Finds the mod root: mod.json at the archive root, or under exactly one top-level folder. */
export function resolveModZipRoot(entries: ModZipEntry[]): ModZipRootResult {
  const manifests = entries.filter((entry) => entry.segments[entry.segments.length - 1] === 'mod.json')
  if (manifests.length === 0) return { ok: false, error: 'zip-no-manifest' }
  let rootDepth = 0
  let rootFirst: string | null = null
  if (!manifests.some((entry) => entry.segments.length === 1)) {
    const roots = new Set(manifests.map((entry) => entry.segments[0]))
    if (roots.size !== 1) return { ok: false, error: 'zip-ambiguous-root' }
    rootDepth = 1
    rootFirst = [...roots][0]
  }
  const manifestEntry = manifests.find((entry) => (
    entry.segments.length === rootDepth + 1
    && (rootDepth === 0 || entry.segments[0] === rootFirst)
  ))
  if (!manifestEntry) return { ok: false, error: 'zip-no-manifest' }

  const files: ModZipRootFile[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    if (rootDepth === 1 && entry.segments[0] !== rootFirst) continue
    const segments = entry.segments.slice(rootDepth)
    if (segments.length === 0) continue
    const relative = segments.join('/')
    if (seen.has(relative)) return { ok: false, error: 'zip-duplicate-path' }
    seen.add(relative)
    files.push({ path: relative, segments, bytes: entry.bytes })
  }
  return { ok: true, rootDepth, manifestEntry, files }
}

function cleanup(directory: string): void {
  try {
    fs.rmSync(directory, { recursive: true, force: true })
  } catch {
    // best-effort cleanup of staging only
  }
}

export type ModZipExtractResult =
  | { ok: true; dirPath: string; files: string[] }
  | { ok: false; error: string }

/** Writes resolved root files into a staging dir, then swaps it over destDir. */
export function extractModZipEntries(root: Extract<ModZipRootResult, { ok: true }>, destDir: string): ModZipExtractResult {
  const parent = path.dirname(destDir)
  const staging = path.join(parent, `.staging-${process.pid}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`)
  try {
    fs.mkdirSync(parent, { recursive: true })
    cleanup(staging)
    fs.mkdirSync(staging, { recursive: true })
    for (const file of root.files) {
      const target = path.resolve(staging, ...file.segments)
      if (!target.startsWith(staging + path.sep)) {
        cleanup(staging)
        return { ok: false, error: 'zip-unsafe-path' }
      }
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, file.bytes)
    }
    cleanup(destDir)
    fs.renameSync(staging, destDir)
    return { ok: true, dirPath: destDir, files: root.files.map((file) => file.path) }
  } catch {
    cleanup(staging)
    return { ok: false, error: 'zip-extract-failed' }
  }
}

/** Convenience composite: read + resolve root + safe extract. */
export function safeExtractModZip(
  bytes: Uint8Array | ArrayBuffer,
  destDir: string,
  limitsInput?: Partial<ModZipLimits>,
): ModZipExtractResult {
  const read = readModZipEntries(bytes, limitsInput)
  if (!read.ok) return read
  const root = resolveModZipRoot(read.entries)
  if (!root.ok) return root
  return extractModZipEntries(root, destDir)
}
