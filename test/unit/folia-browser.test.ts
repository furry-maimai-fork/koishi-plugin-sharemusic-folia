import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { zipSync } from 'fflate'
import {
  DEFAULT_FOLIA_THEME,
  FoliaRenderError,
  analyzeRgbaAlpha,
  createFoliaBrowserRenderer,
  createModClientDescriptor,
  decodePngToRgba,
  describeModDirectories,
  describeModDirectory,
  extractModZip,
  findActiveLineIndex,
  normalizeExportConfig,
  normalizeLyricLines,
  normalizeTheme,
  pickPreviewFrame,
  readPngDimensions,
  resolveBrowserExecutable,
  segmentLyricText,
  startFoliaStaticServer,
  type FoliaLine,
  type LyricLineInput,
} from '../../src/render/folia-browser'
import { songSeed } from '../../src/render/song-seed'

const FIXTURES = path.resolve(__dirname, '../fixtures/render')
const tmpDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), `folia-${prefix}-`))
const plainLines = (): LyricLineInput[] => [
  { startTime: 2, endTime: 4, fullText: 'second' },
  { startTime: 0, endTime: 2, fullText: '第一句 ok' },
  { startTime: 4, endTime: 4, fullText: 'zero length dropped' },
  { startTime: 5, endTime: 4, fullText: 'backwards dropped' },
  { startTime: Number.NaN, endTime: 6, fullText: 'nan dropped' },
  null as unknown as LyricLineInput,
]

test('segmentLyricText keeps every character and splits CJK per character', () => {
  for (const text of ['Hello world', '第三句中文歌词测试', 'mixed 中文, punctuation!', 'emoji 🎵 test', '', 'a\nb\t c']) {
    assert.equal(segmentLyricText(text).join(''), text)
  }
  assert.deepEqual(segmentLyricText('Hello world'), ['Hello ', 'world'])
  assert.deepEqual(segmentLyricText('Hello world again'), ['Hello ', 'world ', 'again'])
  assert.deepEqual(segmentLyricText('中文 ok'), ['中', '文', ' ', 'ok'])
  assert.equal(segmentLyricText('').length, 0)
})

test('normalizeLyricLines sorts, drops invalid lines and builds proportional word timings', () => {
  const lines = normalizeLyricLines(plainLines())
  assert.deepEqual(lines.map((line) => line.fullText), ['第一句 ok', 'second'])
  assert.deepEqual(lines.map((line) => line.startTime), [0, 2])
  const first = lines[0]
  assert.equal(first.words.map((word) => word.text).join(''), first.fullText)
  assert.equal(first.words[0].startTime, 0)
  assert.equal(first.words[first.words.length - 1].endTime, 2)
  for (let index = 1; index < first.words.length; index += 1) {
    assert.ok(first.words[index].startTime >= first.words[index - 1].startTime)
    assert.ok(first.words[index - 1].endTime <= first.words[index].endTime + 1e-9)
  }
  for (const word of lines.flatMap((line) => line.words)) {
    assert.ok(word.startTime >= 0 && word.endTime <= 4 && word.endTime >= word.startTime)
  }
})

test('normalizeLyricLines preserves real word timings and optional metadata', () => {
  const input: LyricLineInput[] = [{
    startTime: 1, endTime: 5, translation: '译文', romanization: 'romaji', isChorus: true,
    fullText: 'Hello world',
    words: [
      { text: 'Hello ', startTime: 1.2, endTime: 2.5 },
      { text: 'world', startTime: 2.5, endTime: 4.1 },
    ],
  }]
  const [line] = normalizeLyricLines(input)
  assert.equal(line.translation, '译文')
  assert.equal(line.romanization, 'romaji')
  assert.equal(line.isChorus, true)
  assert.deepEqual(line.words.map((word) => [word.startTime, word.endTime]), [[1.2, 2.5], [2.5, 4.1]])
  // fullText missing: derived from words / text
  const [fromWords] = normalizeLyricLines([{ startTime: 0, endTime: 1, words: [{ text: 'ab' }, { text: 'cd' }] }])
  assert.equal(fromWords.fullText, 'abcd')
  const [fromText] = normalizeLyricLines([{ startTime: 0, endTime: 1, text: 'plain text' }])
  assert.equal(fromText.fullText, 'plain text')
  // missing word times are filled from the line window
  const [partial] = normalizeLyricLines([{ startTime: 2, endTime: 4, fullText: 'ab cd', words: [{ text: 'ab ' }, { text: 'cd' }] }])
  assert.equal(partial.words[0].startTime, 2)
  assert.equal(partial.words[partial.words.length - 1].endTime, 4)
  assert.ok(partial.words[1].startTime > 2 && partial.words[1].startTime < 4)
})

