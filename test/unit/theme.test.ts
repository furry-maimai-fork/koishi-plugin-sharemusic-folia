import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  DAYLIGHT_THEME,
  DEFAULT_DUAL_THEME,
  DEFAULT_THEME,
  artistKeyOf,
  buildWordColorRanges,
  buildWordColorRangesFromMatchers,
  createDefaultThemeSnapshot,
  createThemeLookup,
  extractHighlightWords,
  extractWordColors,
  flatten,
  getThemeForMode,
  hasWordColors,
  lookupCloudTheme,
  matchesLyric,
  md5,
  prepareWordColorMatchers,
  resolveTokenColorMap,
  resolveWordColor,
  themeFromPayload,
  themeKey,
  validateDualTheme,
  type DualTheme,
  type Theme,
  type WordColorToken,
} from '../../src/theme'

const BASE = 'https://example.test'

const makeDual = (): DualTheme => ({
  light: {
    name: '晴忆午后',
    backgroundColor: '#f3e7d0',
    primaryColor: '#25354a',
    accentColor: '#b95f42',
    secondaryColor: '#4a5566',
    fontStyle: 'sans',
    animationIntensity: 'normal',
    wordColors: [
      { word: '晴天', color: '#d9a441' },
      { word: '小黄花', color: '#e1b33e' },
    ],
    lyricsIcons: ['Sun', 'CloudRain'],
    provider: 'foliawork',
    description: 'light branch',
  },
  dark: {
    name: '晴忆夜雨',
    backgroundColor: '#111e33',
    primaryColor: '#eadfc9',
    accentColor: '#f2b56b',
    secondaryColor: '#b8c8d8',
    fontStyle: 'sans',
    animationIntensity: 'normal',
    wordColors: [
      { word: '晴天', color: '#d9a441' },
      { word: '下雨天', color: '#6f8fae' },
    ],
    lyricsIcons: ['Flower2', 'CloudRain'],
    provider: 'foliawork',
    description: 'dark branch',
  },
})

const makeThemeWithoutWords = (overrides: Partial<Theme> = {}): Theme => ({
  name: 'Host Dark',
  backgroundColor: '#081020',
  primaryColor: '#eeeeee',
  accentColor: '#4488ff',
  secondaryColor: '#556677',
  fontStyle: 'sans',
  animationIntensity: 'normal',
  ...overrides,
})

interface RecordedCall {
  url: string
  method: string
  body: unknown
}

type MockHandler = (call: RecordedCall) => Response | Promise<Response> | undefined

function createMockFetch(handler: MockHandler) {
  const calls: RecordedCall[] = []
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const method = (init?.method ?? 'GET').toUpperCase()
    let body: unknown
    if (typeof init?.body === 'string') body = JSON.parse(init.body)
    const call: RecordedCall = { url, method, body }
    calls.push(call)
    const response = await handler(call)
    if (response) return response
    return new Response(JSON.stringify({ ok: false, error: 'not-found' }), { status: 404 })
  }
  return { fetchImpl: fetchImpl as typeof fetch, calls }
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
}

const hitEntry = (payload: unknown) => jsonResponse({ ok: true, hit: true, entry: { payload } })

