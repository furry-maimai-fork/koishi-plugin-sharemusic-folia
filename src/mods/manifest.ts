/** Pure mod.json validation (folium 1, and export-client folium 2) plus Folia host-version range checks. */

import type { ModManifest, ModManifestValidation } from './types'

export const MOD_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
export const REGISTRY_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/
export const DEFAULT_HOST_VERSION = '0.8.3'

/** Permissions declared by folia-major's foliumShared.json. Anything else fails closed. */
export const KNOWN_PERMISSIONS: ReadonlySet<string> = new Set([
  'filesystem.data',
  'playback.read',
  'playback.control',
  'playback.queue',
  'equalizer.control',
  'visualizer.renderQuality',
  'visualizer.mode',
  'visualizer.tuning',
  'visualizer.beatEffects',
  'visualizer.background',
  'visualizer.animationIntensity',
  'visualizer.scene',
  'theme.write',
  'render.export',
  'net.fetch',
  'net.embed',
  'stageLayers',
  'platform.netease.read',
  'platform.netease.write',
])

export const KNOWN_EXPERIMENTAL: ReadonlySet<string> = new Set([
  'omni.providers',
  'omni.hooks',
  'ponder.targets',
  'player.layout',
  'remote.actions',
  'platform.raw',
])

const MANIFEST_FIELDS = new Set([
  'folium', 'id', 'name', 'version', 'author', 'description', 'main', 'client',
  'depends', 'permissions', 'experimental', 'embedOrigins', 'folia', 'preview',
  'repository', 'bugs', 'contexts',
])

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

const isNonEmptyString = (value: unknown): value is string => (
  typeof value === 'string' && value.trim().length > 0
)

/** A relative path inside a mod directory: no traversal, backslash, absolute path, drive or NUL. */
export function isSafeModPath(value: unknown): value is string {
  return isNonEmptyString(value)
    && !value.includes('..')
    && !value.includes('\\')
    && !value.includes('\0')
    && !value.startsWith('/')
    && !/^[a-zA-Z]:/.test(value)
}

export interface SemVer {
  major: number
  minor: number
  patch: number
}

export function parseSemver(version: unknown): SemVer | null {
  const match = /^([0-9]+)\.([0-9]+)\.([0-9]+)$/.exec(String(version ?? '').trim())
  if (!match) return null
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) }
}

function compareVersions(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  return a.patch - b.patch
}

/** Running host version; a `-alpha.1` / `+build` suffix keeps the base x.y.z interfaces. */
export function parseHostVersion(version: unknown): SemVer | null {
  return parseSemver(String(version ?? '').trim().replace(/^([0-9]+\.[0-9]+\.[0-9]+)[-+][0-9A-Za-z.+-]+$/, '$1'))
}

export type HostRangeOperator = '>=' | '>' | '<=' | '<' | '=' | '^'

export interface HostRangeComparator {
  operator: HostRangeOperator
  version: SemVer
}

const HOST_COMPARATOR_PATTERN = /^(>=|>|<=|<|=|\^)?([0-9]+\.[0-9]+\.[0-9]+)$/

/** Parses space-separated comparators (" >=0.8.2 <0.9.0 "); '*' is the empty list; invalid is null. */
export function parseFoliumHostRange(range: unknown): HostRangeComparator[] | null {
  if (typeof range !== 'string' || range.trim().length === 0) return null
  const trimmed = range.trim()
  if (trimmed === '*') return []
  const comparators: HostRangeComparator[] = []
  for (const token of trimmed.split(/\s+/)) {
    const match = HOST_COMPARATOR_PATTERN.exec(token)
    if (!match) return null
    const version = parseSemver(match[2])
    if (!version) return null
    comparators.push({ operator: (match[1] ?? '=') as HostRangeOperator, version })
  }
  return comparators
}

/** Whether `version` satisfies a Folia host range ("folia" in mod.json). */
export function satisfiesFoliaRange(version: string, range: string | null | undefined): boolean {
  if (range === null || range === undefined) return true
  const comparators = parseFoliumHostRange(range)
  const parsed = parseHostVersion(version)
  if (!comparators || !parsed) return false
  return comparators.every(({ operator, version: bound }) => {
    const order = compareVersions(parsed, bound)
    switch (operator) {
      case '>=': return order >= 0
      case '>': return order > 0
      case '<=': return order <= 0
      case '<': return order < 0
      case '^': return order >= 0 && parsed.major === bound.major
      default: return order === 0
    }
  })
}