test('normalizeLyricLines clamps negative starts and handles non-array input', () => {
  const [line] = normalizeLyricLines([{ startTime: -3, endTime: 2, fullText: 'neg' }])
  assert.equal(line.startTime, 0)
  assert.equal(line.endTime, 2)
  assert.deepEqual(normalizeLyricLines(null), [])
  assert.deepEqual(normalizeLyricLines(undefined), [])
  assert.deepEqual(normalizeLyricLines({} as unknown as LyricLineInput[]), [])
})

test('findActiveLineIndex uses [startTime, endTime)', () => {
  const lines = normalizeLyricLines([{ startTime: 0, endTime: 2, fullText: 'a' }, { startTime: 2, endTime: 4, fullText: 'b' }])
  assert.equal(findActiveLineIndex(lines, -0.1), -1)
  assert.equal(findActiveLineIndex(lines, 0), 0)
  assert.equal(findActiveLineIndex(lines, 1.999), 0)
  assert.equal(findActiveLineIndex(lines, 2), 1)
  assert.equal(findActiveLineIndex(lines, 4), -1)
})

test('pickPreviewFrame deterministically selects a line and a timestamp inside it', () => {
  const lines = normalizeLyricLines(plainLines())
  assert.equal(lines.length, 2)
  assert.equal(pickPreviewFrame(lines, { random: () => 0 }).lineIndex, 0)
  assert.equal(pickPreviewFrame(lines, { random: () => 0.5 }).lineIndex, 1)
  assert.equal(pickPreviewFrame(lines, { random: () => 0.999999 }).lineIndex, 1)
  const pick = pickPreviewFrame(lines, { random: () => 0.2, fraction: 0.5 })
  assert.equal(pick.lineIndex, 0)
  assert.equal(pick.timeSec, 1)
  assert.equal(pick.fraction, 0.5)
  assert.ok(pick.timeSec >= pick.line.startTime && pick.timeSec < pick.line.endTime)
  const edge = pickPreviewFrame(lines, { random: () => 1, fraction: 99 })
  assert.equal(edge.lineIndex, lines.length - 1)
  assert.ok(edge.timeSec < edge.line.endTime && edge.fraction === 0.999)
  const early = pickPreviewFrame(lines, { random: () => 0, fraction: -5 })
  assert.equal(early.timeSec, early.line.startTime)
  assert.throws(() => pickPreviewFrame([]), (error: unknown) => error instanceof FoliaRenderError && error.code === 'no-lyrics')
  assert.throws(() => pickPreviewFrame([{ startTime: 1, endTime: 1, fullText: 'x' }]), /No timed lyric lines/)
  // pickPreviewFrame accepts raw caller lines and does not mutate them
  const raw: LyricLineInput[] = [{ startTime: 3, endTime: 6, fullText: 'raw line' }]
  const rawPick = pickPreviewFrame(raw, { random: () => 0, fraction: 0.25 })
  assert.equal(rawPick.timeSec, 3.75)
  assert.equal('words' in raw[0], false)
})

