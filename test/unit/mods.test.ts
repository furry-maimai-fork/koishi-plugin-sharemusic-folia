import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { strToU8, zipSync } from 'fflate'
import {
  MOD_LIMITS,
  ModRegistry,
  buildModClientUrl,
  buildModRuntimeInfo,
  clientDigest,
  createModRegistry,
  isSafeModPath,
  parseFoliumHostRange,
  readModZipEntries,
  resolveModRoot,
  resolveModZipRoot,
  safeExtractModZip,
  satisfiesFoliaRange,
  scanClientRegistrations,
  validateModManifest,
} from '../../src/mods'

const tempRoots: string[] = []
after(() => {
  for (const dir of tempRoots) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup failure
    }
  }
})

function tempDir(prefix = 'sharemusic-mods-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

const silent = { warn: () => {}, error: () => {} }

const VIZ_CLIENT = [
  'export default function activate(folium) {',
  "  folium.registries.visualizers.register({ id: 'demo-viz', label: { en: 'Demo' }, mount() {} });",
  '}',
  '',
].join('\n')

const BG_CLIENT = [
  'export default function activate(folium) {',
  "  folium.registries.backgrounds.register({ id: 'starfield', mount() {} });",
  '}',
  '',
].join('\n')

const TWO_VIZ_CLIENT = [
  'export default function activate(folium) {',
  "  folium.registries.visualizers.register({ id: 'viz-one', mount() {} });",
  "  folium.registries.visualizers.register({ id: 'viz-two', mount() {} });",
  '}',
  '',
].join('\n')

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    folium: 1,
    id: 'demo-mod',
    name: 'Demo Mod',
    version: '1.0.0',
    author: 'tester',
    description: 'demo description',
    client: 'client.mjs',
    ...overrides,
  }
}

function writeFiles(dir: string, files: Record<string, string | Uint8Array>): void {
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, ...name.split('/'))
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, typeof content === 'string' ? content : Buffer.from(content))
  }
}

function writeModDir(root: string, relative: string, modManifest: Record<string, unknown>, files: Record<string, string | Uint8Array> = {}): string {
  const dir = path.join(root, ...relative.split('/'))
  writeFiles(dir, { 'mod.json': JSON.stringify(modManifest), ...files })
  return dir
}

function makeZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const input: Record<string, Uint8Array> = {}
  for (const [name, content] of Object.entries(files)) {
    input[name] = typeof content === 'string' ? strToU8(content) : content
  }
  return zipSync(input)
}

function writeZipFile(modsDir: string, fileName: string, files: Record<string, string | Uint8Array>): string {
  fs.mkdirSync(modsDir, { recursive: true })
  const target = path.join(modsDir, fileName)
  fs.writeFileSync(target, Buffer.from(makeZip(files)))
  return target
}

function sha256(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex')
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 8000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.fail(`timed out waiting for ${label}`)
}

test('validateModManifest 接受合法 folium:1 并拒绝所有关键错误', () => {
  const valid = validateModManifest({ folium: 1, id: 'demo-mod', name: 'Demo', version: '1.2.3', client: 'client.mjs' })
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.value.author, null)
    assert.equal(valid.value.description, null)
    assert.equal(valid.value.main, null)
    assert.equal(valid.value.folia, null)
    assert.deepEqual(valid.value.permissions, [])
    assert.deepEqual(valid.value.experimental, [])
    assert.deepEqual(valid.value.depends, [])
    assert.equal(valid.value.preview, null)
  }

  const full = validateModManifest(manifest({
    id: 'another-mod',
    version: '0.4.2',
    main: 'main.cjs',
    permissions: ['net.fetch', 'filesystem.data'],
    experimental: [],
    folia: '>=0.8.2 <0.9.0',
    preview: 'preview.png',
    depends: ['other-mod@^1.2.3'],
  }))
  assert.equal(full.ok, true)
  if (full.ok) {
    assert.equal(full.value.folia, '>=0.8.2 <0.9.0')
    assert.deepEqual(full.value.permissions, ['net.fetch', 'filesystem.data'])
    assert.equal(full.value.main, 'main.cjs')
  }

  const mainOnly = validateModManifest({ folium: 1, id: 'main-only', name: 'Main Only', version: '1.0.0', main: 'main.cjs' })
  assert.equal(mainOnly.ok, true)

  const embedOk = validateModManifest(manifest({ permissions: ['net.embed'], embedOrigins: ['https://example.com'] }))
  assert.equal(embedOk.ok, true)

  const foliumTwo = validateModManifest(manifest({
    folium: 2, id: 'prompt-mod', repository: 'https://github.com/author/mod', bugs: 'https://github.com/author/mod/issues',
    contexts: ['main', 'export'], permissions: ['filesystem.data'],
  }))
  assert.equal(foliumTwo.ok, true)
  if (foliumTwo.ok) {
    assert.equal(foliumTwo.value.folium, 2)
    assert.equal(foliumTwo.value.repository, 'https://github.com/author/mod')
    assert.equal(foliumTwo.value.bugs, 'https://github.com/author/mod/issues')
    assert.deepEqual(foliumTwo.value.contexts, ['main', 'export'])
  }
  const reject = (overrides: Record<string, unknown>, needle: string) => {
    const result = validateModManifest(manifest(overrides))
    assert.equal(result.ok, false, `expected invalid for ${JSON.stringify(overrides)}`)
    if (!result.ok) {
      assert.ok(
        result.errors.some((error) => error.includes(needle)),
        `expected ${JSON.stringify(result.errors)} to mention ${JSON.stringify(needle)}`,
      )
    }
  }
  reject({ repository: 'https://github.com/author/mod' }, 'needs "folium": 2')
  reject({ folium: 2, repository: 'http://github.com/author/mod' }, 'must be an https link')
  reject({ folium: 2, contexts: [] }, 'non-empty list')
  reject({ folium: 2, sources: [] }, 'unknown field')
  reject({ folium: 3 }, 'unsupported folium version')
  reject({ folium: '1' }, 'unsupported folium version')
  reject({ id: 'Bad_ID' }, 'mod.id')
  reject({ id: '-bad' }, 'mod.id')
  reject({ id: '' }, 'mod.id')
  reject({ name: '' }, 'mod.name')
  reject({ name: 'x'.repeat(65) }, 'limited to 64')
  reject({ version: '1.0' }, 'semantic version')
  reject({ version: 'v1.0.0' }, 'semantic version')
  reject({ client: '../evil.mjs' }, 'mod.client')
  reject({ client: 'a/../../evil.mjs' }, 'mod.client')
  reject({ client: 'client.txt' }, 'mod.client')
  reject({ client: 'sub\\client.mjs' }, 'mod.client')
  reject({ main: 'dir/main.cjs' }, 'mod.main')
  reject({ main: 'main.txt' }, 'mod.main')
  reject({ main: null, client: null }, 'at least one entry')
  reject({ permissions: ['root'] }, 'unknown or unsupported permission')
  reject({ permissions: ['net.fetch', 'net.fetch'] }, 'duplicate permission')
  reject({ permissions: ['net.fetch'], experimental: ['unknown.feature'] }, 'unknown experimental')
  reject({ folia: '>=0.8' }, 'not a supported version range')
  reject({ folia: 'nonsense' }, 'not a supported version range')
  reject({ premissions: [] }, 'unknown field')
  reject({ preview: 'preview.txt' }, 'mod.preview')
  reject({ preview: '../preview.png' }, 'mod.preview')
  reject({ author: 123 }, 'mod.author')
  reject({ description: {} }, 'mod.description')
  reject({ embedOrigins: ['http://example.com'], permissions: ['net.embed'] }, 'embedOrigins')
  reject({ embedOrigins: ['https://example.com'] }, 'net.embed')
  reject({ depends: ['other@^1.2'] }, 'unsupported version range')
  reject({ depends: ['other-mod', 'other-mod'] }, 'duplicate dependency')

  for (const notObject of [null, undefined, 'x', [], 42]) {
    const result = validateModManifest(notObject)
    assert.equal(result.ok, false)
  }
})

