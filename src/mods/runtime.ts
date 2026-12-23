/** Folia runtime descriptor construction, static client registration scan and content types. */

import { createHash } from 'node:crypto'
import type { ModCapabilityKind, ModRecord, ModRuntimeInfo } from './types'

export const DEFAULT_ROUTE_PREFIX = '/__sharemusic-folia/mods'

export interface ClientRegistrationScan {
  kinds: ModCapabilityKind[]
  visualizerIds: string[]
  backgroundIds: string[]
}

const VALID_REGISTRY_ID = /^[a-z0-9][a-z0-9-]*$/

/**
 * Static, non-executing scan for `visualizers.register({ id: 'x' })` and
 * `backgrounds.register({ id: 'y' })` calls (also `folium.registries.*`).
 * A renderer probe hook may replace these ids with what activate() really registers.
 */
export function scanClientRegistrations(sourceText: string): ClientRegistrationScan {
  const found: Record<ModCapabilityKind, string[]> = { visualizer: [], background: [] }
  const kinds = new Set<ModCapabilityKind>()
  if (typeof sourceText !== 'string' || sourceText.length === 0) {
    return { kinds: [], visualizerIds: [], backgroundIds: [] }
  }
  const callPattern = /\b(visualizers|backgrounds)\s*\.\s*register\s*\(\s*\{/g
  let match: RegExpExecArray | null
  while ((match = callPattern.exec(sourceText)) !== null) {
    const kind: ModCapabilityKind = match[1] === 'visualizers' ? 'visualizer' : 'background'
    kinds.add(kind)
    const start = match.index + match[0].length
    const window = sourceText.slice(start, start + 800)
    const idMatch = /(?:^|[,{\s])id\s*:\s*(['"`])([^'"`$\n\r]{1,80})\1/.exec(window)
    if (!idMatch) continue
    const id = idMatch[2]
    if (!VALID_REGISTRY_ID.test(id)) continue
    if (!found[kind].includes(id)) found[kind].push(id)
  }
  return {
    kinds: (['visualizer', 'background'] as const).filter((kind) => kinds.has(kind)),
    visualizerIds: found.visualizer,
    backgroundIds: found.background,
  }
}

export function modModes(modId: string, visualizerIds: readonly string[], backgroundIds: readonly string[]): string[] {
  return [...visualizerIds, ...backgroundIds].map((id) => `mod:${modId}:${id}`)
}

export function visualizeModes(modId: string, visualizerIds: readonly string[]): string[] {
  return visualizerIds.map((id) => `mod:${modId}:${id}`)
}

export function backgroundModesOf(modId: string, backgroundIds: readonly string[]): string[] {
  return backgroundIds.map((id) => `mod:${modId}:${id}`)
}

/** SHA-256 hex of the client entry: content-addressed module identity and ?v= tag. */
export function clientDigest(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function encodeClientPath(clientRelative: string): string {
  return clientRelative.split('/').filter(Boolean).map(encodeURIComponent).join('/')
}

export function buildModClientUrl(
  id: string,
  clientRelative: string | null,
  digest: string | null,
  base: string | null | undefined,
  routePrefix: string = DEFAULT_ROUTE_PREFIX,
): string | null {
  if (!clientRelative || !digest) return null
  const root = (base && base.trim() ? base.trim() : routePrefix).replace(/\/+$/, '')
  return `${root}/${encodeURIComponent(id)}/${encodeClientPath(clientRelative)}?v=${digest.slice(0, 16)}`
}

const UNSIGNED = Object.freeze({
  status: 'unsigned' as const,
  reason: null,
  keyId: null,
  keyLabel: null,
  signedAt: null,
})

/** Builds the Folia ModRuntimeInfo descriptor (export page modClients shape) for a loaded record. */
export function buildModRuntimeInfo(
  record: ModRecord,
  clientBaseUrl?: string | null,
  routePrefix: string = DEFAULT_ROUTE_PREFIX,
): ModRuntimeInfo | null {
  if (record.status !== 'loaded' || !record.manifest) return null
  const manifest = record.manifest
  const clientUrl = clientBaseUrl !== undefined
    ? buildModClientUrl(manifest.id, record.clientRelative, record.digest, clientBaseUrl, routePrefix)
    : record.clientUrl
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    author: manifest.author,
    description: manifest.description,
    permissions: [...manifest.permissions],
    status: 'loaded',
    error: null,
    enabled: true,
    trustStale: false,
    signature: { ...UNSIGNED },
    devSource: false,
    experimental: [...manifest.experimental],
    embedOrigins: [...manifest.embedOrigins],
    folia: manifest.folia,
    hasMain: manifest.main !== null,
    clientUrl,
    loadOrder: null,
    warnings: [],
    folium: manifest.folium,
    tier: 'user',
    kind: 'standard',
    contexts: manifest.contexts ? [...manifest.contexts] : null,
    mainState: 'none',
    uninstallable: true,
    kinds: [...record.kinds],
    visualizerIds: [...record.visualizerIds],
    backgroundIds: [...record.backgroundIds],
    modes: [...record.modes],
  }
}

const CONTENT_TYPES: Record<string, string> = {
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

export function contentTypeForPath(filePath: string): string {
  const lower = filePath.toLowerCase()
  const dot = lower.lastIndexOf('.')
  if (dot < 0) return 'application/octet-stream'
  return CONTENT_TYPES[lower.slice(dot)] ?? 'application/octet-stream'
}
