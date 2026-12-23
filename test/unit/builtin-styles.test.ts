import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  BUILTIN_BACKGROUND_MODES,
  BUILTIN_STYLES,
  BUILTIN_STYLE_MODES,
  BUILTIN_VISUALIZER_STYLES,
  DEFAULT_BUILTIN_STYLE_MODE,
  UNREGISTERED_SOURCE_STYLES,
  VISUALIZER_UTILITY_MODES,
  assertBuiltinStylesMatchRuntime,
  defaultRuntimeDir,
  getBuiltinStyle,
  isBuiltinStyleMode,
  readRuntimeBuiltinEntries,
  readRuntimeBuiltinModes,
  readRuntimeBuiltinStyles,
} from '../../src/render/builtin-styles'

const REGISTRY_BUILD = '/assets/registry-FAKE123.js'

const minifiedEntry = (mode: string, order: number, labelKey: string, labelFallback: string): string =>
  `J({mode:\`${mode}\`,order:${order},labelKey:\`${labelKey}\`,labelFallback:\`${labelFallback}\`,previewSeed:\`${mode}\`,render:()=>null})`

/** Build a minimal fake runtime dist whose bundle contains the given registered entries. */
function fakeRuntime(options: {
  entries?: Array<{ mode: string; order: number; labelKey: string; labelFallback: string }>
  html?: string
  registryFileName?: string | null
  extraChunk?: string
}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-builtin-styles-'))
  const assets = path.join(dir, 'assets')
  fs.mkdirSync(assets, { recursive: true })
  const entries = options.entries ?? [
    { mode: 'alpha', order: 7, labelKey: 'ui.alpha', labelFallback: 'Alpha' },
    { mode: 'beta', order: 3, labelKey: 'ui.beta', labelFallback: '贝塔' },
  ]
  const html = options.html ?? `<!doctype html><link rel="modulepreload" href="${REGISTRY_BUILD}"><script type="module" src="/assets/modExport-x.js"></script>`
  fs.writeFileSync(path.join(dir, 'mod-export.html'), html)
  if (options.registryFileName !== null) {
    const source = [
      // unrelated tuning definition (same mode, no labelKey/order/previewSeed): must not count as registered
      'var tuning=P({mode:`alpha`,defaults:{},settingsKey:`alphaTuning`,settingsSetterKey:`handleAlpha`});',
      // background definitions: must not count
      'var bg=yt({mode:`latent`,defaults:{},settingsKey:`latentBackgroundTuning`});',
      ...entries.map((entry) => minifiedEntry(entry.mode, entry.order, entry.labelKey, entry.labelFallback)),
      // mod-prefixed entries are not built-in modes
      minifiedEntry('mod:demo:style', 1, 'ui.mod', 'Mod Style'),
      'var list=[beta,alpha];',
    ].join('\n')
    fs.writeFileSync(path.join(assets, options.registryFileName ?? path.basename(REGISTRY_BUILD)), source)
  }
  if (options.extraChunk) fs.writeFileSync(path.join(assets, 'chunk-other.js'), options.extraChunk)
  return dir
}

test('BUILTIN_STYLES is the complete 19-mode built-in picker list including tune', () => {
  assert.equal(BUILTIN_STYLES.length, 19)
  assert.equal(BUILTIN_VISUALIZER_STYLES, BUILTIN_STYLES)
  assert.equal(BUILTIN_STYLE_MODES.length, 19)
  assert.equal(new Set(BUILTIN_STYLE_MODES).size, 19)
  assert.deepEqual(BUILTIN_STYLE_MODES, [
    'tune', 'sonnet', 'tempera', 'lumiere', 'hanabi', 'machi', 'nebbia', 'metaphor', 'classic', 'cadenza',
    'partita', 'fume', 'tilt', 'claddagh', 'monet', 'pendolo', 'cappella', 'diorama', 'still',
  ])
  let previousOrder = -Infinity
  for (const style of BUILTIN_STYLES) {
    assert.match(style.mode, /^[a-z]+$/)
    assert.ok(style.label.length > 0)
    assert.match(style.label, /[\u4e00-\u9fff]/, `${style.mode} should have a Chinese display label`)
    assert.ok(style.zhLabel.length > 0)
    assert.ok(style.originalLabel.length > 0)
    assert.ok(style.englishLabel.length > 0)
    const expectedKey = style.mode === 'cadenza'
      ? 'ui.visualizerCadenze' // Folia keeps this spelling from the original "Cadenze" key
      : `ui.visualizer${style.mode[0].toUpperCase()}${style.mode.slice(1)}`
    assert.equal(style.labelKey, expectedKey)
    assert.equal(style.label, style.zhLabel)
    assert.ok(style.order > previousOrder, 'styles are kept in registry order')
    previousOrder = style.order
  }
  assert.equal(new Set(BUILTIN_STYLES.map((style) => style.englishLabel)).size, 19)
})