test('satisfiesFoliaRange / parseFoliumHostRange 对齐 Folia 宿主范围语法', () => {
  assert.equal(satisfiesFoliaRange('0.8.3', '>=0.8.0'), true)
  assert.equal(satisfiesFoliaRange('0.8.3', '>=0.8.2 <0.9.0'), true)
  assert.equal(satisfiesFoliaRange('0.8.3', '>=0.7.21 <0.8.0'), false)
  assert.equal(satisfiesFoliaRange('0.8.3', '*'), true)
  assert.equal(satisfiesFoliaRange('0.8.3', '^0.8.0'), true)
  // Folia's caret compares only the major version, so 0.x ranges share major 0.
  assert.equal(satisfiesFoliaRange('0.8.3', '^0.7.0'), true)
  assert.equal(satisfiesFoliaRange('0.8.3', '^1.0.0'), false)
  assert.equal(satisfiesFoliaRange('0.8.3', '=0.8.3'), true)
  assert.equal(satisfiesFoliaRange('0.8.3', '>0.8.3'), false)
  assert.equal(satisfiesFoliaRange('0.8.3', '<=0.8.3'), true)
  assert.equal(satisfiesFoliaRange('0.8.3-alpha.17', '>=0.8.0'), true)
  assert.equal(satisfiesFoliaRange('0.8.3+abc', '>=0.8.0'), true)
  assert.equal(satisfiesFoliaRange('0.8.3', '>=0.8'), false)
  assert.equal(satisfiesFoliaRange('0.8.3', '*'), true)
  assert.equal(satisfiesFoliaRange('0.8.3', null), true)
  assert.equal(satisfiesFoliaRange('0.8.3', undefined), true)
  assert.equal(satisfiesFoliaRange('bogus', '>=0.8.0'), false)
  assert.equal(parseFoliumHostRange('*')?.length, 0)
  assert.equal(parseFoliumHostRange('nope'), null)
  assert.equal(parseFoliumHostRange(''), null)
  assert.equal(parseFoliumHostRange('>=0.8.0 <0.9.0')?.length, 2)
})

test('scanClientRegistrations 静态提取 visualizers/backgrounds 的 register id', () => {
  assert.deepEqual(scanClientRegistrations(VIZ_CLIENT), {
    kinds: ['visualizer'],
    visualizerIds: ['demo-viz'],
    backgroundIds: [],
  })
  const both = scanClientRegistrations([
    "folium.registries.backgrounds.register({ id: 'bg-a', mount() {} });",
    'folium.registries.visualizers.register({',
    '  id: "viz-b",',
    '  mount() {}',
    '});',
    "folium.registries.visualizers.register({ label: 'no-id' });",
    "foo.backgrounds.register({ id: 'Bad_ID' });",
  ].join('\n'))
  assert.deepEqual(both.kinds, ['visualizer', 'background'])
  assert.deepEqual(both.visualizerIds, ['viz-b'])
  assert.deepEqual(both.backgroundIds, ['bg-a'])
  assert.deepEqual(scanClientRegistrations(''), { kinds: [], visualizerIds: [], backgroundIds: [] })
  assert.equal(isSafeModPath('assets/a.png'), true)
  assert.equal(isSafeModPath('../x'), false)
  assert.equal(isSafeModPath('a\\b'), false)
  assert.equal(isSafeModPath('/abs'), false)
  assert.equal(isSafeModPath('C:/abs'), false)
})