test('normalizeTheme fills defaults and supports dual light/dark themes', () => {
  assert.deepEqual(normalizeTheme(null), DEFAULT_FOLIA_THEME)
  assert.deepEqual(normalizeTheme(undefined), DEFAULT_FOLIA_THEME)
  const custom = normalizeTheme({
    name: 'Night', backgroundColor: '#000', primaryColor: '#fff', accentColor: '#f00', secondaryColor: '#888',
    fontStyle: 'serif', animationIntensity: 'chaotic', fontWeight: 1200, fontFamilyStack: ['Inter', 5],
    wordColors: [{ word: 'music', color: '#ff0' }, { word: 4, color: '#fff' }],
  })
  assert.equal(custom.name, 'Night')
  assert.equal(custom.fontStyle, 'serif')
  assert.equal(custom.animationIntensity, 'chaotic')
  assert.equal(custom.fontWeight, 900)
  assert.deepEqual(custom.fontFamilyStack, ['Inter'])
  assert.deepEqual(custom.wordColors, [{ word: 'music', color: '#ff0' }])
  const dual = normalizeTheme({ light: { name: 'L', primaryColor: '#111' }, dark: { name: 'D', primaryColor: '#eee', accentColor: '#abc' } })
  assert.equal(dual.name, 'D')
  assert.equal(dual.primaryColor, '#eee')
  assert.equal(dual.accentColor, '#abc')
  assert.equal(dual.backgroundColor, DEFAULT_FOLIA_THEME.backgroundColor)
  const invalid = normalizeTheme({ fontStyle: 'comic', animationIntensity: 'wild', primaryColor: '' })
  assert.equal(invalid.fontStyle, 'sans')
  assert.equal(invalid.animationIntensity, 'normal')
  assert.equal(invalid.primaryColor, DEFAULT_FOLIA_THEME.primaryColor)
})

test('normalizeExportConfig produces the vendored export page config shape', () => {
  const config = normalizeExportConfig({
    lines: plainLines(),
    visualizerMode: 'tilt',
    theme: { name: 'Smoke', accentColor: '#ff7a45' },
    songMeta: { title: ' Song ', artist: '', duration: '21' },
    startSec: -4,
    transparent: true,
    foliumParams: { 'visualizer:classic': { breath: 2 }, bad: 'nope' },
  }, { origin: 'http://127.0.0.1:4321' })
  assert.equal(config.visualizerMode, 'tilt')
  assert.equal(config.backgroundMode, 'none')
  assert.equal(config.transparent, true)
  assert.equal(config.startSec, 0)
  assert.equal(config.lyricData?.lines.length, 2)
  assert.equal(config.theme?.accentColor, '#ff7a45')
  assert.deepEqual(config.songMeta, { title: 'Song', artist: null, duration: 21 })
  assert.deepEqual(config.foliumParams, { 'visualizer:classic': { breath: 2 } })
  assert.deepEqual(config.modClients, [])
  const defaults = normalizeExportConfig({ lines: [{ startTime: 0, endTime: 1, fullText: 'x' }] }, { origin: 'http://o' })
  assert.equal(defaults.visualizerMode, 'classic')
  assert.equal(defaults.backgroundMode, 'theme')
  assert.equal(defaults.transparent, false)
  assert.equal(defaults.songMeta, null)
  const viaLyricData = normalizeExportConfig({ lyricData: { lines: [{ startTime: 0, endTime: 1, fullText: 'y' }] } }, { origin: 'http://o' })
  assert.equal(viaLyricData.lyricData?.lines[0].fullText, 'y')
  assert.equal(normalizeExportConfig({ lines: [], backgroundMode: 'theme', transparent: true }, { origin: 'http://o' }).backgroundMode, 'theme')
})