function isHttpsOrigin(value: unknown): boolean {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value
  } catch {
    return false
  }
}

function isHttpsLink(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

function parseDependency(raw: unknown): { ok: true; id: string; range: string | null } | { ok: false; error: string } {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, error: `invalid dependency entry ${JSON.stringify(raw)}` }
  }
  const at = raw.lastIndexOf('@')
  if (at <= 0) return { ok: true, id: raw.trim(), range: null }
  const id = raw.slice(0, at).trim()
  const range = raw.slice(at + 1).trim()
  if (!MOD_ID_PATTERN.test(id)) return { ok: false, error: `invalid dependency id in "${raw}"` }
  if (range !== '*' && !/^\^[0-9]+\.[0-9]+\.[0-9]+$/.test(range)) {
    return { ok: false, error: `unsupported version range "${range}" in "${raw}"` }
  }
  return { ok: true, id, range }
}

/** Validates a raw mod.json value. Never throws; returns a deterministic error list. */
export function validateModManifest(raw: unknown): ModManifestValidation {
  if (!isRecord(raw)) return { ok: false, errors: ['manifest root must be a JSON object'] }
  const errors: string[] = []

  for (const field of Object.keys(raw)) {
    if (!MANIFEST_FIELDS.has(field) && raw[field] !== undefined) {
      errors.push(`unknown field "${field}"`)
    }
  }

  const folium = raw.folium
  if (folium !== 1 && folium !== 2) {
    errors.push(`unsupported folium version ${JSON.stringify(folium)}; this registry loads folium 1 and client-only folium 2`)
  }

  // Folium 2 metadata used by current visualizer mods. Source mods (sources/secrets/native/etc.)
  // need main-process host services that this export-only registry does not provide, so those
  // fields deliberately remain rejected instead of being silently ignored.
  for (const field of ['repository', 'bugs'] as const) {
    const value = raw[field]
    if (value === undefined) continue
    if (folium !== 2) errors.push(`"${field}" needs "folium": 2`)
    else if (!isHttpsLink(value)) errors.push(`mod.${field} must be an https link without credentials`)
  }
  let contexts: Array<'main' | 'export'> | null = null
  if (raw.contexts !== undefined) {
    if (folium !== 2) {
      errors.push('"contexts" needs "folium": 2')
    } else if (
      !Array.isArray(raw.contexts)
      || raw.contexts.length === 0
      || !raw.contexts.every((context): context is 'main' | 'export' => context === 'main' || context === 'export')
    ) {
      errors.push('mod.contexts must be a non-empty list of "main" and/or "export"')
    } else {
      contexts = [...new Set(raw.contexts)]
    }
  }

  const id = raw.id
  if (!isNonEmptyString(id) || !MOD_ID_PATTERN.test(id)) {
    errors.push('mod.id is required and must match /^[a-z0-9][a-z0-9-]*$/')
  } else if (id.length > 64) {
    errors.push('mod.id is limited to 64 characters')
  }

  const name = raw.name
  if (!isNonEmptyString(name)) errors.push('mod.name is required')
  else if (name.length > 64) errors.push('mod.name is limited to 64 characters')

  if (!parseSemver(raw.version)) errors.push('mod.version must be a semantic version like 1.2.3')

  for (const field of ['author', 'description'] as const) {
    const value = raw[field]
    if (value !== undefined && value !== null && typeof value !== 'string') {
      errors.push(`mod.${field} must be a string`)
    }
  }

  const main = raw.main ?? null
  const client = raw.client ?? null
  if (main === null && client === null) {
    errors.push('a mod needs at least one entry: "main" (Node) or "client" (renderer)')
  }
  if (main !== null && (
    !isNonEmptyString(main) || /[\\/]/.test(main) || !/\.c?js$/.test(main) || main.includes('..')
  )) {
    errors.push('mod.main must be a single .cjs/.js file name inside the mod directory')
  }
  if (client !== null && (!isSafeModPath(client) || !/\.m?js$/.test(client))) {
    errors.push('mod.client must be a relative .mjs/.js path inside the mod directory')
  }
  const preview = raw.preview ?? null
  if (preview !== null && (!isSafeModPath(preview) || !/\.(png|jpe?g|webp)$/i.test(preview))) {
    errors.push('mod.preview must be a relative .png/.jpg/.webp path inside the mod directory')
  }

  const dependsRaw = raw.depends ?? []
  const depends: string[] = []
  if (!Array.isArray(dependsRaw) || !dependsRaw.every((item) => typeof item === 'string')) {
    errors.push('mod.depends must be a list of dependency strings')
  } else {
    const seen = new Set<string>()
    for (const dependency of dependsRaw) {
      const parsed = parseDependency(dependency)
      if (!parsed.ok) {
        errors.push(parsed.error)
        continue
      }
      if (seen.has(parsed.id)) {
        errors.push(`duplicate dependency "${parsed.id}"`)
        continue
      }
      seen.add(parsed.id)
      depends.push(dependency)
    }
  }

  const permissionsRaw = raw.permissions ?? []
  const permissions: string[] = []
  if (!Array.isArray(permissionsRaw) || !permissionsRaw.every((item) => typeof item === 'string')) {
    errors.push('mod.permissions must be a list of permission ids')
  } else {
    const seen = new Set<string>()
    for (const permission of permissionsRaw) {
      if (!KNOWN_PERMISSIONS.has(permission)) {
        errors.push(`unknown or unsupported permission ${String(permission)}`)
        continue
      }
      if (seen.has(permission)) {
        errors.push(`duplicate permission "${permission}"`)
        continue
      }
      seen.add(permission)
      permissions.push(permission)
    }
  }

  const experimentalRaw = raw.experimental ?? []
  const experimental: string[] = []
  if (!Array.isArray(experimentalRaw) || !experimentalRaw.every((item) => typeof item === 'string')) {
    errors.push('mod.experimental must be a list of experimental feature ids')
  } else {
    for (const feature of experimentalRaw) {
      if (!KNOWN_EXPERIMENTAL.has(feature)) errors.push(`unknown experimental feature ${String(feature)}`)
      else experimental.push(feature)
    }
  }

  const embedOriginsRaw = raw.embedOrigins ?? []
  const embedOrigins: string[] = []
  if (!Array.isArray(embedOriginsRaw) || !embedOriginsRaw.every((item) => typeof item === 'string')) {
    errors.push('mod.embedOrigins must be a list of https origins')
  } else {
    for (const origin of embedOriginsRaw) {
      if (!isHttpsOrigin(origin)) errors.push(`embedOrigins entry ${JSON.stringify(origin)} must be a bare https origin like "https://example.com"`)
      else embedOrigins.push(origin)
    }
    if (embedOrigins.length > 0 && !permissions.includes('net.embed')) {
      errors.push('embedOrigins requires the net.embed permission')
    }
  }

  const foliaRaw = raw.folia ?? null
  if (foliaRaw !== null && parseFoliumHostRange(foliaRaw) === null) {
    errors.push(`mod.folia ${JSON.stringify(foliaRaw)} is not a supported version range (e.g. ">=0.7.0 <0.8.0")`)
  }

  if (errors.length > 0) return { ok: false, errors }

  const manifest: ModManifest = {
    folium: folium as 1 | 2,
    id: id as string,
    name: (name as string).trim(),
    version: String(raw.version).trim(),
    author: typeof raw.author === 'string' ? raw.author : null,
    description: typeof raw.description === 'string' ? raw.description : null,
    main: typeof main === 'string' ? main : null,
    client: typeof client === 'string' ? client : null,
    depends,
    permissions,
    experimental,
    embedOrigins,
    folia: typeof foliaRaw === 'string' ? foliaRaw.trim() : null,
    preview: typeof preview === 'string' ? preview : null,
    repository: isHttpsLink(raw.repository) ? raw.repository : null,
    bugs: isHttpsLink(raw.bugs) ? raw.bugs : null,
    contexts,
  }
  return { ok: true, value: manifest }
}