test('目录发现：加载 visualizer/background/main-only，错误记录可见，描述符是 Folia modClients 形状', async () => {
  const tmp = tempDir()
  const modsDir = path.join(tmp, 'mods')

  writeModDir(modsDir, 'demo-mod', manifest({
    version: '1.2.3', folia: '>=0.8.2 <0.9.0', permissions: ['net.fetch'], preview: 'preview.png',
  }), { 'client.mjs': VIZ_CLIENT, 'preview.png': new Uint8Array([137, 80, 78, 71]), 'assets/extra.txt': 'extra file body' })

  // Folia also accepts mod.json in exactly one subfolder of the mods entry.
  writeModDir(path.join(modsDir, 'nested'), 'inner', manifest({
    id: 'nested-mod', name: 'Nested Mod', version: '0.1.0', author: 'other', description: 'nested', client: 'client.mjs',
  }), { 'client.mjs': BG_CLIENT })

  writeModDir(modsDir, 'main-only', { folium: 1, id: 'main-only', name: 'Main Only', version: '1.0.0', main: 'main.cjs' }, { 'main.cjs': 'module.exports = {}\n' })

  writeModDir(modsDir, 'prompt-mod', manifest({
    folium: 2, id: 'prompt-mod', name: 'Prompt Mod', version: '1.0.12', author: 'baixiao', permissions: ['filesystem.data'],
    repository: 'https://github.com/author/mod', bugs: 'https://github.com/author/mod/issues', contexts: ['main', 'export'],
  }), { 'client.mjs': VIZ_CLIENT.replaceAll('demo-viz', 'prompt-viz') })
  writeModDir(modsDir, 'broken-mod', manifest({ folium: 3, id: 'broken-mod', name: 'Broken Mod' }), { 'client.mjs': VIZ_CLIENT })
  writeModDir(modsDir, 'old-version', manifest({ id: 'old-version', name: 'Old Version', folia: '>=0.7.21 <0.8.0' }), { 'client.mjs': VIZ_CLIENT })
  fs.mkdirSync(path.join(modsDir, 'not-a-mod'), { recursive: true })

  const registry = createModRegistry({
    modsDir,
    clientBaseUrl: 'http://127.0.0.1:4321/__sharemusic-folia/mods',
    logger: silent,
  })
  const snapshot = await registry.start()
  assert.equal(snapshot.revision, 1)
  assert.equal(snapshot.modsDir, modsDir)
  assert.equal(snapshot.counts.total, 7)
  assert.equal(snapshot.counts.loaded, 4)
  assert.equal(snapshot.counts.errors, 3)

  const byId = new Map(snapshot.records.map((record) => [record.id, record]))
  assert.deepEqual([...byId.keys()].sort(), ['broken-mod', 'demo-mod', 'main-only', 'nested-mod', 'not-a-mod', 'old-version', 'prompt-mod'])

  const demo = byId.get('demo-mod')!
  assert.equal(demo.status, 'loaded')
  assert.equal(demo.error, null)
  assert.equal(demo.name, 'Demo Mod')
  assert.equal(demo.version, '1.2.3')
  assert.equal(demo.author, 'tester')
  assert.equal(demo.description, 'demo description')
  assert.deepEqual(demo.permissions, ['net.fetch'])
  assert.deepEqual(demo.source, { kind: 'dir', path: path.join(modsDir, 'demo-mod') })
  assert.equal(demo.dirPath, path.join(modsDir, 'demo-mod'))
  assert.equal(demo.clientRelative, 'client.mjs')
  assert.equal(demo.digest, sha256(VIZ_CLIENT))
  assert.match(demo.clientUrl!, /^http:\/\/127\.0\.0\.1:4321\/__sharemusic-folia\/mods\/demo-mod\/client\.mjs\?v=[a-f0-9]{16}$/)
  assert.deepEqual(demo.kinds, ['visualizer'])
  assert.deepEqual(demo.visualizerIds, ['demo-viz'])
  assert.deepEqual(demo.backgroundIds, [])
  assert.deepEqual(demo.modes, ['mod:demo-mod:demo-viz'])
  assert.deepEqual(demo.probe, { status: 'skipped', error: null })

  const descriptor = demo.descriptor!
  assert.equal(descriptor.id, 'demo-mod')
  assert.equal(descriptor.name, 'Demo Mod')
  assert.equal(descriptor.version, '1.2.3')
  assert.equal(descriptor.author, 'tester')
  assert.equal(descriptor.description, 'demo description')
  assert.deepEqual(descriptor.permissions, ['net.fetch'])
  assert.equal(descriptor.status, 'loaded')
  assert.equal(descriptor.error, null)
  assert.equal(descriptor.enabled, true)
  assert.equal(descriptor.clientUrl, demo.clientUrl)
  assert.equal(descriptor.trustStale, false)
  assert.equal(descriptor.signature.status, 'unsigned')
  assert.equal(descriptor.devSource, false)
  assert.deepEqual(descriptor.experimental, [])
  assert.deepEqual(descriptor.embedOrigins, [])
  assert.equal(descriptor.folia, '>=0.8.2 <0.9.0')
  assert.equal(descriptor.hasMain, false)
  assert.equal(descriptor.loadOrder, null)
  assert.deepEqual(descriptor.warnings, [])
  assert.equal(descriptor.folium, 1)
  assert.equal(descriptor.tier, 'user')
  assert.equal(descriptor.kind, 'standard')
  assert.equal(descriptor.contexts, null)
  assert.equal(descriptor.mainState, 'none')
  assert.deepEqual(descriptor.kinds, ['visualizer'])
  assert.deepEqual(descriptor.visualizerIds, ['demo-viz'])
  assert.deepEqual(descriptor.modes, ['mod:demo-mod:demo-viz'])

  const nested = byId.get('nested-mod')!
  assert.equal(nested.status, 'loaded')
  assert.equal(nested.source.path, path.join(modsDir, 'nested'))
  assert.equal(nested.dirPath, path.join(modsDir, 'nested', 'inner'))
  assert.deepEqual(nested.kinds, ['background'])
  assert.deepEqual(nested.backgroundIds, ['starfield'])
  assert.deepEqual(nested.modes, ['mod:nested-mod:starfield'])
  assert.equal(nested.clientUrl, buildModClientUrl('nested-mod', 'client.mjs', nested.digest, 'http://127.0.0.1:4321/__sharemusic-folia/mods'))

  const promptMod = byId.get('prompt-mod')!
  assert.equal(promptMod.status, 'loaded')
  assert.deepEqual(promptMod.kinds, ['visualizer'])
  assert.deepEqual(promptMod.visualizerIds, ['prompt-viz'])
  assert.equal(promptMod.descriptor?.folium, 2, 'the renderer must receive folium:2, not a hard-coded folium:1 descriptor')
  assert.deepEqual(promptMod.descriptor?.contexts, ['main', 'export'])
  assert.equal(promptMod.manifest?.repository, 'https://github.com/author/mod')

  const mainOnly = byId.get('main-only')!
  assert.equal(mainOnly.status, 'loaded')
  assert.equal(mainOnly.clientRelative, null)
  assert.equal(mainOnly.clientUrl, null)
  assert.equal(mainOnly.descriptor?.hasMain, true)
  assert.equal(mainOnly.descriptor?.clientUrl, null)
  assert.deepEqual(mainOnly.modes, [])

  assert.match(byId.get('broken-mod')!.error!, /unsupported folium version 3/)
  assert.equal(byId.get('broken-mod')!.status, 'error')
  assert.match(byId.get('old-version')!.error!, /incompatible Folia version/)
  assert.match(byId.get('not-a-mod')!.error!, /manifest-missing/)
  for (const id of ['broken-mod', 'old-version', 'not-a-mod']) {
    assert.equal(byId.get(id)!.descriptor, null)
    assert.equal(byId.get(id)!.clientUrl, null)
  }

  assert.deepEqual(registry.list().map((mod) => mod.id).sort(), ['demo-mod', 'nested-mod', 'prompt-mod'])
  assert.deepEqual(snapshot.mods.map((mod) => mod.id).sort(), ['demo-mod', 'nested-mod', 'prompt-mod'])
  assert.deepEqual(snapshot.visualizerModes, ['mod:demo-mod:demo-viz', 'mod:prompt-mod:prompt-viz'])
  assert.deepEqual(snapshot.backgroundModes, ['mod:nested-mod:starfield'])
  assert.equal(registry.clientUrlOf('demo-mod'), demo.clientUrl)
  assert.equal(registry.clientUrlOf('main-only'), null)
  assert.equal(registry.clientUrlOf('missing'), null)

  // Registered local URL route: serves the client entry and sibling files only.
  const routed = await registry.handleRoute(demo.clientUrl!)
  assert.ok(routed)
  assert.equal(routed.status, 200)
  assert.equal(routed.body.toString('utf8'), VIZ_CLIENT)
  assert.match(routed.headers['content-type'], /^text\/javascript/)
  assert.equal(routed.headers['access-control-allow-origin'], '*')

  const relative = await registry.handleRoute('/__sharemusic-folia/mods/demo-mod/client.mjs?v=anytag')
  assert.equal(relative?.status, 200)
  assert.equal(relative?.body.toString('utf8'), VIZ_CLIENT)

  const sibling = await registry.handleRoute('/__sharemusic-folia/mods/demo-mod/assets/extra.txt')
  assert.equal(sibling?.status, 200)
  assert.equal(sibling?.body.toString('utf8'), 'extra file body')
  assert.match(sibling!.headers['content-type'], /^text\/plain/)

  assert.equal((await registry.handleRoute('/__sharemusic-folia/mods/no-such/client.mjs'))?.status, 404)
  assert.equal((await registry.handleRoute('/__sharemusic-folia/mods/demo-mod/missing.mjs'))?.status, 404)
  assert.equal((await registry.handleRoute('/elsewhere')) , null)
  for (const bad of [
    '/__sharemusic-folia/mods/demo-mod/../../package.json',
    '/__sharemusic-folia/mods/demo-mod/%2e%2e/%2e%2e/package.json',
    '/__sharemusic-folia/mods/demo-mod/..%2Fpackage.json',
    '/__sharemusic-folia/mods/demo-mod/a%5Cb.txt',
    '/__sharemusic-folia/mods/demo-mod/assets%2F..%2F..%2F..%2Fpackage.json',
  ]) {
    const response = await registry.handleRoute(bad)
    assert.ok(response, `expected a response for ${bad}`)
    assert.equal(response.status, 400, `expected 400 for ${bad}`)
  }
  assert.equal((await registry.handleRoute('/__sharemusic-folia/mods'))?.status, 404)
  assert.equal((await registry.handleRoute('/__sharemusic-folia/mods/'))?.status, 404)
  registry.dispose()
})