test('normalizeExportConfig forwards a stable optional song seed without letting blank or invalid values through', () => {
  const base = { lines: [{ startTime: 0, endTime: 1, fullText: 'x' }] }
  assert.equal(normalizeExportConfig({ ...base }, { origin: 'http://o' }).seed, null)
  assert.equal(normalizeExportConfig({ ...base, seed: '  netease:3462482013  ' }, { origin: 'http://o' }).seed, 'netease:3462482013')
  assert.equal(normalizeExportConfig({ ...base, seed: 42 }, { origin: 'http://o' }).seed, 42)
  assert.equal(normalizeExportConfig({ ...base, seed: '   ' }, { origin: 'http://o' }).seed, null)
  assert.equal(normalizeExportConfig({ ...base, seed: Number.NaN }, { origin: 'http://o' }).seed, null)
  assert.equal(songSeed({ source: 'netease', id: 3462482013, title: 'x' }, {}), 'netease:3462482013')
  assert.equal(songSeed({ source: 'local', id: 0 }, {}), 'local:0')
  assert.equal(songSeed({ title: 'Title', artists: [{ name: 'A' }, { name: 'B' }], durationMs: 123 }, {}), 'Title|A / B|123')
  assert.equal(songSeed({}, {}), 'folia-song')
})

test('normalizeExportConfig resolves mod client descriptors to localhost URLs', () => {
  const origin = 'http://127.0.0.1:9999'
  const config = normalizeExportConfig({
    lines: [{ startTime: 0, endTime: 1, fullText: 'x' }],
    visualizerMode: 'mod:letterpress:letterpress',
    modClients: [
      { id: 'letterpress', name: '活字印刷', client: 'client.mjs' },
      { id: 'legacy', clientUrl: 'folia-mod://legacy/dist/client.js?v=2' },
      { id: 'absolute', clientUrl: 'https://cdn.example/mod.js' },
      { id: 'relative', clientUrl: 'sub dir/entry.mjs' },
    ],
  }, {
    origin,
    modClients: [createModClientDescriptor({ id: 'preloaded', client: 'index.mjs' }, origin)],
  })
  const byId = new Map(config.modClients.map((client) => [client.id, client]))
  assert.equal(byId.get('letterpress')?.clientUrl, `${origin}/mods/letterpress/client.mjs`)
  assert.equal(byId.get('legacy')?.clientUrl, `${origin}/mods/legacy/dist/client.js`)
  assert.equal(byId.get('absolute')?.clientUrl, 'https://cdn.example/mod.js')
  assert.equal(byId.get('relative')?.clientUrl, `${origin}/mods/relative/sub%20dir/entry.mjs`)
  assert.equal(byId.get('preloaded')?.clientUrl, `${origin}/mods/preloaded/index.mjs`)
  assert.equal(byId.get('letterpress')?.status, 'loaded')
  assert.equal(byId.get('letterpress')?.name, '活字印刷')
  assert.deepEqual(byId.get('letterpress')?.permissions, [])
  // explicit request modClients override renderer-level descriptors with the same id
  const overridden = normalizeExportConfig({
    lines: [{ startTime: 0, endTime: 1, fullText: 'x' }],
    modClients: [{ id: 'preloaded', clientUrl: 'https://override.example/client.js' }],
  }, { origin, modClients: [createModClientDescriptor({ id: 'preloaded', client: 'index.mjs' }, origin)] })
  assert.equal(overridden.modClients.find((client) => client.id === 'preloaded')?.clientUrl, 'https://override.example/client.js')
  assert.throws(() => createModClientDescriptor({ id: '../evil' }, origin), /Invalid mod id/)
})