test('默认主题是完整 Folia Theme 形状，默认快照深冻结且显式回退', () => {
  assert.equal(DEFAULT_THEME.name, 'Midnight Default')
  assert.equal(DEFAULT_THEME.backgroundColor, '#09090b')
  assert.equal(DEFAULT_THEME.primaryColor, '#f4f4f5')
  assert.equal(DEFAULT_THEME.accentColor, '#f4f4f5')
  assert.equal(DEFAULT_THEME.secondaryColor, '#71717a')
  assert.equal(DEFAULT_THEME.fontStyle, 'sans')
  assert.equal(DEFAULT_THEME.animationIntensity, 'normal')
  assert.equal(DAYLIGHT_THEME.name, 'Daylight Default')
  assert.equal(DEFAULT_DUAL_THEME.dark, DEFAULT_THEME)
  assert.equal(DEFAULT_DUAL_THEME.light, DAYLIGHT_THEME)
  assert.ok(Object.isFrozen(DEFAULT_THEME))

  const snapshot = createDefaultThemeSnapshot({ songTitle: ' 晴天 ', songArtist: '周杰伦', reason: 'miss' })
  assert.equal(snapshot.version, 1)
  assert.equal(snapshot.source, 'default')
  assert.equal(snapshot.via, 'default')
  assert.equal(snapshot.matched, 'default')
  assert.equal(snapshot.key, null)
  assert.equal(snapshot.songTitle, '晴天')
  assert.equal(snapshot.songArtist, '周杰伦')
  assert.equal(snapshot.reason, 'miss')
  assert.deepEqual(snapshot.wordColors, [])
  assert.deepEqual(snapshot.theme.dark, DEFAULT_THEME)
  assert.deepEqual(snapshot.theme.light, DAYLIGHT_THEME)

  for (const branch of [snapshot.theme.light, snapshot.theme.dark]) {
    for (const key of ['name', 'backgroundColor', 'primaryColor', 'accentColor', 'secondaryColor'] as const) {
      assert.equal(typeof branch[key], 'string')
      assert.ok(branch[key].length > 0)
    }
    assert.ok(['sans', 'serif', 'mono'].includes(branch.fontStyle))
    assert.ok(['calm', 'normal', 'chaotic'].includes(branch.animationIntensity))
  }
  assert.ok(Object.isFrozen(snapshot))
  assert.ok(Object.isFrozen(snapshot.theme))
  assert.ok(Object.isFrozen(snapshot.theme.dark))
  assert.ok(Object.isFrozen(snapshot.wordColors))
  assert.equal(getThemeForMode(snapshot, 'dark'), snapshot.theme.dark)
  assert.equal(getThemeForMode(snapshot, 'light'), snapshot.theme.light)
  assert.equal(snapshot.theme, snapshot.theme, 'same frozen snapshot stays referentially stable')
})

test('themeKey 是精确的 md5("v1\\ntheme\\n\\n"+title+"\\n"+artist)，歌手以 、 连接', () => {
  const expected = createHash('md5').update('v1\ntheme\n\n晴天\n周杰伦', 'utf8').digest('hex')
  assert.equal(expected, 'cd1a2761bda71c7587cbf6e436c28304')
  assert.equal(themeKey('晴天', '周杰伦'), expected)
  assert.equal(themeKey('  晴天  ', '  周杰伦  '), expected)
  assert.equal(md5('v1\ntheme\n\n晴天\n周杰伦'), expected)

  assert.equal(themeKey('晴天', '周杰伦 / 费玉清'), themeKey('晴天', '周杰伦、费玉清'))
  assert.equal(
    themeKey('晴天', '周杰伦 / 费玉清'),
    createHash('md5').update('v1\ntheme\n\n晴天\n周杰伦、费玉清', 'utf8').digest('hex'),
  )
  assert.equal(artistKeyOf('周杰伦 / 费玉清'), '周杰伦、费玉清')
  assert.equal(artistKeyOf('  A /  B  '), 'A、B')
  assert.equal(artistKeyOf(null), '')
  assert.equal(themeKey('', '周杰伦'), '')
  assert.equal(themeKey('   ', '周杰伦'), '')
  assert.equal(themeKey(null, null), '')
  assert.equal(flatten(' A b\tC\n'), 'abc')
})

test('matchesLyric 采用 Folia-Lite 证据规则：全部高亮词出现、单字和虚词不算证据', () => {
  const lyric = '故事的小黄花 从出生那年就飘着\n童年的荡秋千 随记忆一直晃到现在\nHello 晴天'
  assert.equal(matchesLyric(['小黄花', '童年', '荡秋千'], lyric), true)
  assert.equal(matchesLyric(['小黄花', '童年', '不存在'], lyric), false)
  assert.equal(matchesLyric(['小 黄 花'], lyric), true, '空白被压平')
  assert.equal(matchesLyric(['HELLO'], lyric), true, '大小写无关')
  assert.equal(matchesLyric(['晴'], lyric), false, '单字不算证据')
  assert.equal(matchesLyric(['我们', '自己', 'the', 'and'], lyric), false, '全是虚词不算匹配')
  assert.equal(matchesLyric(['我们', '小黄花'], lyric), true, '虚词被剔除，其余仍作证据')
  assert.equal(matchesLyric(['小黄花', '小黄花'], lyric), true, '重复词去重')
  assert.equal(matchesLyric([], lyric), false)
  assert.equal(matchesLyric(['小黄花'], ''), false)
  assert.equal(matchesLyric(['小黄花'], '   '), false)
  assert.equal(matchesLyric([123, null, undefined, '小黄花'] as unknown[], lyric), true)
  assert.equal(matchesLyric(null, lyric), false)
})