test('目录 refresh：修改 client 更新 digest/url/ids，删除目录后记录消失，onChange 收到快照', async () => {
  const tmp = tempDir()
  const modsDir = path.join(tmp, 'mods')
  const modDir = writeModDir(modsDir, 'updatable', manifest({ id: 'updatable', name: 'Updatable' }), { 'client.mjs': VIZ_CLIENT })

  const events: number[] = []
  const registry = createModRegistry({ modsDir, logger: silent, onChange: (snapshot) => events.push(snapshot.revision) })
  const first = await registry.start()
  assert.equal(first.revision, 1)
  assert.deepEqual(events, [1])
  const before = first.records.find((record) => record.id === 'updatable')!
  assert.deepEqual(before.visualizerIds, ['demo-viz'])

  fs.writeFileSync(path.join(modDir, 'client.mjs'), TWO_VIZ_CLIENT)
  const second = await registry.refresh()
  assert.equal(second.revision, 2)
  assert.deepEqual(events, [1, 2])
  const afterEdit = second.records.find((record) => record.id === 'updatable')!
  assert.deepEqual(afterEdit.visualizerIds, ['viz-one', 'viz-two'])
  assert.deepEqual(afterEdit.modes, ['mod:updatable:viz-one', 'mod:updatable:viz-two'])
  assert.notEqual(afterEdit.digest, before.digest)
  assert.notEqual(afterEdit.clientUrl, before.clientUrl)
  assert.equal(afterEdit.status, 'loaded')

  fs.rmSync(modDir, { recursive: true, force: true })
  const third = await registry.refresh()
  assert.equal(third.revision, 3)
  assert.equal(third.records.length, 0)
  assert.equal(third.mods.length, 0)
  assert.equal(registry.list().length, 0)
  assert.deepEqual(events, [1, 2, 3])
  assert.equal((await registry.handleRoute(before.clientUrl!))?.status, 404)
  registry.dispose()
})