test('describeModDirectory reads mod.json and describeModDirectories skips broken mods', () => {
  const root = tmpDir('mods')
  const good = path.join(root, 'demo')
  fs.mkdirSync(good, { recursive: true })
  fs.writeFileSync(path.join(good, 'mod.json'), JSON.stringify({ id: 'demo', name: 'Demo Mod', version: '1.2.3', author: 'me', description: 'desc', client: 'client.mjs', folium: 1 }))
  fs.writeFileSync(path.join(good, 'client.mjs'), 'export default function activate() {}\n')
  const descriptor = describeModDirectory(good, 'http://127.0.0.1:5555')
  assert.equal(descriptor.id, 'demo')
  assert.equal(descriptor.name, 'Demo Mod')
  assert.equal(descriptor.version, '1.2.3')
  assert.equal(descriptor.clientUrl, 'http://127.0.0.1:5555/mods/demo/client.mjs')
  assert.equal(descriptor.status, 'loaded')
  const modern = path.join(root, 'prompt')
  fs.mkdirSync(modern, { recursive: true })
  fs.writeFileSync(path.join(modern, 'mod.json'), JSON.stringify({
    id: 'prompt', name: '提示词', version: '1.0.12', client: 'client.mjs', folium: 2, permissions: ['filesystem.data'],
    folia: '>=0.8.0', contexts: ['main', 'export'], repository: 'https://github.com/baixiao0919/folia-visualizer-mods',
  }))
  fs.writeFileSync(path.join(modern, 'client.mjs'), 'export default function activate() {}\n')
  const modernDescriptor = describeModDirectory(modern, 'http://127.0.0.1:5555')
  assert.equal(modernDescriptor.folium, 2, 'export-page modClients must retain folium:2 for current visualizer mods')
  assert.deepEqual(modernDescriptor.permissions, ['filesystem.data'])
  assert.equal(modernDescriptor.folia, '>=0.8.0')
  assert.deepEqual(modernDescriptor.contexts, ['main', 'export'])
  assert.equal(modernDescriptor.tier, 'user')
  const broken = path.join(root, 'broken')
  fs.mkdirSync(broken)
  fs.writeFileSync(path.join(broken, 'mod.json'), '{not json')
  assert.throws(() => describeModDirectory(broken, 'http://x'), (error: unknown) => error instanceof FoliaRenderError && error.code === 'mod-manifest-invalid')
  const empty = path.join(root, 'empty-mod')
  fs.mkdirSync(empty)
  fs.writeFileSync(path.join(empty, 'mod.json'), JSON.stringify({ id: 'empty-mod', client: 'missing.mjs' }))
  assert.throws(() => describeModDirectory(empty, 'http://x'), (error: unknown) => error instanceof FoliaRenderError && error.code === 'mod-entry-missing')
  const warnings: string[] = []
  const descriptors = describeModDirectories({ demo: good, broken, empty }, 'http://o', (message) => warnings.push(message))
  assert.deepEqual(descriptors.map((item) => item.id), ['demo'])
  assert.equal(warnings.length, 2)
  assert.equal(descriptors[0].clientUrl, 'http://o/mods/demo/client.mjs')
})

test('extractModZip strips the archive root folder and writes only safe entries', () => {
  const root = tmpDir('zip')
  const zipPath = path.join(root, 'demo-mod.zip')
  const encoder = new TextEncoder()
  fs.writeFileSync(zipPath, zipSync({
    'demo-mod/mod.json': encoder.encode(JSON.stringify({ id: 'demo-mod', name: 'Demo', client: 'client.mjs' })),
    'demo-mod/client.mjs': encoder.encode('export default function activate() {}\n'),
    'demo-mod/stage.mjs': encoder.encode('export const x = 1\n'),
    'demo-mod/preview.jpg': encoder.encode('jpeg-bytes'),
    '../escape.txt': encoder.encode('must not be written'),
    'demo-mod/../../escape2.txt': encoder.encode('must not be written'),
  }))
  const extracted = extractModZip(zipPath, path.join(root, 'mods'))
  assert.equal(extracted.id, 'demo-mod')
  assert.equal(extracted.client, 'client.mjs')
  assert.equal(extracted.dir, path.join(root, 'mods', 'demo-mod'))
  assert.equal(fs.readFileSync(path.join(extracted.dir, 'client.mjs'), 'utf8'), 'export default function activate() {}\n')
  assert.equal(fs.existsSync(path.join(root, 'mods', 'escape.txt')), false)
  assert.equal(fs.existsSync(path.join(root, 'escape.txt')), false)
  assert.equal(extracted.files, 4)
  // re-extracting replaces the previous directory cleanly
  fs.writeFileSync(path.join(extracted.dir, 'stale.txt'), 'old')
  const again = extractModZip(zipPath, path.join(root, 'mods'))
  assert.equal(fs.existsSync(path.join(again.dir, 'stale.txt')), false)
  // a zip without mod.json fails with a typed error
  const badZip = path.join(root, 'bad.zip')
  fs.writeFileSync(badZip, zipSync({ 'client.mjs': encoder.encode('x') }))
  assert.throws(() => extractModZip(badZip, path.join(root, 'mods')), (error: unknown) => error instanceof FoliaRenderError && error.code === 'mod-manifest-missing')
})

