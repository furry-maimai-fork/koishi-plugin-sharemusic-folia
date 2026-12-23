/** Types for the local Folia mod repository: manifests, records, Folia-compatible runtime descriptors. */

export type ModCapabilityKind = 'visualizer' | 'background'
export type ModRecordStatus = 'loaded' | 'error'
export type ModStatus = 'loaded' | 'disabled' | 'error' | 'dependency-failed' | 'skipped'

/** Validated folium:1 or visualizer-client folium:2 manifest (only fields this registry understands). */
export interface ModManifest {
  folium: 1 | 2
  id: string
  name: string
  version: string
  author: string | null
  description: string | null
  main: string | null
  client: string | null
  depends: string[]
  permissions: string[]
  experimental: string[]
  embedOrigins: string[]
  folia: string | null
  preview: string | null
  repository: string | null
  bugs: string | null
  contexts: Array<'main' | 'export'> | null
}

export interface ModManifestValidationOk {
  ok: true
  value: ModManifest
}

export interface ModManifestValidationFail {
  ok: false
  errors: string[]
}

export type ModManifestValidation = ModManifestValidationOk | ModManifestValidationFail

/** Folia's ModSignatureInfo shape; unsigned local mods carry this constant. */
export interface ModSignatureInfo {
  status: 'verified' | 'beta' | 'unsigned' | 'invalid' | 'builtin'
  reason: string | null
  keyId: string | null
  keyLabel: string | null
  signedAt: string | null
}

/**
 * Folia ModRuntimeInfo-compatible descriptor, directly usable as an export-page
 * `modClients` entry. The trailing kinds/visualizerIds/backgroundIds/modes fields
 * are extensions of this plugin (Folia ignores unknown JSON fields).
 */
export interface ModRuntimeInfo {
  id: string
  name: string
  version: string | null
  author: string | null
  description: string | null
  permissions: string[]
  status: ModStatus
  error: string | null
  enabled: boolean
  trustStale: boolean
  signature: ModSignatureInfo
  devSource: boolean
  experimental: string[]
  embedOrigins: string[]
  folia: string | null
  hasMain: boolean
  clientUrl: string | null
  loadOrder: number | null
  warnings: string[]
  folium: 1 | 2
  tier: 'user'
  kind: 'standard'
  contexts: Array<'main' | 'export'> | null
  mainState: 'none'
  uninstallable: boolean
  kinds?: ModCapabilityKind[]
  visualizerIds?: string[]
  backgroundIds?: string[]
  modes?: string[]
}

export interface ModProbeContext {
  id: string
  dirPath: string
  manifest: ModManifest
  clientPath: string | null
  /** UTF-8 text of the client entry, read before the probe runs. */
  clientSource: string | null
  /** Reads a file inside this mod directory; null when missing or escaping the directory. */
  readFile(relativePath: string): Buffer | null
}

export interface ModProbeResult {
  ok: boolean
  error?: string | null
  kinds?: ModCapabilityKind[]
  visualizerIds?: string[]
  backgroundIds?: string[]
}

export type ModProbe = (context: ModProbeContext) => ModProbeResult | Promise<ModProbeResult>

export interface ModProbeState {
  status: 'ok' | 'failed' | 'skipped'
  error: string | null
}

export interface ModSourceRef {
  kind: 'dir' | 'zip'
  /** Original directory or ZIP path inside the mods directory. */
  path: string
}

/** Discovery/evaluation result for one directory or ZIP; errors stay visible here. */
export interface ModRecord {
  id: string
  name: string
  version: string | null
  author: string | null
  description: string | null
  permissions: string[]
  status: ModRecordStatus
  error: string | null
  manifest: ModManifest | null
  source: ModSourceRef
  /** Directory holding the mod's files (original folder, or extracted ZIP directory). */
  dirPath: string | null
  clientRelative: string | null
  clientUrl: string | null
  /** SHA-256 (hex) of the client entry; also the ?v= cache-busting tag prefix. */
  digest: string | null
  kinds: ModCapabilityKind[]
  visualizerIds: string[]
  backgroundIds: string[]
  /** `mod:<modId>:<visualizerId|backgroundId>` host modes. */
  modes: string[]
  probe: ModProbeState
  descriptor: ModRuntimeInfo | null
}

export interface ModRegistrySnapshot {
  revision: number
  scannedAt: number
  modsDir: string
  /** Renderer-ready descriptors for loaded client mods (what the export page wants as modClients). */
  mods: ModRuntimeInfo[]
  /** Every discovered item, including errors and main-only mods. */
  records: ModRecord[]
  counts: { total: number; loaded: number; errors: number }
  /** Selector modes: mod:<modId>:<visualizerId> / mod:<modId>:<backgroundId>. */
  visualizerModes: string[]
  backgroundModes: string[]
}

export interface ModRegistryOptions {
  modsDir: string
  /** Where ZIPs are extracted; defaults to <modsDir>/.extracted (hidden, never scanned). */
  cacheDir?: string
  autoWatch?: boolean
  debounceMs?: number
  /**
   * Full base URL of the registered local module route, e.g.
   * http://127.0.0.1:4123/__sharemusic-folia/mods . When omitted, clientUrl is
   * the relative routePrefix path (browser dynamic import resolves it against the page).
   */
  clientBaseUrl?: string
  /** Route path handled by handleRoute/handleNodeRequest; default /__sharemusic-folia/mods. */
  routePrefix?: string
  /** Host Folia version checked against manifest `folia`; defaults to 0.8.3. */
  hostVersion?: string
  /** Async sandbox/real-render probe; omit to keep statically detected ids only. */
  probe?: ModProbe
  onChange?: (snapshot: ModRegistrySnapshot) => void
  logger?: Pick<Console, 'warn' | 'error'>
  limits?: Partial<ModZipLimits>
}

export interface ModZipLimits {
  maxArchiveBytes: number
  maxEntries: number
  maxTotalBytes: number
  maxFileBytes: number
  maxManifestBytes: number
}

export interface ModHttpResponse {
  status: number
  headers: Record<string, string>
  body: Buffer
}