test('重复 mod id：先到者 loaded，后到者 error；移除前者后后者可加载', async () => {
  const tmp = tempDir()
  const modsDir = path.join(tmp, 'mods')
  const aDir = writeModDir(modsDir, 'a-copy', manifest({ id: 'dup-mod', name: 'Dup A' }), { 'client.mjs': VIZ_CLIENT })
  writeModDir(modsDir, 'b-copy', manifest({ id: 'dup-mod', name: 'Dup B' }), { 'client.mjs': BG_CLIENT })
  const registry = createModRegistry({ modsDir, logger: silent })
  const snapshot = await registry.start()
  const a = snapshot.records.find((record) => record.name === 'Dup A')!
  const b = snapshot.records.find((record) => record.name === 'Dup B')!
  assert.equal(a.status, 'loaded')
  assert.equal(b.status, 'error')
  assert.match(b.error!, /duplicate mod id "dup-mod"/)
  assert.equal(b.descriptor, null)
  assert.deepEqual(snapshot.mods.map((mod) => mod.name), ['Dup A'])
  assert.deepEqual(snapshot.visualizerModes, ['mod:dup-mod:demo-viz'])
  assert.deepEqual(snapshot.backgroundModes, [])

  fs.rmSync(aDir, { recursive: true, force: true })
  const next = await registry.refresh()
  assert.deepEqual(next.mods.map((mod) => mod.name), ['Dup B'])
  assert.deepEqual(next.backgroundModes, ['mod:dup-mod:starfield'])
  assert.equal(next.records.find((record) => record.name === 'Dup B')!.status, 'loaded')
  registry.dispose()
})

test('ZIP 发现：顶层目录与根级 mod.json 都可加载，解压到 cacheDir，重复扫描复用并按新包重解压', async () => {
  const tmp = tempDir()
  const modsDir = path.join(tmp, 'mods')
  const cacheDir = path.join(modsDir, '.extracted')

  const zipCode = "export default function activate(folium) { folium.registries.visualizers.register({ id: 'zip-viz', mount() {} }); }\n"
  const zipManifest = manifest({
    id: 'zip-mod', name: 'Zip Mod', version: '2.0.0', author: 'zipster', description: 'from zip',
    permissions: ['filesystem.data'], folia: '>=0.8.0',
  })
  writeZipFile(modsDir, 'zipmod.zip', {
    'zipmod/mod.json': JSON.stringify(zipManifest),
    'zipmod/client.mjs': zipCode,
    'zipmod/assets/data.json': '{"hi":true}',
  })
  const rootCode = "export default function activate(folium) { folium.registries.backgrounds.register({ id: 'root-bg', mount() {} }); }\n"
  writeZipFile(modsDir, 'rootzip.zip', {
    'mod.json': JSON.stringify(manifest({ id: 'root-mod', name: 'Root Zip', version: '1.0.0', client: 'client.mjs' })),
    'client.mjs': rootCode,
  })

  const registry = createModRegistry({ modsDir, logger: silent })
  const first = await registry.start()
  assert.equal(first.counts.errors, 0)
  assert.equal(first.counts.loaded, 2)

  const zipRecord = first.records.find((record) => record.id === 'zip-mod')!
  assert.equal(zipRecord.status, 'loaded')
  assert.deepEqual(zipRecord.source, { kind: 'zip', path: path.join(modsDir, 'zipmod.zip') })
  assert.equal(zipRecord.dirPath, path.join(cacheDir, 'zipmod'))
  assert.equal(zipRecord.clientRelative, 'client.mjs')
  assert.equal(zipRecord.digest, sha256(zipCode))
  assert.match(zipRecord.clientUrl!, /^\/__sharemusic-folia\/mods\/zip-mod\/client\.mjs\?v=[a-f0-9]{16}$/)
  assert.deepEqual(zipRecord.visualizerIds, ['zip-viz'])
  assert.deepEqual(zipRecord.kinds, ['visualizer'])
  assert.ok(fs.existsSync(path.join(cacheDir, 'zipmod', '.sharemusic-meta.json')))
  assert.ok(fs.existsSync(path.join(cacheDir, 'zipmod', 'assets', 'data.json')))

  const rootRecord = first.records.find((record) => record.id === 'root-mod')!
  assert.equal(rootRecord.status, 'loaded')
  assert.equal(rootRecord.dirPath, path.join(cacheDir, 'rootzip'))
  assert.deepEqual(rootRecord.kinds, ['background'])
  assert.deepEqual(rootRecord.backgroundIds, ['root-bg'])
  assert.deepEqual(rootRecord.modes, ['mod:root-mod:root-bg'])

  const routed = await registry.handleRoute(zipRecord.clientUrl!)
  assert.equal(routed?.status, 200)
  assert.equal(routed?.body.toString('utf8'), zipCode)
  const asset = await registry.handleRoute('/__sharemusic-folia/mods/zip-mod/assets/data.json')
  assert.equal(asset?.status, 200)
  assert.equal(asset?.body.toString('utf8'), '{"hi":true}')
  assert.match(asset!.headers['content-type'], /^application\/json/)

  // Same archive digest: extraction is reused (no swap, marker survives).
  const marker = path.join(zipRecord.dirPath!, '.marker')
  fs.writeFileSync(marker, 'keep')
  const second = await registry.refresh()
  assert.equal(second.revision, 2)
  assert.ok(fs.existsSync(marker), 'unchanged zip reuse should keep extracted dir')
  assert.equal(second.records.find((record) => record.id === 'zip-mod')!.clientUrl, zipRecord.clientUrl)

  // New archive: re-extract cleanly with the new version/id.
  const newCode = "export default function activate(folium) { folium.registries.visualizers.register({ id: 'zip-viz-two', mount() {} }); }\n"
  writeZipFile(modsDir, 'zipmod.zip', {
    'zipmod/mod.json': JSON.stringify({ ...zipManifest, version: '2.1.0' }),
    'zipmod/client.mjs': newCode,
    'zipmod/assets/data.json': '{"hi":true}',
  })
  const third = await registry.refresh()
  const updated = third.records.find((record) => record.id === 'zip-mod')!
  assert.equal(updated.version, '2.1.0')
  assert.deepEqual(updated.visualizerIds, ['zip-viz-two'])
  assert.equal(updated.digest, sha256(newCode))
  assert.notEqual(updated.clientUrl, zipRecord.clientUrl)
  assert.equal(fs.existsSync(marker), false, 'new archive replaces old extraction')
  assert.equal((await registry.handleRoute(updated.clientUrl!))?.status, 200)

  fs.rmSync(path.join(modsDir, 'zipmod.zip'))
  const fourth = await registry.refresh()
  assert.equal(fourth.records.some((record) => record.id === 'zip-mod'), false)
  assert.equal(fourth.records.some((record) => record.id === 'root-mod'), true)
  registry.dispose()
})