test('decodePngToRgba decodes the real Chromium transparent fixture and reports alpha', () => {
  const fixture = fs.readFileSync(path.join(FIXTURES, 'sample-transparent.png'))
  const dims = readPngDimensions(fixture)
  const decoded = decodePngToRgba(fixture)
  assert.equal(decoded.width, dims.width)
  assert.equal(decoded.height, dims.height)
  assert.ok(decoded.width > 100 && decoded.height > 100)
  assert.equal(decoded.data.length, decoded.width * decoded.height * 4)
  const alpha = analyzeRgbaAlpha(decoded.data)
  assert.equal(alpha.total, decoded.width * decoded.height)
  assert.ok(alpha.transparent > 0, 'the transparent classic capture must contain fully transparent pixels')
  assert.ok(alpha.opaque > 0, 'the lyrics must contain opaque pixels')
  assert.equal(alpha.minAlpha, 0)
  assert.ok(alpha.maxAlpha >= 200)
})

test('analyzeRgbaAlpha and PNG header validation', () => {
  const rgba = Buffer.from([255, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255, 128, 1, 2, 3, 255])
  const alpha = analyzeRgbaAlpha(rgba)
  assert.deepEqual(alpha, { transparent: 1, opaque: 2, total: 4, minAlpha: 0, maxAlpha: 255 })
  assert.throws(() => analyzeRgbaAlpha(Buffer.from([1, 2, 3])), /multiple of 4/)
  assert.throws(() => decodePngToRgba(Buffer.from('not a png')), (error: unknown) => error instanceof FoliaRenderError && error.code === 'invalid-png')
  assert.throws(() => readPngDimensions(Buffer.alloc(40)), /not a PNG/)
})