test('known display names match Folia zh-CN/en labels (tune included, cadenze label key kept)', () => {
  const expected: Record<string, [string, string]> = {
    tune: ['调谐', 'Tune'],
    classic: ['流光', 'Luminous'],
    cadenza: ['心象', 'Mindscape'],
    tilt: ['倾诉', 'Tilt'],
    cappella: ['群唱', 'Cappella'],
    still: ['静止', 'Still'],
    nebbia: ['雾笺', 'Nebbia'],
  }
  for (const [mode, [zh, en]] of Object.entries(expected)) {
    const style = getBuiltinStyle(mode)
    assert.ok(style, `missing style ${mode}`)
    assert.equal(style.label, zh)
    assert.equal(style.zhLabel, zh)
    assert.equal(style.englishLabel, en)
  }
  assert.equal(getBuiltinStyle('cadenza')?.labelKey, 'ui.visualizerCadenze')
  assert.equal(getBuiltinStyle('tune')?.order, 5)
  assert.equal(getBuiltinStyle('tune')?.labelFallback, 'Tune')
})

test('utility tools and backgrounds are excluded from the selectable style list', () => {
  for (const mode of VISUALIZER_UTILITY_MODES) {
    assert.equal(BUILTIN_STYLE_MODES.includes(mode), false, `${mode} is a tool, not a style`)
    assert.equal(isBuiltinStyleMode(mode), false)
    assert.equal(getBuiltinStyle(mode), undefined)
  }
  // Folia's background registry also has a mode called 'monet'; style 'monet'
  // and background 'monet' are separate registries that legitimately share the id.
  for (const mode of BUILTIN_BACKGROUND_MODES.filter((item) => item !== 'monet')) {
    assert.equal(BUILTIN_STYLE_MODES.includes(mode), false, `${mode} is a background`)
  }
  assert.ok(BUILTIN_STYLE_MODES.includes('monet'))
  assert.ok(BUILTIN_BACKGROUND_MODES.includes('monet'))
  assert.deepEqual([...VISUALIZER_UTILITY_MODES], ['random', 'styleTransition', 'preview'])
  assert.deepEqual([...BUILTIN_BACKGROUND_MODES], ['common', 'latent', 'monet', 'nomand', 'sora', 'url'])
  assert.equal(isBuiltinStyleMode('classic'), true)
  assert.equal(isBuiltinStyleMode('mod:demo:style'), false)
  assert.equal(isBuiltinStyleMode(null), false)
  assert.equal(getBuiltinStyle('classic'), BUILTIN_STYLES.find((style) => style.mode === 'classic'))
  assert.ok(BUILTIN_STYLE_MODES.includes(DEFAULT_BUILTIN_STYLE_MODE))
  assert.equal(UNREGISTERED_SOURCE_STYLES.length, 0, 'tune is registered in the rebuilt vendored runtime')
})

