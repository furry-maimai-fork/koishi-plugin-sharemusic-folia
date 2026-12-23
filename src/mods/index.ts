/** Public API of the local Folia mod repository (directories + ZIPs), manifest validation and client descriptors. */

export * from './types'
export {
  MOD_ID_PATTERN,
  REGISTRY_ID_PATTERN,
  DEFAULT_HOST_VERSION,
  KNOWN_PERMISSIONS,
  KNOWN_EXPERIMENTAL,
  isSafeModPath,
  parseSemver,
  parseHostVersion,
  parseFoliumHostRange,
  satisfiesFoliaRange,
  validateModManifest,
  type SemVer,
  type HostRangeOperator,
  type HostRangeComparator,
} from './manifest'
export {
  MOD_LIMITS,
  resolveZipLimits,
  isUnsafeZipPath,
  readModZipEntries,
  resolveModZipRoot,
  extractModZipEntries,
  safeExtractModZip,
  type ModZipEntry,
  type ModZipReadResult,
  type ModZipRootFile,
  type ModZipRootResult,
  type ModZipExtractResult,
} from './zip'
export {
  DEFAULT_ROUTE_PREFIX,
  scanClientRegistrations,
  modModes,
  visualizeModes,
  backgroundModesOf,
  clientDigest,
  encodeClientPath,
  buildModClientUrl,
  buildModRuntimeInfo,
  contentTypeForPath,
  type ClientRegistrationScan,
} from './runtime'
export { ModRegistry, createModRegistry, resolveModRoot } from './registry'