test('ZIP 安全：拒绝路径穿越/绝对路径/反斜杠，并执行体积与条目数上限', async () => {
  assert.equal(MOD_LIMITS.maxArchiveBytes, 96 * 1024 * 1024)
  assert.equal(MOD_LIMITS.maxEntries, 2000)
  assert.equal(MOD_LIMITS.maxTotalBytes, 96 * 1024 * 1024)
  assert.equal(MOD_LIMITS.maxFileBytes, 64 * 1024 * 1024)

  const tmp = tempDir()
  const modsDir = path.join(tmp, 'mods')
  const okManifest = JSON.stringify(manifest({ id: 'evil-mod', name: 'Evil' }))
  const evilFiles: Array<[string, string]> = [
    ['evil-traverse.zip', '../evil-traverse.txt'],
    ['evil-nested.zip', 'zipmod/../../evil-nested.txt'],
    ['evil-absolute.zip', '/evil-absolute.txt'],
    ['evil-backslash.zip', 'zipmod\\evil.txt'],
  ]
  for (const [zipName, evilPath] of evilFiles) {
    writeZipFile(modsDir, zipName, {
      [evilPath]: 'pwned',
      'zipmod/mod.json': okManifest,
      'zipmod/client.mjs': 'export default function activate() {}\n',
    })
  }
  const registry = createModRegistry({ modsDir, logger: silent })
  const snapshot = await registry.start()
  assert.equal(snapshot.counts.loaded, 0)
  for (const [zipName] of evilFiles) {
    const record = snapshot.records.find((item) => item.source.path.endsWith(zipName))!
    assert.equal(record.status, 'error')
    assert.equal(record.error, 'zip-unsafe-path', `${zipName}: ${record.error}`)
  }
  for (const leftover of ['evil-traverse.txt', 'evil-nested.txt', 'evil-absolute.txt', 'evil.txt']) {
    assert.equal(fs.existsSync(path.join(tmp, leftover)), false)
    assert.equal(fs.existsSync(path.join(modsDir, leftover)), false)
  }
  assert.equal(fs.existsSync(path.join(modsDir, '.extracted')), false)
  registry.dispose()

  // Direct reader errors.
  assert.deepEqual(readModZipEntries(new Uint8Array([1, 2, 3])), { ok: false, error: 'zip-corrupt' })
  assert.deepEqual(readModZipEntries(new Uint8Array(16), { maxArchiveBytes: 4 }), { ok: false, error: 'zip-too-large' })
  assert.deepEqual(readModZipEntries(zipSync({})), { ok: false, error: 'zip-empty' })
  const noManifestRead = readModZipEntries(makeZip({ 'a.txt': 'x' }))
  assert.equal(noManifestRead.ok, true)
  if (noManifestRead.ok) assert.equal(resolveModZipRoot(noManifestRead.entries).ok, false)

  const checkError = async (name: string, limits: Record<string, number>, files: Record<string, string>, expected: string) => {
    const dir = path.join(tmp, name)
    writeZipFile(dir, 'limit.zip', files)
    const r = createModRegistry({ modsDir: dir, logger: silent, limits })
    const s = await r.start()
    const record = s.records[0]
    assert.equal(record.status, 'error', `${name}: ${record.error}`)
    assert.equal(record.error, expected, name)
    assert.equal(fs.existsSync(path.join(dir, '.extracted', 'limit')), false, `${name} must not extract`)
    r.dispose()
  }
  const smallManifest = JSON.stringify(manifest({ id: 'limit-mod', name: 'Limit' }))
  await checkError('too-many', { maxEntries: 2 }, { 'limit/mod.json': smallManifest, 'limit/client.mjs': 'x', 'limit/extra.txt': 'y' }, 'zip-too-many-entries')
  await checkError('too-large-file', { maxFileBytes: 4096 }, { 'limit/mod.json': smallManifest, 'limit/client.mjs': 'x', 'limit/big.bin': 'a'.repeat(5000) }, 'zip-too-large')
  await checkError('too-large-total', { maxTotalBytes: 200 }, { 'limit/mod.json': smallManifest, 'limit/client.mjs': 'x'.repeat(400) }, 'zip-too-large')
  await checkError('too-large-archive', { maxArchiveBytes: 16 }, { 'limit/mod.json': smallManifest, 'limit/client.mjs': 'x' }, 'zip-too-large')
  await checkError('manifest-too-large', { maxManifestBytes: 20 }, { 'limit/mod.json': smallManifest, 'limit/client.mjs': 'x' }, 'manifest-too-large')

  // An unknown future folium version inside a ZIP is rejected before extraction.
  const dir = path.join(tmp, 'folium2')
  writeZipFile(dir, 'future.zip', { 'future/mod.json': JSON.stringify(manifest({ id: 'future-mod', folium: 3 })), 'future/client.mjs': 'x' })
  const futureRegistry = createModRegistry({ modsDir: dir, logger: silent })
  const future = await futureRegistry.start()
  assert.equal(future.records[0].status, 'error')
  assert.match(future.records[0].error!, /unsupported folium version 3/)
  assert.equal(fs.existsSync(path.join(dir, '.extracted', 'future')), false)
  futureRegistry.dispose()

  // Ambiguous / missing roots.
  const ambiguous = readModZipEntries(makeZip({
    'one/mod.json': smallManifest,
    'two/mod.json': smallManifest,
  }))
  assert.equal(ambiguous.ok, true)
  if (ambiguous.ok) {
    const root = resolveModZipRoot(ambiguous.entries)
    assert.equal(root.ok, false)
    if (!root.ok) assert.equal(root.error, 'zip-ambiguous-root')
  }
  const noManifest = readModZipEntries(makeZip({ 'a/file.txt': 'x' }))
  assert.equal(noManifest.ok, true)
  if (noManifest.ok) {
    const root = resolveModZipRoot(noManifest.entries)
    assert.equal(root.ok, false)
    if (!root.ok) assert.equal(root.error, 'zip-no-manifest')
  }

  // safeExtractModZip composite writes inside dest and refuses traversal without creating anything.
  const dest = path.join(tmp, 'extract-out')
  const extracted = safeExtractModZip(makeZip({ 'mod/client.mjs': 'ok', 'mod/mod.json': smallManifest }), dest)
  assert.equal(extracted.ok, true)
  if (extracted.ok) {
    assert.equal(fs.readFileSync(path.join(dest, 'client.mjs'), 'utf8'), 'ok')
    assert.deepEqual(extracted.files.sort(), ['client.mjs', 'mod.json'])
  }
  const refusedDest = path.join(tmp, 'refused-out')
  const refused = safeExtractModZip(makeZip({ '../evil.txt': 'x', 'mod/mod.json': smallManifest }), refusedDest)
  assert.equal(refused.ok, false)
  assert.equal(fs.existsSync(refusedDest), false)
  assert.equal(fs.existsSync(path.join(tmp, 'evil.txt')), false)
})