test('payload 解析：严格 DualTheme 形状，保留 wordColors，两种包装都接受', () => {
  const dual = makeDual()
  assert.equal(validateDualTheme(dual), true)
  assert.equal(validateDualTheme({ light: dual.light }), false)
  assert.equal(validateDualTheme(null), false)

  const fromTheme = themeFromPayload(dual, 'theme')
  assert.deepEqual(fromTheme?.dark.wordColors, dual.dark.wordColors)
  assert.equal(hasWordColors(fromTheme), true)

  const wrappedTheme = themeFromPayload({ theme: dual }, 'theme')
  assert.deepEqual(wrappedTheme?.light.wordColors, dual.light.wordColors)

  const wrappedStage = themeFromPayload({ theme: dual, decision: { note: 'x' } }, 'stage')
  assert.deepEqual(wrappedStage?.dark.wordColors, dual.dark.wordColors)

  const stringPayload = themeFromPayload(JSON.stringify(dual), 'theme')
  assert.equal(stringPayload?.light.name, '晴忆午后')

  const invalid = themeFromPayload({ light: { ...dual.light, primaryColor: '' }, dark: dual.dark }, 'theme')
  assert.equal(invalid, null)
  assert.equal(themeFromPayload('not json', 'theme'), null)
  assert.equal(themeFromPayload({ decision: {} }, 'stage'), null)

  const noWords = themeFromPayload({ light: makeThemeWithoutWords(), dark: makeThemeWithoutWords() }, 'theme')
  assert.ok(noWords)
  assert.equal(hasWordColors(noWords), false)

  assert.deepEqual(
    extractHighlightWords({ theme: dual }).sort(),
    ['下雨天', '小黄花', '晴天'].sort(),
  )
  const pairs = extractWordColors(dual)
  assert.equal(pairs.length, 3, '相同 word+color 在两个分支重复时只保留一次')
  assert.deepEqual(pairs.map((entry) => entry.word), ['晴天', '小黄花', '下雨天'])
  assert.deepEqual(pairs[0], { word: '晴天', color: '#d9a441' })
})

test('精确主题命中：GET theme/<key>，返回冻结的云 ThemeSnapshot 与并集 wordColors', async () => {
  const dual = makeDual()
  const key = themeKey('晴天', '周杰伦')
  const mock = createMockFetch(({ url, method }) => {
    if (method === 'GET' && url === `${BASE}/api/ai-cache/theme/${key}`) {
      return hitEntry({ theme: dual })
    }
    return undefined
  })
  const lyric = '小黄花 童年的荡秋千 下雨天 晴天'
  const result = await lookupCloudTheme({ title: '晴天', artist: '周杰伦', lyricText: lyric }, {
    baseUrl: `${BASE}/`,
    fetch: mock.fetchImpl,
  })
  assert.equal(result.status, 'hit')
  assert.equal(result.via, 'exact')
  assert.equal(result.key, key)
  assert.equal(result.candidates, 1)
  assert.equal(result.reason, null)
  assert.equal(result.snapshot.source, 'cloud')
  assert.equal(result.snapshot.via, 'exact')
  assert.equal(result.snapshot.matched, 'exact')
  assert.equal(result.snapshot.key, key)
  assert.equal(result.snapshot.theme.dark.name, '晴忆夜雨')
  assert.equal(result.snapshot.theme.light.name, '晴忆午后')
  assert.deepEqual([...result.snapshot.wordColors].map((entry) => entry.word), ['晴天', '小黄花', '下雨天'])
  assert.equal(mock.calls.length, 1)
  assert.equal(mock.calls[0].url, `${BASE}/api/ai-cache/theme/${key}`)
  assert.equal(mock.calls[0].method, 'GET')
  assert.ok(Object.isFrozen(result.snapshot))
  assert.ok(Object.isFrozen(result.snapshot.theme.light.wordColors))
  assert.ok(Object.isFrozen(result.snapshot.theme.light.wordColors![0]))

  // The snapshot is a clone: mutating the source payload cannot change it.
  dual.light.wordColors![0].color = '#000000'
  assert.equal(result.snapshot.theme.light.wordColors![0].color, '#d9a441')
})