test('startFoliaStaticServer serves runtime assets, mod files and blocks traversal', async () => {
  const root = tmpDir('server')
  const runtime = path.join(root, 'runtime')
  const modDir = path.join(root, 'mod-a')
  fs.mkdirSync(path.join(runtime, 'assets'), { recursive: true })
  fs.mkdirSync(modDir, { recursive: true })
  fs.writeFileSync(path.join(runtime, 'mod-export.html'), '<html>runtime</html>')
  fs.writeFileSync(path.join(runtime, 'assets', 'app.js'), 'console.log(1)')
  fs.writeFileSync(path.join(modDir, 'client.mjs'), 'export default 1')
  fs.writeFileSync(path.join(root, 'secret.txt'), 'secret')
  const server = await startFoliaStaticServer({ runtimeDir: runtime, mods: { 'mod-a': modDir } })
  try {
    assert.match(server.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.equal(server.url('/mod-export.html'), `${server.origin}/mod-export.html`)
    const home = await fetch(server.url('/'))
    assert.equal(home.status, 200)
    assert.equal(await home.text(), '<html>runtime</html>')
    const asset = await fetch(server.url('/assets/app.js'))
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get('content-type') ?? '', /text\/javascript/)
    assert.equal(asset.headers.get('cache-control'), 'no-store')
    const mod = await fetch(server.url('/mods/mod-a/client.mjs'))
    assert.equal(mod.status, 200)
    assert.equal(await mod.text(), 'export default 1')
    assert.match(mod.headers.get('content-type') ?? '', /text\/javascript/)
    assert.equal((await fetch(server.url('/mods/unknown/client.mjs'))).status, 404)
    const traversal = await fetch(server.url('/mods/mod-a/..%2F..%2Fsecret.txt'))
    assert.ok([403, 404].includes(traversal.status))
    const runtimeTraversal = await fetch(server.url('/..%2Fsecret.txt'))
    assert.equal(runtimeTraversal.status, 403)
    assert.equal((await fetch(server.url('/favicon.ico'))).status, 204)
    const head = await fetch(server.url('/mod-export.html'), { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal((await fetch(server.url('/mod-export.html'), { method: 'POST' })).status, 405)
    assert.equal((await fetch(server.url('/missing.js'))).status, 404)
  } finally {
    await server.close()
  }
  await assert.rejects(startFoliaStaticServer({ runtimeDir: path.join(root, 'missing') }), (error: unknown) => error instanceof FoliaRenderError && error.code === 'runtime-missing')
})

test('resolveBrowserExecutable accepts an explicit existing binary and rejects a missing one', () => {
  assert.equal(resolveBrowserExecutable(process.execPath), process.execPath)
  assert.throws(() => resolveBrowserExecutable(path.join(os.tmpdir(), 'definitely-missing-browser.exe')), (error: unknown) => error instanceof FoliaRenderError && error.code === 'browser-not-found')
})

test('createFoliaBrowserRenderer validates time and open state through the lightweight public surface', async () => {
  const renderer = createFoliaBrowserRenderer({ width: 640, height: 360, runtimeDir: path.join(os.tmpdir(), 'no-runtime-here') })
  assert.equal(renderer.width, 640)
  assert.equal(renderer.height, 360)
  assert.equal(renderer.origin, null)
  assert.equal(renderer.pageUrl, null)
  assert.equal(renderer.lastExportConfig, null)
  await assert.rejects(renderer.renderFrame(1), (error: unknown) => error instanceof FoliaRenderError && error.code === 'not-ready')
  await assert.rejects(renderer.capturePreview(), (error: unknown) => error instanceof FoliaRenderError && error.code === 'not-configured')
  await assert.rejects(renderer.captureFrame(1, { format: 'raw' }), (error: unknown) => error instanceof FoliaRenderError && error.code === 'not-configured')
  await assert.rejects(renderer.start(), (error: unknown) => error instanceof FoliaRenderError && error.code === 'runtime-missing')
  await renderer.close()
  await renderer.close()
  await assert.rejects(renderer.start(), (error: unknown) => error instanceof FoliaRenderError && error.code === 'closed')
})

test('optional live browser smoke (set FOLIA_BROWSER_SMOKE=1) renders real tilt PNG', { skip: process.env.FOLIA_BROWSER_SMOKE !== '1' }, async () => {
  const renderer = createFoliaBrowserRenderer({ width: 640, height: 360 })
  try {
    const config = await renderer.configure({
      lines: [{ startTime: 0, endTime: 3, fullText: '真实渲染 test', translation: '实时测试' }, { startTime: 3, endTime: 6, fullText: 'Second line' }],
      theme: { name: 'Live', backgroundColor: '#10121a', accentColor: '#ff7a45' },
      visualizerMode: 'tilt',
      startSec: 0.5,
      backgroundMode: 'theme',
      songMeta: { title: 'Live Smoke', artist: 'Folia', duration: 6 },
    })
    assert.equal(config.visualizerMode, 'tilt')
    assert.equal(renderer.diagnostics.mounted, true)
    const frame = await renderer.captureFrame(1.5, { format: 'png' })
    assert.equal(frame.format, 'png')
    if (frame.format === 'png') {
      assert.equal(frame.width, 640)
      assert.equal(frame.height, 360)
      assert.ok(frame.data.length > 10_000)
      assert.equal(readPngDimensions(frame.data).width, 640)
    }
    const preview = await renderer.capturePreview({ random: () => 0.9, warmupMs: 200, format: 'raw' })
    assert.equal(preview.format, 'raw')
    if (preview.format === 'raw') {
      assert.equal(preview.data.length, 640 * 360 * 4)
      assert.equal(preview.lineIndex, 1)
      assert.ok(preview.timeSec >= 3 && preview.timeSec < 6)
    }
  } finally {
    await renderer.close()
  }
})