test('probe 异步钩子：成功可替换/补充 kinds 与 ids，拒绝或抛错记为 error', async () => {
  const tmp = tempDir()
  const modsDir = path.join(tmp, 'mods')
  writeModDir(modsDir, 'probe-mod', manifest({ id: 'probe-mod', name: 'Probe Mod' }), {
    'client.mjs': VIZ_CLIENT,
    'assets/note.txt': 'hello probe',
  })
  writeModDir(modsDir, 'bad-probe', manifest({ id: 'bad-probe', name: 'Bad Probe' }), { 'client.mjs': VIZ_CLIENT })
  writeModDir(modsDir, 'throw-probe', manifest({ id: 'throw-probe', name: 'Throw Probe' }), { 'client.mjs': VIZ_CLIENT })

  const seen: Array<{ id: string; clientPath: string | null; hasRegister: boolean }> = []
  const probe = async (context: any) => {
    seen.push({ id: context.id, clientPath: context.clientPath, hasRegister: context.clientSource.includes('visualizers.register') })
    if (context.id === 'bad-probe') return { ok: false, error: 'no frame' }
    if (context.id === 'throw-probe') throw new Error('boom')
    assert.equal(context.readFile('assets/note.txt')?.toString('utf8'), 'hello probe')
    assert.equal(context.readFile('../escape.txt'), null)
    return { ok: true, kinds: ['visualizer', 'background'], visualizerIds: ['probed-viz'], backgroundIds: ['probed-bg'] }
  }
  const registry = createModRegistry({ modsDir, logger: silent, probe })
  const snapshot = await registry.start()
  assert.equal(snapshot.counts.loaded, 1)
  assert.equal(snapshot.counts.errors, 2)
  assert.ok(seen.some((entry) => entry.id === 'probe-mod' && entry.hasRegister && entry.clientPath?.endsWith('client.mjs')))

  const good = snapshot.records.find((record) => record.id === 'probe-mod')!
  assert.equal(good.status, 'loaded')
  assert.deepEqual(good.probe, { status: 'ok', error: null })
  assert.deepEqual(good.kinds, ['visualizer', 'background'])
  assert.deepEqual(good.visualizerIds, ['probed-viz'])
  assert.deepEqual(good.backgroundIds, ['probed-bg'])
  assert.deepEqual(good.modes, ['mod:probe-mod:probed-viz', 'mod:probe-mod:probed-bg'])

  const bad = snapshot.records.find((record) => record.id === 'bad-probe')!
  assert.equal(bad.status, 'error')
  assert.match(bad.error!, /probe failed/)
  assert.match(bad.error!, /no frame/)
  assert.equal(bad.probe.status, 'failed')
  assert.equal(bad.descriptor, null)

  const thrown = snapshot.records.find((record) => record.id === 'throw-probe')!
  assert.equal(thrown.status, 'error')
  assert.match(thrown.error!, /probe failed: boom/)
  assert.deepEqual(thrown.probe, { status: 'failed', error: 'boom' })
  assert.equal(thrown.descriptor, null)

  assert.deepEqual(snapshot.mods.map((mod) => mod.id), ['probe-mod'])
  assert.deepEqual(snapshot.visualizerModes, ['mod:probe-mod:probed-viz'])
  assert.deepEqual(snapshot.backgroundModes, ['mod:probe-mod:probed-bg'])

  // No probe → static ids only, probe skipped.
  const staticOnly = createModRegistry({ modsDir, logger: silent })
  const plain = (await staticOnly.start()).records.find((record) => record.id === 'probe-mod')!
  assert.deepEqual(plain.probe, { status: 'skipped', error: null })
  assert.deepEqual(plain.visualizerIds, ['demo-viz'])
  assert.deepEqual(plain.kinds, ['visualizer'])
  staticOnly.dispose()
  registry.dispose()
})