test('精确命中缺少 wordColors 不是有效命中：继续 resolve 两种 kind，最终显式回退 default', async () => {
  const key = themeKey('晴天', '周杰伦')
  const plain = { light: makeThemeWithoutWords({ name: 'No Words L' }), dark: makeThemeWithoutWords() }
  const mock = createMockFetch(({ url, method }) => {
    if (method === 'GET' && url === `${BASE}/api/ai-cache/theme/${key}`) {
      return jsonResponse({ ok: true, hit: true, entry: { payload: { theme: plain } } })
    }
    if (method === 'POST' && url === `${BASE}/api/ai-cache/resolve`) return jsonResponse({ ok: true, candidates: [] })
    return undefined
  })
  const result = await lookupCloudTheme({ title: '晴天', artist: '周杰伦', lyricText: '小黄花' }, {
    baseUrl: BASE, fetch: mock.fetchImpl,
  })
  assert.equal(result.status, 'miss')
  assert.equal(result.via, 'default')
  assert.equal(result.key, null)
  assert.equal(result.reason, 'no-word-colors')
  assert.equal(result.snapshot.source, 'default')
  assert.deepEqual(result.snapshot.theme.dark, DEFAULT_THEME)
  assert.equal(result.snapshot.reason, 'no-word-colors')
  assert.deepEqual(mock.calls.map((call) => `${call.method} ${call.url.replace(BASE, '')}`), [
    `GET /api/ai-cache/theme/${key}`,
    'POST /api/ai-cache/resolve',
    'POST /api/ai-cache/resolve',
  ])
  assert.deepEqual(mock.calls[1].body, { kind: 'stage', songTitle: '晴天' })
  assert.deepEqual(mock.calls[2].body, { kind: 'theme', songTitle: '晴天' })
})

test('精确命中形状非法时回退；resolve 按 stage→theme、歌词证据通过才取 theme', async () => {
  const dual = makeDual()
  const wrongKey = 'a'.repeat(32)
  const rightKey = 'b'.repeat(32)
  const exactKey = themeKey('晴天', '周杰伦')
  const mock = createMockFetch(({ url, method, body }) => {
    if (method === 'GET' && url === `${BASE}/api/ai-cache/theme/${exactKey}`) {
      return jsonResponse({ ok: true, hit: true, entry: { payload: { theme: { light: {}, dark: {} } } } })
    }
    if (method === 'POST' && url === `${BASE}/api/ai-cache/resolve`) {
      const kind = (body as { kind: string }).kind
      if (kind === 'stage') {
        return jsonResponse({
          ok: true,
          candidates: [
            { key: wrongKey, words: ['完全不存在'] },
            { key: rightKey, words: ['小黄花', '下雨天'] },
          ],
        })
      }
      return jsonResponse({ ok: true, candidates: [] })
    }
    if (method === 'GET' && url === `${BASE}/api/ai-cache/stage/${rightKey}`) {
      return hitEntry({ theme: dual, decision: { extra: true } })
    }
    return undefined
  })
  const lyric = '故事的小黄花 下雨天 晴天'
  const result = await lookupCloudTheme({ title: '晴天', artist: '周杰伦', lyricText: lyric }, {
    baseUrl: BASE, fetch: mock.fetchImpl,
  })
  assert.equal(result.status, 'hit')
  assert.equal(result.via, 'stage')
  assert.equal(result.key, rightKey)
  assert.equal(result.candidates, 1)
  assert.equal(result.snapshot.matched, 'words')
  assert.equal(result.snapshot.via, 'stage')
  assert.equal(result.snapshot.theme.dark.name, '晴忆夜雨')
  assert.ok(!mock.calls.some((call) => call.url.includes(wrongKey)), '证据不通过的候选不取主题')
  assert.ok(mock.calls.some((call) => call.method === 'GET' && call.url === `${BASE}/api/ai-cache/stage/${rightKey}`))
  const kinds = mock.calls.filter((call) => call.method === 'POST').map((call) => (call.body as { kind: string }).kind)
  assert.deepEqual(kinds, ['stage'], 'first valid stage hit returns at once; theme kind is only consulted on a stage miss')
})

