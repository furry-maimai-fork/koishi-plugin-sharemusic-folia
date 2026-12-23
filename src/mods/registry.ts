/** Local mod repository: discovers mod directories/ZIPs, validates folium:1 manifests, probes and serves clients. */

import fs from 'node:fs'
import path from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import {
  DEFAULT_HOST_VERSION,
  isSafeModPath,
  parseFoliumHostRange,
  satisfiesFoliaRange,
  validateModManifest,
} from './manifest'
import {
  DEFAULT_ROUTE_PREFIX,
  backgroundModesOf,
  buildModClientUrl,
  buildModRuntimeInfo,
  clientDigest,
  contentTypeForPath,
  scanClientRegistrations,
  visualizeModes,
} from './runtime'
import type {
  ModCapabilityKind,
  ModHttpResponse,
  ModManifest,
  ModProbeResult,
  ModRecord,
  ModRegistryOptions,
  ModRegistrySnapshot,
  ModRuntimeInfo,
  ModSourceRef,
  ModZipLimits,
} from './types'
import {
  extractModZipEntries,
  readModZipEntries,
  resolveModZipRoot,
  resolveZipLimits,
} from './zip'

const REGISTRY_ID = /^[a-z0-9][a-z0-9-]*$/

function isDirectory(child: fs.Dirent): boolean {
  if (child.isDirectory()) return true
  if (child.isSymbolicLink()) {
    try {
      return fs.statSync(child.parentPath ? path.join(child.parentPath, child.name) : child.name).isDirectory()
    } catch {
      return false
    }
  }
  return false
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Finds the mod root of a directory entry like Folia: mod.json in it, or in exactly one subfolder. */
export function resolveModRoot(entryDirectory: string): string {
  if (fs.existsSync(path.join(entryDirectory, 'mod.json'))) return entryDirectory
  let children: fs.Dirent[] = []
  try {
    children = fs.readdirSync(entryDirectory, { withFileTypes: true })
  } catch {
    return entryDirectory
  }
  const candidates = children
    .filter((child) => !child.name.startsWith('.') && child.isDirectory())
    .map((child) => path.join(entryDirectory, child.name))
    .filter((childDirectory) => fs.existsSync(path.join(childDirectory, 'mod.json')))
  return candidates.length === 1 ? candidates[0] : entryDirectory
}

function resolveInside(baseDir: string, relative: string): string | null {
  if (!isSafeModPath(relative)) return null
  const base = path.resolve(baseDir)
  const target = path.resolve(base, ...relative.split('/'))
  if (target === base || !target.startsWith(base + path.sep)) return null
  return target
}

function safeZipDirName(fileName: string): string {
  const base = fileName.replace(/\.zip$/i, '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '')
  return base.length > 0 ? base : 'mod'
}

function cleanIds(ids: unknown): string[] | null {
  if (!Array.isArray(ids)) return null
  const out: string[] = []
  for (const id of ids) {
    if (typeof id !== 'string' || !REGISTRY_ID.test(id) || out.includes(id)) continue
    out.push(id)
  }
  return out
}

function cleanKinds(kinds: unknown): ModCapabilityKind[] | null {
  if (!Array.isArray(kinds)) return null
  const out: ModCapabilityKind[] = []
  for (const kind of kinds) {
    if ((kind === 'visualizer' || kind === 'background') && !out.includes(kind)) out.push(kind)
  }
  return out
}

export class ModRegistry {
  readonly modsDir: string
  readonly cacheDir: string
  readonly routePrefix: string
  readonly hostVersion: string
  readonly debounceMs: number
  readonly autoWatch: boolean

  private readonly probeFn: ModRegistryOptions['probe']
  private readonly onChange: ModRegistryOptions['onChange']
  private readonly logger: Pick<Console, 'warn' | 'error'>
  private readonly limits: ModZipLimits
  private clientBaseUrl: string | null
  private snapshot: ModRegistrySnapshot
  private revision = 0
  private scanning: Promise<ModRegistrySnapshot> | null = null
  private pendingRescan = false
  private watcher: fs.FSWatcher | null = null
  private watchTimer: NodeJS.Timeout | null = null
  private disposed = false

  constructor(options: ModRegistryOptions) {
    this.modsDir = path.resolve(options.modsDir)
    this.cacheDir = path.resolve(options.cacheDir ?? path.join(this.modsDir, '.extracted'))
    const prefix = options.routePrefix ?? DEFAULT_ROUTE_PREFIX
    this.routePrefix = prefix.startsWith('/') ? prefix.replace(/\/+$/, '') || '/' : `/${prefix.replace(/\/+$/, '')}`
    this.hostVersion = options.hostVersion ?? DEFAULT_HOST_VERSION
    this.autoWatch = options.autoWatch ?? false
    this.debounceMs = options.debounceMs ?? 250
    this.probeFn = options.probe
    this.onChange = options.onChange
    this.logger = options.logger ?? console
    this.limits = resolveZipLimits(options.limits)
    this.clientBaseUrl = options.clientBaseUrl ? options.clientBaseUrl.trim().replace(/\/+$/, '') : null
    this.snapshot = {
      revision: 0,
      scannedAt: 0,
      modsDir: this.modsDir,
      mods: [],
      records: [],
      counts: { total: 0, loaded: 0, errors: 0 },
      visualizerModes: [],
      backgroundModes: [],
    }
  }

  /** Initial scan, then starts fs.watch when autoWatch is enabled. */
  async start(): Promise<ModRegistrySnapshot> {
    const snapshot = await this.scan()
    if (this.autoWatch) this.startWatch()
    return snapshot
  }

  list(): ModRuntimeInfo[] {
    return [...this.snapshot.mods]
  }

  getSnapshot(): ModRegistrySnapshot {
    return this.snapshot
  }

  getRecord(id: string): ModRecord | undefined {
    return this.snapshot.records.find((record) => record.id === id)
  }

  clientUrlOf(id: string): string | null {
    return this.snapshot.mods.find((mod) => mod.id === id)?.clientUrl ?? null
  }

  /** Total archive-size check before reading a ZIP file into memory. */
  scan(): Promise<ModRegistrySnapshot> {
    if (this.scanning) return this.scanning
    const run: Promise<ModRegistrySnapshot> = this.doScan().finally(() => {
      if (this.scanning === run) this.scanning = null
      if (this.pendingRescan && !this.disposed) {
        this.pendingRescan = false
        queueMicrotask(() => {
          void this.scan().catch((error) => this.logger.warn('[sharemusic-folia] mods rescan failed', error))
        })
      }
    })
    this.scanning = run
    return run
  }

  refresh(): Promise<ModRegistrySnapshot> {
    return this.scan()
  }

  /** Updates the absolute base URL used in clientUrl without re-reading mods. */
  setClientBaseUrl(baseUrl: string | null): ModRegistrySnapshot {
    this.clientBaseUrl = baseUrl && baseUrl.trim() ? baseUrl.trim().replace(/\/+$/, '') : null
    for (const record of this.snapshot.records) {
      if (record.status !== 'loaded' || !record.manifest) continue
      record.clientUrl = buildModClientUrl(record.id, record.clientRelative, record.digest, this.clientBaseUrl, this.routePrefix)
      record.descriptor = buildModRuntimeInfo(record, this.clientBaseUrl, this.routePrefix)
    }
    return this.publish(this.snapshot.records)
  }

  dispose(): void {
    this.disposed = true
    if (this.watchTimer) {
      clearTimeout(this.watchTimer)
      this.watchTimer = null
    }
    try {
      this.watcher?.close()
    } catch {
      // ignore close errors
    }
    this.watcher = null
  }

  private publish(records: ModRecord[]): ModRegistrySnapshot {
    const sorted = [...records].sort((a, b) => (
      a.id.localeCompare(b.id) || String(a.source.path).localeCompare(String(b.source.path))
    ))
    const mods: ModRuntimeInfo[] = []
    const visualizerModes: string[] = []
    const backgroundModes: string[] = []
    for (const record of sorted) {
      if (record.status !== 'loaded' || !record.descriptor) continue
      if (record.descriptor.clientUrl) mods.push(record.descriptor)
      visualizerModes.push(...visualizeModes(record.id, record.visualizerIds))
      backgroundModes.push(...backgroundModesOf(record.id, record.backgroundIds))
    }
    this.revision += 1
    const snapshot: ModRegistrySnapshot = {
      revision: this.revision,
      scannedAt: Date.now(),
      modsDir: this.modsDir,
      mods,
      records: sorted,
      counts: {
        total: sorted.length,
        loaded: sorted.filter((record) => record.status === 'loaded').length,
        errors: sorted.filter((record) => record.status === 'error').length,
      },
      visualizerModes,
      backgroundModes,
    }
    this.snapshot = snapshot
    if (!this.disposed && this.onChange) {
      try {
        this.onChange(snapshot)
      } catch (error) {
        this.logger.warn('[sharemusic-folia] mods onChange callback failed', error)
      }
    }
    return snapshot
  }

  private async doScan(): Promise<ModRegistrySnapshot> {
    try {
      fs.mkdirSync(this.modsDir, { recursive: true })
    } catch {
      // readdir below reports the missing directory as empty
    }
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(this.modsDir, { withFileTypes: true })
    } catch {
      entries = []
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))

    const records: ModRecord[] = []
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const fullPath = path.join(this.modsDir, entry.name)
      try {
        if (isDirectory(entry)) {
          records.push(await this.evaluateDirectory(fullPath, entry.name))
        } else if (entry.name.toLowerCase().endsWith('.zip')) {
          records.push(await this.evaluateZip(fullPath, entry.name))
        }
      } catch (error) {
        records.push(this.makeErrorRecord({
          id: entry.name.replace(/\.zip$/i, ''),
          source: { kind: entry.name.toLowerCase().endsWith('.zip') ? 'zip' : 'dir', path: fullPath },
          error: `discovery failed: ${errorText(error)}`,
        }))
      }
    }

    // Two copies of one id must not silently shadow each other: first (sorted by name) loads, the rest error.
    const owners = new Map<string, ModRecord>()
    for (const record of records) {
      if (record.status !== 'loaded' || !record.manifest) continue
      const existing = owners.get(record.id)
      if (!existing) {
        owners.set(record.id, record)
        continue
      }
      record.status = 'error'
      record.error = `duplicate mod id "${record.id}" (already provided by ${existing.source.path})`
      record.descriptor = null
      record.clientUrl = null
    }

    for (const record of records) {
      if (record.status === 'loaded') {
        record.descriptor = buildModRuntimeInfo(record, this.clientBaseUrl, this.routePrefix)
      }
    }
    return this.publish(records)
  }

  private makeErrorRecord(input: {
    id: string
    name?: string | null
    version?: string | null
    author?: string | null
    description?: string | null
    permissions?: string[]
    source: ModSourceRef
    error: string
    manifest?: ModManifest | null
    dirPath?: string | null
    clientRelative?: string | null
    probe?: ModRecord['probe']
  }): ModRecord {
    return {
      id: input.id,
      name: input.name ?? input.id,
      version: input.version ?? null,
      author: input.author ?? null,
      description: input.description ?? null,
      permissions: input.permissions ?? [],
      status: 'error',
      error: input.error,
      manifest: input.manifest ?? null,
      source: input.source,
      dirPath: input.dirPath ?? null,
      clientRelative: input.clientRelative ?? null,
      clientUrl: null,
      digest: null,
      kinds: [],
      visualizerIds: [],
      backgroundIds: [],
      modes: [],
      probe: input.probe ?? { status: 'skipped', error: null },
      descriptor: null,
    }
  }

  private rawHints(raw: unknown): { id: string | null; name: string | null; version: string | null; author: string | null; description: string | null; permissions: string[] } {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { id: null, name: null, version: null, author: null, description: null, permissions: [] }
    }
    const value = raw as Record<string, unknown>
    const str = (field: unknown) => (typeof field === 'string' ? field : null)
    return {
      id: typeof value.id === 'string' && REGISTRY_ID.test(value.id) ? value.id : null,
      name: str(value.name),
      version: str(value.version),
      author: str(value.author),
      description: str(value.description),
      permissions: Array.isArray(value.permissions) ? value.permissions.filter((item): item is string => typeof item === 'string') : [],
    }
  }

  private readManifestFile(filePath: string): { ok: true; raw: unknown } | { ok: false; error: string } {
    try {
      const stat = fs.statSync(filePath)
      if (!stat.isFile()) return { ok: false, error: 'manifest-unreadable' }
      if (stat.size > this.limits.maxManifestBytes) return { ok: false, error: 'manifest-too-large' }
      const text = fs.readFileSync(filePath, 'utf8')
      try {
        return { ok: true, raw: JSON.parse(text) }
      } catch {
        return { ok: false, error: 'manifest-invalid-json' }
      }
    } catch {
      return { ok: false, error: 'manifest-unreadable' }
    }
  }

  private async evaluateDirectory(entryDirectory: string, entryName: string): Promise<ModRecord> {
    const source: ModSourceRef = { kind: 'dir', path: entryDirectory }
    const rootDir = resolveModRoot(entryDirectory)
    const manifestPath = path.join(rootDir, 'mod.json')
    if (!fs.existsSync(manifestPath)) {
      return this.makeErrorRecord({ id: entryName, source, error: 'manifest-missing: mod.json not found' })
    }
    const read = this.readManifestFile(manifestPath)
    if (!read.ok) {
      return this.makeErrorRecord({ id: entryName, source, error: read.error })
    }
    const hints = this.rawHints(read.raw)
    const validation = validateModManifest(read.raw)
    if (!validation.ok) {
      return this.makeErrorRecord({
        id: hints.id ?? entryName,
        name: hints.name,
        version: hints.version,
        author: hints.author,
        description: hints.description,
        permissions: hints.permissions,
        source,
        error: `invalid manifest: ${validation.errors.join('; ')}`,
      })
    }
    const manifest = validation.value
    if (manifest.folia !== null && !satisfiesFoliaRange(this.hostVersion, manifest.folia)) {
      return this.makeErrorRecord({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        author: manifest.author,
        description: manifest.description,
        permissions: manifest.permissions,
        source,
        manifest,
        dirPath: rootDir,
        error: `incompatible Folia version: requires ${manifest.folia}, host is ${this.hostVersion}`,
      })
    }
    return this.evaluateLoaded(rootDir, manifest, source)
  }

  private async evaluateZip(zipPath: string, fileName: string): Promise<ModRecord> {
    const source: ModSourceRef = { kind: 'zip', path: zipPath }
    const fallbackId = fileName.replace(/\.zip$/i, '')
    let stat: fs.Stats
    try {
      stat = fs.statSync(zipPath)
    } catch (error) {
      return this.makeErrorRecord({ id: fallbackId, source, error: `zip-unreadable: ${errorText(error)}` })
    }
    if (stat.size > this.limits.maxArchiveBytes) {
      return this.makeErrorRecord({ id: fallbackId, source, error: 'zip-too-large' })
    }
    let bytes: Buffer
    try {
      bytes = fs.readFileSync(zipPath)
    } catch (error) {
      return this.makeErrorRecord({ id: fallbackId, source, error: `zip-unreadable: ${errorText(error)}` })
    }
    const archiveDigest = createHash('sha256').update(bytes).digest('hex')
    const read = readModZipEntries(bytes, this.limits)
    if (!read.ok) {
      return this.makeErrorRecord({ id: fallbackId, source, error: read.error })
    }
    const root = resolveModZipRoot(read.entries)
    if (!root.ok) {
      return this.makeErrorRecord({ id: fallbackId, source, error: root.error })
    }
    if (root.manifestEntry.bytes.length > this.limits.maxManifestBytes) {
      return this.makeErrorRecord({ id: fallbackId, source, error: 'manifest-too-large' })
    }
    let raw: unknown
    try {
      raw = JSON.parse(Buffer.from(root.manifestEntry.bytes).toString('utf8'))
    } catch {
      return this.makeErrorRecord({ id: fallbackId, source, error: 'manifest-invalid-json' })
    }
    const hints = this.rawHints(raw)
    const validation = validateModManifest(raw)
    if (!validation.ok) {
      return this.makeErrorRecord({
        id: hints.id ?? fallbackId,
        name: hints.name,
        version: hints.version,
        author: hints.author,
        description: hints.description,
        permissions: hints.permissions,
        source,
        error: `invalid manifest: ${validation.errors.join('; ')}`,
      })
    }
    const manifest = validation.value
    if (manifest.folia !== null && !satisfiesFoliaRange(this.hostVersion, manifest.folia)) {
      return this.makeErrorRecord({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        author: manifest.author,
        description: manifest.description,
        permissions: manifest.permissions,
        source,
        manifest,
        error: `incompatible Folia version: requires ${manifest.folia}, host is ${this.hostVersion}`,
      })
    }

    const destDir = path.resolve(this.cacheDir, safeZipDirName(fileName))
    if (!destDir.startsWith(path.resolve(this.cacheDir) + path.sep)) {
      return this.makeErrorRecord({ id: manifest.id, name: manifest.name, version: manifest.version, source, error: 'zip-unsafe-cache-path' })
    }
    const metaPath = path.join(destDir, '.sharemusic-meta.json')
    let reuse = false
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { archiveDigest?: unknown }
      reuse = meta.archiveDigest === archiveDigest && fs.existsSync(path.join(destDir, 'mod.json'))
    } catch {
      reuse = false
    }
    if (!reuse) {
      const extracted = extractModZipEntries(root, destDir)
      if (!extracted.ok) {
        return this.makeErrorRecord({ id: manifest.id, name: manifest.name, version: manifest.version, source, error: extracted.error })
      }
      try {
        fs.writeFileSync(metaPath, JSON.stringify({ archiveDigest }), 'utf8')
      } catch {
        // metadata is only a reuse hint
      }
    }
    return this.evaluateLoaded(destDir, manifest, source)
  }

  private async evaluateLoaded(rootDir: string, manifest: ModManifest, source: ModSourceRef): Promise<ModRecord> {
    let clientRelative: string | null = null
    let digest: string | null = null
    let clientSource: string | null = null
    let visualizerIds: string[] = []
    let backgroundIds: string[] = []
    let kinds: ModCapabilityKind[] = []
    let probeState: ModRecord['probe'] = { status: 'skipped', error: null }

    const recordBase: ModRecord = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      author: manifest.author,
      description: manifest.description,
      permissions: [...manifest.permissions],
      status: 'loaded',
      error: null,
      manifest,
      source,
      dirPath: rootDir,
      clientRelative: null,
      clientUrl: null,
      digest: null,
      kinds: [],
      visualizerIds: [],
      backgroundIds: [],
      modes: [],
      probe: probeState,
      descriptor: null,
    }

    if (manifest.client !== null) {
      const clientPath = resolveInside(rootDir, manifest.client)
      if (!clientPath) {
        return this.makeErrorRecord({ ...this.manifestHints(manifest), source, error: 'client entry escapes the mod directory' })
      }
      let stat: fs.Stats
      try {
        stat = fs.statSync(clientPath)
      } catch {
        return this.makeErrorRecord({ ...this.manifestHints(manifest), source, manifest, dirPath: rootDir, error: `client entry not found: ${manifest.client}` })
      }
      if (!stat.isFile()) {
        return this.makeErrorRecord({ ...this.manifestHints(manifest), source, manifest, dirPath: rootDir, error: `client entry is not a file: ${manifest.client}` })
      }
      if (stat.size > this.limits.maxFileBytes) {
        return this.makeErrorRecord({ ...this.manifestHints(manifest), source, manifest, dirPath: rootDir, error: 'client entry too large' })
      }
      let bytes: Buffer
      try {
        bytes = fs.readFileSync(clientPath)
      } catch (error) {
        return this.makeErrorRecord({ ...this.manifestHints(manifest), source, manifest, dirPath: rootDir, error: `client unreadable: ${errorText(error)}` })
      }
      clientRelative = manifest.client
      digest = clientDigest(bytes)
      clientSource = bytes.toString('utf8')
      const scan = scanClientRegistrations(clientSource)
      visualizerIds = scan.visualizerIds
      backgroundIds = scan.backgroundIds
      kinds = scan.kinds

      if (this.probeFn) {
        try {
          const result: ModProbeResult = await this.probeFn({
            id: manifest.id,
            dirPath: rootDir,
            manifest,
            clientPath,
            clientSource,
            readFile(relativePath: string): Buffer | null {
              if (!isSafeModPath(relativePath)) return null
              const target = resolveInside(rootDir, relativePath)
              if (!target) return null
              try {
                const fileStat = fs.statSync(target)
                if (!fileStat.isFile()) return null
                return fs.readFileSync(target)
              } catch {
                return null
              }
            },
          })
          if (!result || result.ok !== true) {
            const reason = result?.error ? `: ${result.error}` : ''
            probeState = { status: 'failed', error: result?.error ?? 'probe rejected the mod' }
            return this.makeErrorRecord({
              ...this.manifestHints(manifest), source, manifest, dirPath: rootDir, clientRelative, probe: probeState,
              error: `probe failed${reason}`,
            })
          }
          const probeVisualizers = cleanIds(result.visualizerIds)
          const probeBackgrounds = cleanIds(result.backgroundIds)
          if (probeVisualizers) visualizerIds = probeVisualizers
          if (probeBackgrounds) backgroundIds = probeBackgrounds
          const probeKinds = cleanKinds(result.kinds)
          if (probeKinds) {
            kinds = probeKinds
          } else {
            const fromIds: ModCapabilityKind[] = []
            if (visualizerIds.length > 0) fromIds.push('visualizer')
            if (backgroundIds.length > 0) fromIds.push('background')
            kinds = fromIds.length > 0 ? fromIds : kinds
          }
          probeState = { status: 'ok', error: result.error ?? null }
        } catch (error) {
          probeState = { status: 'failed', error: errorText(error) }
          return this.makeErrorRecord({
            ...this.manifestHints(manifest), source, manifest, dirPath: rootDir, clientRelative, probe: probeState,
            error: `probe failed: ${errorText(error)}`,
          })
        }
      }
    }

    const vizModes = visualizeModes(manifest.id, visualizerIds)
    const bgModes = backgroundModesOf(manifest.id, backgroundIds)
    const clientUrl = buildModClientUrl(manifest.id, clientRelative, digest, this.clientBaseUrl, this.routePrefix)
    return {
      ...recordBase,
      clientRelative,
      clientUrl,
      digest,
      kinds,
      visualizerIds,
      backgroundIds,
      modes: [...vizModes, ...bgModes],
      probe: probeState,
      descriptor: null,
    }
  }

  private manifestHints(manifest: ModManifest): {
    id: string
    name: string
    version: string
    author: string | null
    description: string | null
    permissions: string[]
  } {
    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      author: manifest.author,
      description: manifest.description,
      permissions: [...manifest.permissions],
    }
  }

  private startWatch(): void {
    if (this.disposed || this.watcher) return
    try {
      fs.mkdirSync(this.modsDir, { recursive: true })
    } catch {
      return
    }
    const listener = (_eventType: string, filename: string | Buffer | null) => {
      if (filename) {
        const normalized = filename.toString().replace(/\\/g, '/')
        const first = normalized.split('/')[0] ?? ''
        if (first.startsWith('.') || normalized.includes('/.staging-')) return
      }
      this.scheduleWatchRefresh()
    }
    try {
      this.watcher = fs.watch(this.modsDir, { persistent: false, recursive: true }, listener)
    } catch {
      try {
        this.watcher = fs.watch(this.modsDir, { persistent: false }, listener)
      } catch (error) {
        this.logger.warn('[sharemusic-folia] mods autoWatch unavailable', error)
        this.watcher = null
        return
      }
    }
    this.watcher.on('error', (error) => {
      this.logger.warn('[sharemusic-folia] mods watcher error', error)
    })
  }

  private scheduleWatchRefresh(): void {
    if (this.disposed) return
    if (this.watchTimer) clearTimeout(this.watchTimer)
    this.watchTimer = setTimeout(() => {
      this.watchTimer = null
      if (this.scanning) {
        this.pendingRescan = true
        return
      }
      void this.scan().catch((error) => this.logger.warn('[sharemusic-folia] mods refresh failed', error))
    }, this.debounceMs)
    this.watchTimer.unref?.()
  }

  private jsonResponse(status: number, body: unknown): ModHttpResponse {
    const buffer = Buffer.from(JSON.stringify(body), 'utf8')
    return {
      status,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-length': String(buffer.length),
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
      },
      body: buffer,
    }
  }

  /**
   * Resolves a registered local module route:
   *   <routePrefix>/<modId>/<path inside the mod directory>[?v=digest]
   * Returns null when the URL is outside this route (so callers can chain handlers).
   */
  async handleRoute(urlOrPathname: string): Promise<ModHttpResponse | null> {
    let pathname = String(urlOrPathname ?? '')
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(pathname)) {
      try {
        pathname = new URL(pathname).pathname
      } catch {
        return null
      }
    } else {
      const query = pathname.indexOf('?')
      if (query >= 0) pathname = pathname.slice(0, query)
      const hash = pathname.indexOf('#')
      if (hash >= 0) pathname = pathname.slice(0, hash)
    }
    const prefix = this.routePrefix
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return null
    const rest = pathname.slice(prefix.length).replace(/^\/+/, '')
    if (!rest) return this.jsonResponse(404, { ok: false, error: 'not-found' })

    const parts = rest.split('/')
    const rawId = parts.shift() as string
    let modId: string
    let decodedParts: string[]
    try {
      modId = decodeURIComponent(rawId)
      decodedParts = parts.map((part) => decodeURIComponent(part))
    } catch {
      return this.jsonResponse(400, { ok: false, error: 'bad-url' })
    }
    if (!modId || decodedParts.length === 0) return this.jsonResponse(404, { ok: false, error: 'not-found' })
    if (decodedParts.some((part) => (
      !part || part === '.' || part === '..' || part.includes('/') || part.includes('\\') || part.includes('\0')
    ))) {
      return this.jsonResponse(400, { ok: false, error: 'unsafe-path' })
    }

    const record = this.snapshot.records.find((item) => item.status === 'loaded' && item.id === modId)
    if (!record || !record.dirPath) return this.jsonResponse(404, { ok: false, error: 'mod-not-found' })
    const base = path.resolve(record.dirPath)
    const candidate = path.resolve(base, ...decodedParts)
    if (!candidate.startsWith(base + path.sep)) return this.jsonResponse(400, { ok: false, error: 'unsafe-path' })

    let realBase: string
    let realTarget: string
    try {
      realBase = fs.realpathSync(base)
      realTarget = fs.realpathSync(candidate)
    } catch {
      return this.jsonResponse(404, { ok: false, error: 'not-found' })
    }
    if (!realTarget.startsWith(realBase + path.sep)) return this.jsonResponse(400, { ok: false, error: 'unsafe-path' })
    let stat: fs.Stats
    try {
      stat = fs.statSync(realTarget)
    } catch {
      return this.jsonResponse(404, { ok: false, error: 'not-found' })
    }
    if (!stat.isFile()) return this.jsonResponse(404, { ok: false, error: 'not-found' })
    let body: Buffer
    try {
      body = fs.readFileSync(realTarget)
    } catch {
      return this.jsonResponse(500, { ok: false, error: 'read-failed' })
    }
    return {
      status: 200,
      headers: {
        'content-type': contentTypeForPath(realTarget),
        'content-length': String(body.length),
        'cache-control': 'no-cache',
        'access-control-allow-origin': '*',
      },
      body,
    }
  }

  /** Node http server adapter for handleRoute; returns false when the URL is not ours. */
  async handleNodeRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = req.url ?? ''
    const pathname = url.split('?')[0]
    if (pathname !== this.routePrefix && !pathname.startsWith(`${this.routePrefix}/`)) return false
    const method = (req.method ?? 'GET').toUpperCase()
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        allow: 'GET, HEAD, OPTIONS',
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, HEAD, OPTIONS',
        'access-control-allow-headers': '*',
      })
      res.end()
      return true
    }
    if (method !== 'GET' && method !== 'HEAD') {
      const response = this.jsonResponse(405, { ok: false, error: 'method-not-allowed' })
      response.headers.allow = 'GET, HEAD, OPTIONS'
      res.writeHead(response.status, response.headers)
      res.end(response.body)
      return true
    }
    let response: ModHttpResponse | null
    try {
      response = await this.handleRoute(url)
    } catch {
      response = null
    }
    if (!response) response = this.jsonResponse(404, { ok: false, error: 'not-found' })
    res.writeHead(response.status, response.headers)
    if (method === 'HEAD') res.end()
    else res.end(response.body)
    return true
  }
}

export function createModRegistry(options: ModRegistryOptions): ModRegistry {
  return new ModRegistry(options)
}

export { parseFoliumHostRange, satisfiesFoliaRange }