test('the real vendored bundle registers exactly the static 19 styles (including tune)', () => {
  const runtimeDir = defaultRuntimeDir()
  assert.ok(runtimeDir.replace(/\\/g, '/').endsWith('/vendor/folia-runtime/dist'), runtimeDir)
  assert.ok(fs.existsSync(path.join(runtimeDir, 'mod-export.html')))
  const entries = readRuntimeBuiltinEntries()
  assert.equal(entries.length, 19)
  assert.deepEqual(entries.map((entry) => entry.mode), BUILTIN_STYLE_MODES)
  assert.equal(entries[0].mode, 'tune')
  assert.equal(entries[0].order, 5)
  assert.equal(entries[0].labelKey, 'ui.visualizerTune')
  assert.equal(entries[0].labelFallback, 'Tune')
  assert.equal(entries[entries.length - 1].mode, 'still')
  assert.deepEqual(readRuntimeBuiltinModes(), [...BUILTIN_STYLE_MODES])

  const runtimeStyles = assertBuiltinStylesMatchRuntime()
  assert.equal(runtimeStyles.length, 19)
  assert.deepEqual(runtimeStyles.map((style) => style.mode), [...BUILTIN_STYLE_MODES])
  for (const runtimeStyle of runtimeStyles) {
    const staticStyle = getBuiltinStyle(runtimeStyle.mode)
    assert.ok(staticStyle, `runtime style ${runtimeStyle.mode} missing from BUILTIN_STYLES`)
    assert.equal(runtimeStyle.label, staticStyle.label)
    assert.equal(runtimeStyle.zhLabel, staticStyle.zhLabel)
    assert.equal(runtimeStyle.englishLabel, staticStyle.englishLabel)
    assert.equal(runtimeStyle.labelKey, staticStyle.labelKey)
    assert.equal(runtimeStyle.labelFallback, staticStyle.labelFallback)
    assert.equal(runtimeStyle.order, staticStyle.order)
  }
})

test('readRuntimeBuiltinEntries parses only registered entry objects from the registry chunk', () => {
  const dir = fakeRuntime({})
  const entries = readRuntimeBuiltinEntries(dir)
  assert.deepEqual(entries, [
    { mode: 'beta', order: 3, labelKey: 'ui.beta', labelFallback: '贝塔' },
    { mode: 'alpha', order: 7, labelKey: 'ui.alpha', labelFallback: 'Alpha' },
  ])
  assert.deepEqual(readRuntimeBuiltinModes(dir), ['beta', 'alpha'])
  // Unknown registered modes get their bundle labelFallback as display name
  const styles = readRuntimeBuiltinStyles(dir)
  assert.equal(styles[0].label, '贝塔')
  assert.equal(styles[0].zhLabel, '贝塔')
  assert.equal(styles[0].englishLabel, '贝塔')
  assert.equal(styles[0].order, 3)
})

test('readRuntimeBuiltinEntries falls back to scanning built JS chunks when html has no registry link', () => {
  const dir = fakeRuntime({
    html: '<!doctype html><script type="module" src="/assets/main.js"></script>',
    registryFileName: null,
    extraChunk: `${minifiedEntry('gamma', 4, 'ui.gamma', 'Gamma')}\n${minifiedEntry('delta', 2, 'ui.delta', 'Delta')}`,
  })
  assert.deepEqual(readRuntimeBuiltinModes(dir), ['delta', 'gamma'])
})

test('assertBuiltinStylesMatchRuntime reports exact bundle/static deltas and missing runtimes throw', () => {
  const onlyAlpha = fakeRuntime({ entries: [{ mode: 'alpha', order: 7, labelKey: 'ui.alpha', labelFallback: 'Alpha' }] })
  assert.throws(() => assertBuiltinStylesMatchRuntime(onlyAlpha), (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    return message.includes('Registered in bundle but absent from BUILTIN_STYLES: alpha')
      && message.includes('Listed in BUILTIN_STYLES but not registered in bundle: tune')
  })
  const missing = path.join(os.tmpdir(), `folia-no-runtime-${process.pid}-${Date.now()}`)
  assert.throws(() => readRuntimeBuiltinEntries(missing), /Folia runtime not found/)
  const emptyRuntime = fs.mkdtempSync(path.join(os.tmpdir(), 'folia-empty-runtime-'))
  fs.mkdirSync(path.join(emptyRuntime, 'assets'))
  fs.writeFileSync(path.join(emptyRuntime, 'mod-export.html'), '<!doctype html>')
  fs.writeFileSync(path.join(emptyRuntime, 'assets', 'chunk.js'), 'var x=1')
  assert.throws(() => readRuntimeBuiltinEntries(emptyRuntime), /No registered built-in visualizer entries found/)
})