test('stage 无候选时回退查询 theme kind 候选并命中', async () => {
  const dual = makeDual()
  const themeCandidate = 'c'.repeat(32)
  const mock = createMockFetch(({ url, method, body }) => {
    if (method === 'POST' && url === `${BASE}/api/ai-cache/resolve`) {
      if ((body as { kind: string }).kind === 'stage') return jsonResponse({ ok: true, candidates: [] })
      return jsonResponse({ ok: true, candidates: [{ key: themeCandidate, words: ['小黄花'] }] })
    }
    if (method === 'GET' && url === `${BASE}/api/ai-cache/theme/${themeCandidate}`) {
      return hitEntry({ theme: dual })
    }
    return undefined
  })
  const result = await lookupCloudTheme({ title: '晴天', artist: '周杰伦', lyricText: '小黄花' }, {
    baseUrl: BASE, fetch: mock.fetchImpl,
  })
  assert.equal(result.status, 'hit')
  assert.equal(result.via, 'theme')
  assert.equal(result.key, themeCandidate)
  assert.equal(result.snapshot.via, 'theme')
  assert.equal(result.snapshot.matched, 'words')
})

test('候选高亮词证据不匹配 / 空歌词时不命中，返回 default 快照', async () => {
  const candidate = 'd'.repeat(32)
  const dual = makeDual()
  const createMock = () => createMockFetch(({ url, method }) => {
    if (method === 'POST' && url === `${BASE}/api/ai-cache/resolve`) {
      return jsonResponse({ ok: true, candidates: [{ key: candidate, words: ['小黄花', '下雨天'] }] })
    }
    if (method === 'GET' && url.includes(candidate)) return hitEntry({ theme: dual })
    return undefined
  })

  const mismatch = createMock()
  const result = await lookupCloudTheme({ title: '晴天', artist: '周杰伦', lyricText: '只写了晴天' }, {
    baseUrl: BASE, fetch: mismatch.fetchImpl,
  })
  assert.equal(result.status, 'miss')
  assert.equal(result.reason, 'evidence-mismatch')
  assert.equal(result.snapshot.source, 'default')
  assert.ok(!mismatch.calls.some((call) => call.url.includes(candidate)), '证据不足不请求候选主题')

  const emptyLyricMock = createMock()
  const noLyric = await lookupCloudTheme({ title: '晴天', artist: '周杰伦', lyricText: '' }, {
    baseUrl: BASE, fetch: emptyLyricMock.fetchImpl,
  })
  assert.equal(noLyric.status, 'miss')
  assert.equal(noLyric.snapshot.source, 'default')
  assert.equal(noLyric.snapshot.via, 'default')
  assert.ok(!emptyLyricMock.calls.some((call) => call.url.includes(candidate)))
})

test('网络失败 / HTTP 5xx / 禁用 / 无标题都不抛异常并返回 default', async () => {
  const offline = createMockFetch(() => { throw new Error('offline') })
  const offlineResult = await lookupCloudTheme({ title: '晴天', artist: '周杰伦', lyricText: '' }, {
    baseUrl: BASE, fetch: offline.fetchImpl,
  })
  assert.equal(offlineResult.status, 'unavailable')
  assert.equal(offlineResult.reason, 'network')
  assert.equal(offlineResult.error, 'offline')
  assert.equal(offlineResult.snapshot.source, 'default')
  assert.deepEqual(offlineResult.snapshot.theme.dark, DEFAULT_THEME)
  assert.equal(offlineResult.candidates, 0)

  const failing = createMockFetch(() => new Response('{}', { status: 500 }))
  const httpResult = await lookupCloudTheme({ title: '晴天', artist: '周杰伦' }, {
    baseUrl: BASE, fetch: failing.fetchImpl,
  })
  assert.equal(httpResult.status, 'unavailable')
  assert.equal(httpResult.reason, 'http-error')
  assert.equal(httpResult.snapshot.source, 'default')

  const never = createMockFetch(() => { throw new Error('must not be called') })
  const disabled = await lookupCloudTheme({ title: '晴天' }, { enabled: false, fetch: never.fetchImpl })
  assert.equal(disabled.status, 'disabled')
  assert.equal(disabled.reason, 'disabled')
  assert.equal(disabled.snapshot.source, 'default')
  assert.equal(never.calls.length, 0)

  const noTitle = await lookupCloudTheme({ title: '   ', artist: '周杰伦' }, { fetch: never.fetchImpl })
  assert.equal(noTitle.status, 'miss')
  assert.equal(noTitle.reason, 'no-title')
  assert.equal(noTitle.snapshot.source, 'default')
  assert.equal(never.calls.length, 0)

  const aborted = createMockFetch(() => undefined)
  const abortedResult = await lookupCloudTheme({ title: '晴天' }, {
    baseUrl: BASE,
    fetch: ((_input: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      void aborted
    })) as typeof fetch,
    timeoutMs: 15,
  })
  assert.equal(abortedResult.status, 'unavailable')
  assert.equal(abortedResult.snapshot.source, 'default')
})