test('autoWatch：目录/ZIP 变化后防抖刷新，删除后消失，dispose 后可安全清理', async () => {
  const tmp = tempDir()
  const modsDir = path.join(tmp, 'mods')
  fs.mkdirSync(modsDir, { recursive: true })
  const registry = createModRegistry({ modsDir, logger: silent, autoWatch: true, debounceMs: 40 })
  try {
    const initial = await registry.start()
    assert.equal(initial.revision, 1)
    assert.equal(initial.mods.length, 0)

    const modDir = writeModDir(modsDir, 'watched-mod', manifest({ id: 'watched-mod', name: 'Watched Mod' }), { 'client.mjs': VIZ_CLIENT })
    await waitFor(() => registry.getSnapshot().records.some((record) => record.id === 'watched-mod' && record.status === 'loaded'), 'watched mod discovery')
    assert.deepEqual(registry.getSnapshot().records.find((record) => record.id === 'watched-mod')!.visualizerIds, ['demo-viz'])

    fs.writeFileSync(path.join(modDir, 'client.mjs'), TWO_VIZ_CLIENT)
    await waitFor(() => (registry.getSnapshot().records.find((record) => record.id === 'watched-mod')?.visualizerIds.length ?? 0) === 2, 'watched mod client update')
    assert.deepEqual(registry.getSnapshot().records.find((record) => record.id === 'watched-mod')!.visualizerIds, ['viz-one', 'viz-two'])

    fs.rmSync(modDir, { recursive: true, force: true })
    await waitFor(() => !registry.getSnapshot().records.some((record) => record.id === 'watched-mod'), 'watched mod removal')
    assert.ok(registry.getSnapshot().revision > 1)
  } finally {
    registry.dispose()
  }
})

test('Node http 本地路由：clientUrl 可直接 fetch，CORS/HEAD/OPTIONS/405 正确', async () => {
  const tmp = tempDir()
  const modsDir = path.join(tmp, 'mods')
  writeModDir(modsDir, 'served-mod', manifest({ id: 'served-mod', name: 'Served Mod' }), { 'client.mjs': VIZ_CLIENT })
  const registry = createModRegistry({ modsDir, logger: silent })
  await registry.start()

  const server = http.createServer((req, res) => {
    void registry.handleNodeRequest(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404
        res.end('outside')
      }
    }, () => {
      res.statusCode = 500
      res.end('error')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const origin = `http://127.0.0.1:${address.port}`
    const snapshot = registry.setClientBaseUrl(`${origin}/__sharemusic-folia/mods`)
    const mod = snapshot.mods.find((item) => item.id === 'served-mod')!
    assert.ok(mod.clientUrl?.startsWith(`${origin}/__sharemusic-folia/mods/served-mod/client.mjs?v=`))

    const response = await fetch(mod.clientUrl!)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /^text\/javascript/)
    assert.equal(response.headers.get('access-control-allow-origin'), '*')
    assert.equal(await response.text(), VIZ_CLIENT)

    const head = await fetch(mod.clientUrl!, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(VIZ_CLIENT)))
    assert.equal(await head.text(), '')

    const options = await fetch(mod.clientUrl!, { method: 'OPTIONS' })
    assert.equal(options.status, 204)

    const post = await fetch(mod.clientUrl!, { method: 'POST' })
    assert.equal(post.status, 405)

    const outside = await fetch(`${origin}/not-ours`)
    assert.equal(outside.status, 404)
    assert.equal(await outside.text(), 'outside')

    const missing = await fetch(`${origin}/__sharemusic-folia/mods/served-mod/nope.mjs`)
    assert.equal(missing.status, 404)
    assert.equal((await missing.json() as { error: string }).error, 'not-found')

    const traversal = await fetch(`${origin}/__sharemusic-folia/mods/served-mod/%2e%2e/%2e%2e/package.json`)
    assert.ok([400, 404].includes(traversal.status), `expected traversal rejection, got ${traversal.status}`)
    const traversalBody = await traversal.text()
    assert.ok(!traversalBody.includes('"name": "koishi-plugin-sharemusic-folia"'))
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    registry.dispose()
  }
})

test('buildModRuntimeInfo / resolveModRoot / clientDigest 等纯函数', () => {
  const tmp = tempDir()
  const modsDir = path.join(tmp, 'mods')
  writeModDir(path.join(modsDir, 'nested-entry'), 'inner', manifest({ id: 'x-mod' }), { 'client.mjs': VIZ_CLIENT })
  assert.equal(resolveModRoot(path.join(modsDir, 'nested-entry')), path.join(modsDir, 'nested-entry', 'inner'))
  assert.equal(resolveModRoot(path.join(modsDir, 'missing')), path.join(modsDir, 'missing'))
  assert.equal(resolveModRoot(path.join(modsDir, 'nested-entry', 'inner')), path.join(modsDir, 'nested-entry', 'inner'))
  assert.equal(clientDigest(VIZ_CLIENT), sha256(VIZ_CLIENT))
  assert.equal(buildModRuntimeInfo({
    id: 'x', name: 'X', version: null, author: null, description: null, permissions: [], status: 'error', error: 'bad',
    manifest: null, source: { kind: 'dir', path: 'p' }, dirPath: null, clientRelative: null, clientUrl: null, digest: null,
    kinds: [], visualizerIds: [], backgroundIds: [], modes: [], probe: { status: 'skipped', error: null }, descriptor: null,
  }), null)
})