test('createThemeLookup 缓存命中、TTL 过期、clearCache；unavailable 不缓存', async () => {
  let now = 1000
  const dual = makeDual()
  const key = themeKey('晴天', '周杰伦')
  const mock = createMockFetch(({ url, method }) => {
    if (method === 'GET' && url === `${BASE}/api/ai-cache/theme/${key}`) return hitEntry(dual)
    return undefined
  })
  const lookup = createThemeLookup({ baseUrl: BASE, fetch: mock.fetchImpl, now: () => now, cacheTtlMs: 100 })
  const song = { title: '晴天', artist: '周杰伦', lyricText: '晴天 小黄花 下雨天' }
  const first = await lookup.lookup(song)
  assert.equal(first.status, 'hit')
  assert.equal(mock.calls.length, 1)
  now = 1050
  const second = await lookup.lookup(song)
  assert.equal(second.status, 'hit')
  assert.equal(second.snapshot, first.snapshot)
  assert.equal(mock.calls.length, 1)
  now = 1200
  await lookup.lookup(song)
  assert.equal(mock.calls.length, 2)
  lookup.clearCache()
  await lookup.lookup(song)
  assert.equal(mock.calls.length, 3)

  const offline = createMockFetch(() => { throw new Error('offline') })
  const offlineLookup = createThemeLookup({ baseUrl: BASE, fetch: offline.fetchImpl, now: () => now })
  const a = await offlineLookup.lookup(song)
  const b = await offlineLookup.lookup(song)
  assert.equal(a.status, 'unavailable')
  assert.equal(b.status, 'unavailable')
  assert.equal(offline.calls.length, 6, 'unavailable 每次重试（exact + 两次 resolve）')
})

test('wordColoring: prepareWordColorMatchers 过滤无效 entry 并计算 priority', () => {
  const matchers = prepareWordColorMatchers([
    { word: '晴天', color: '#f00' },
    { word: '晴天娃娃', color: '#0f0' },
    { word: 'Hello World', color: '#00f' },
    { word: 'hello', color: '#123456' },
    { word: '', color: '#fff' },
    { word: 'x', color: '' },
  ])
  assert.equal(matchers.length, 4)
  assert.deepEqual(matchers[0], { color: '#f00', cjkPhrases: ['晴天'], englishWords: [], priority: 2 })
  assert.deepEqual(matchers[1], { color: '#0f0', cjkPhrases: ['晴天娃娃'], englishWords: [], priority: 4 })
  assert.deepEqual(matchers[2], { color: '#00f', cjkPhrases: [], englishWords: ['hello', 'world'], priority: 5 })
  assert.equal(prepareWordColorMatchers(undefined).length, 0)
  assert.equal(prepareWordColorMatchers([], true).length, 0)
  assert.equal(prepareWordColorMatchers([{ word: '晴天', color: '#f00' }], false).length, 0)
})

test('wordColoring: buildWordColorRanges 长词优先、不重叠、英文按 \\w+ 匹配', () => {
  const cjkLine = '今天晴天娃娃唱着晴天'
  const ranges = buildWordColorRanges(cjkLine, [
    { word: '晴天', color: '#f00' },
    { word: '晴天娃娃', color: '#0f0' },
  ])
  assert.deepEqual(ranges, [
    { startOffset: cjkLine.indexOf('晴天娃娃'), endOffset: cjkLine.indexOf('晴天娃娃') + 4, color: '#0f0', priority: 4 },
    { startOffset: cjkLine.lastIndexOf('晴天'), endOffset: cjkLine.lastIndexOf('晴天') + 2, color: '#f00', priority: 2 },
  ])
  assert.deepEqual(buildWordColorRanges('', [{ word: '晴天', color: '#f00' }]), [])
  assert.deepEqual(buildWordColorRanges(cjkLine, undefined), [])
  assert.deepEqual(buildWordColorRanges(cjkLine, [{ word: '晴天', color: '#f00' }], false), [])
  assert.deepEqual(buildWordColorRangesFromMatchers(cjkLine, []), [])

  const englishLine = 'Say Hello to WORLD and hello!'
  const englishRanges = buildWordColorRanges(englishLine, [
    { word: 'Hello World', color: '#00f' },
    { word: 'hello', color: '#123456' },
  ])
  assert.equal(englishRanges.length, 3)
  assert.ok(englishRanges.every((range) => range.color === '#00f'))
  assert.deepEqual(englishRanges.map((range) => englishLine.slice(range.startOffset, range.endOffset)), ['Hello', 'WORLD', 'hello'])

  const overlapRanges = buildWordColorRanges('晴天娃娃', [
    { word: '晴天', color: '#f00' },
    { word: '晴天娃娃', color: '#0f0' },
  ])
  assert.equal(overlapRanges.length, 1)
  assert.equal(overlapRanges[0].color, '#0f0')
})

test('wordColoring: resolveWordColor 三种 CJK 模式与英文词', () => {
  const colors = [{ word: '晴天娃娃', color: '#0f0' }, { word: 'Hello World', color: '#00f' }]
  assert.equal(resolveWordColor('晴天', colors, '#fff'), '#0f0')
  assert.equal(resolveWordColor('娃娃', colors, '#fff'), '#0f0', '默认 target-contains-token')
  assert.equal(resolveWordColor('阴天', colors, '#fff'), '#fff')
  assert.equal(resolveWordColor('晴天', colors, '#fff', { cjkMatchMode: 'exact' }), '#fff')
  assert.equal(resolveWordColor('娃娃', colors, '#fff', { cjkMatchMode: 'exact' }), '#fff')
  assert.equal(resolveWordColor('晴天娃娃', colors, '#fff', { cjkMatchMode: 'exact' }), '#0f0')
  assert.equal(resolveWordColor('娃娃', colors, '#fff', { cjkMatchMode: 'bidirectional-contains' }), '#0f0')
  assert.equal(resolveWordColor('hello', colors, '#fff'), '#00f')
  assert.equal(resolveWordColor('Hello!', colors, '#fff'), '#00f')
  assert.equal(resolveWordColor('worlds', colors, '#fff'), '#fff')
  assert.equal(resolveWordColor('晴天', colors, '#fff', { keywordColoringEnabled: false }), '#fff')
  assert.equal(resolveWordColor('晴天', undefined, '#fff'), '#fff')
  assert.equal(resolveWordColor('   ', colors, '#fff'), '#fff')
  assert.equal(resolveWordColor('晴天', colors, '#abc'), '#0f0')
})

test('wordColoring: resolveTokenColorMap 只给 timed token 着色并保持单次有序扫描', () => {
  const line = '今天晴天娃娃唱着晴天'
  const ranges = buildWordColorRanges(line, [
    { word: '晴天', color: '#f00' },
    { word: '晴天娃娃', color: '#0f0' },
  ])
  const start = line.indexOf('晴天娃娃')
  const tokens: WordColorToken[] = [
    { key: 'before', timed: true, startOffset: 0, endOffset: 2 },
    { key: 'first', timed: true, startOffset: start, endOffset: start + 2 },
    { key: 'second', timed: true, startOffset: start + 2, endOffset: start + 4 },
    { key: 'untimed', timed: false, startOffset: start, endOffset: start + 4 },
    { key: 'second-phrase', timed: true, startOffset: line.lastIndexOf('晴天'), endOffset: line.lastIndexOf('晴天') + 2 },
    { key: 'past', timed: true, startOffset: line.length + 5, endOffset: line.length + 7 },
  ]
  const map = resolveTokenColorMap(tokens, ranges)
  assert.equal(map.get('first'), '#0f0')
  assert.equal(map.get('second'), '#0f0')
  assert.equal(map.get('second-phrase'), '#f00')
  assert.equal(map.has('untimed'), false)
  assert.equal(map.has('before'), false)
  assert.equal(map.has('past'), false)
  assert.equal(map.size, 3)
})
