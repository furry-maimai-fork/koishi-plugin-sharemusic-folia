import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { h } from 'koishi'
import { createDefaultThemeSnapshot } from '../../src/theme'
import { InstrumentalError, type LyricDocument, type MusicClient, type Song } from '../../src/music'
import { StateStore } from '../../src/core/store'
import { BUILTIN_STYLES, QQ_VOICE_MAX_DURATION_MS, ShareMusicBotService, TRIAL_RENDER_SECONDS, shouldSplitDirectAudio, styleButtonLabel, type BotSessionLike } from '../../src/service'
import { resolveRuntimePaths, type Config } from '../../src/config'
import type { SelfRenderShareInput } from '../../src/self-render/share'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const NOW = Date.UTC(2026, 11, 22, 16, 30)

const config: Config = {
  dataDir: '', music: { embedded: true, backendPort: 0, ncmBaseUrl: 'http://localhost:3000', timeoutMs: 1000, maxResults: 5, maxRetries: 2, retryDelayMs: 600 },
  theme: { enabled: true, cloudBaseUrl: 'https://api.folia-ce.cn', preferMode: 'dark', keywordColoring: true, timeoutMs: 1000 },
  mods: { directory: '', autoWatch: false },
  render: { runtimeDir: '', browserPath: '', ffmpegPath: 'ffmpeg', style: 'tilt', width: 1280, height: 720, fps: 30, maxConcurrent: 1, backend: 'webgpu', background: 'theme', preset: 'veryfast', crf: 24, audioBitrateKbps: 128, timeoutMs: 600000 },
  queue: { capacity: 20, perUserPending: 2, maxAttempts: 2, leaseMs: 30000, pollMs: 400 },
  limits: { dailyPerUser: 3, timezone: 'Asia/Shanghai', ownerBypass: false, adminAuthority: 5 },
  qq: { recallPrevious: true, cardTtlMs: 600000 },
  selfRender: { enabled: false, publicUrl: '', port: 3210, host: '0.0.0.0', linkTtlMs: 86400000 },
}

const songA: Song = { source: 'netease', id: '100', title: '晚风与潮汐', artists: [{ name: '沈遥' }], durationMs: 253000, coverUrl: undefined }
const songB: Song = { source: 'netease', id: '200', title: '无词伴奏', artists: [{ name: '某人' }], durationMs: 180000 }
const lyricsA: LyricDocument = { format: 'lrc', isWordByWord: false, lines: [
  { fullText: '......', startTime: 0, endTime: 5, words: [{ text: '......', startTime: 0, endTime: 5 }] },
  { fullText: '晚风把城市的灯影放轻', startTime: 10, endTime: 14, words: [{ text: '晚风把城市的灯影放轻', startTime: 10, endTime: 14 }] },
  { fullText: '潮汐沿着旧栈桥慢慢回信', startTime: 16, endTime: 20, words: [{ text: '潮汐沿着旧栈桥慢慢回信', startTime: 16, endTime: 20 }] },
] }

class FakeSession implements BotSessionLike {
  platform = 'qq'
  selfId = 'bot-1'
  guildId = 'group-1'
  channelId = 'group-1'
  userId = 'user-1'
  sent: Array<h | string> = []
  recalled: string[] = []
  events: string[] = []
  bot = {
    deleteMessage: async (_channel: string, id: string) => { this.recalled.push(id); this.events.push(`recall:${id}`) },
    // Real Satori bot.sendMessage rejects on adapter errors; FakeSession's public send is the same sink.
    sendMessage: async (_channel: string, content: h[]) => this.send(content[0]),
  }
  async send(content: h | string) { this.sent.push(content); const id = `msg-${this.sent.length}`; this.events.push(`send:${id}`); return [id] }
  lastText(): string { return JSON.stringify(this.sent.at(-1)) }
}

function loadingMessageIds(session: FakeSession): string[] {
  return session.sent.flatMap((entry, index) => entry === '加载中…' ? [`msg-${index + 1}`] : [])
}

function lastMarkdownBody(session: FakeSession): string {
  const entry = session.sent.at(-1) as any
  return entry?.children?.[0]?.attrs?.content ?? entry?.attrs?.content ?? ''
}

function svc(overrides: {
  instrumental?: boolean
  previewThrows?: boolean
  modStyles?: number
  songDurationMs?: number
  vip?: boolean
  selfRenderLink?: (input: SelfRenderShareInput) => string
  fetchImpl?: typeof fetch
  audioResult?: (song: Song, options: any) => any
  splitAudioForVoice?: (input: { input: Buffer; inputFormat?: string; ffmpegPath?: string; tempDir: string; segmentSeconds?: number }) => Promise<Buffer[]>
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-service-'))
  config.dataDir = path.join(dir, 'data')
  const paths = resolveRuntimePaths(config, dir, process.cwd())
  const store = new StateStore({ dbPath: ':memory:' })
  let searchCalls = 0
  const previewCalls: any[] = []
  const candidateCalls: any[] = []
  const cardCalls: any[] = []
  const audioCalls: Array<{ song: Song; options: any }> = []
  const music = {
    async search() {
      searchCalls += 1
      return [{
        ...songA,
        ...(overrides.songDurationMs === undefined ? {} : { durationMs: overrides.songDurationMs }),
        ...(overrides.vip === undefined ? {} : { vip: overrides.vip }),
      }, songB]
    },
    async resolveMetadata(song: Song) { return song },
    async getLyrics(song: Song) {
      if (overrides.instrumental || song.id === songB.id) throw new InstrumentalError('explicit-marker', '纯音乐，请欣赏', { marker: '纯音乐' })
      return lyricsA
    },
    async resolveCover() { return { url: '', source: 'netease', songId: '100' } },
    async resolveAudio(song: Song, options: any = {}) {
      audioCalls.push({ song, options })
      return overrides.audioResult?.(song, options) ?? { url: 'https://cdn.example.test/song.mp3', source: 'netease', songId: '100', bitrate: 128000, format: 'mp3', quality: 'standard' }
    },
  } as unknown as MusicClient
  const themeLookup = {
    async lookup(input: { title?: string; artist?: string }) {
      return { status: 'miss' as const, snapshot: createDefaultThemeSnapshot({ songTitle: input.title, songArtist: input.artist, reason: 'miss' }), via: 'default' as const, key: null, reason: 'miss', candidates: 0 }
    },
  }
  let wakeCount = 0
  const service = new ShareMusicBotService({
    store, config: { ...config, limits: { ...config.limits } }, paths, music, themeLookup: themeLookup as any,
    previewRenderer: { async renderPreviewPng(input) { previewCalls.push(input); if (overrides.previewThrows) throw new Error('browser failed'); return PNG } },
    cardRenderer: async input => { cardCalls.push(input); return PNG },
    candidateCardRenderer: async entries => { candidateCalls.push(entries); return PNG },
    random: () => 0,
    now: () => NOW,
    wakeScheduler: () => { wakeCount += 1 },
    getStyles: () => Array.from({ length: overrides.modStyles ?? 1 }, (_, index) => index === 0
      ? { mode: 'mod:letterpress:press', label: '活字印刷 · press', origin: 'mod' as const, modId: 'letterpress' }
      : { mode: `mod:demo${index + 1}:stage`, label: `演示样式 ${index + 1}`, origin: 'mod' as const, modId: `demo${index + 1}` }),
    getModSources: () => ({ letterpress: '/tmp/letterpress' }),
    createSelfRenderLink: overrides.selfRenderLink,
    fetch: overrides.fetchImpl,
    splitAudioForVoice: overrides.splitAudioForVoice,
  })
  return { service, store, paths, fake: { get searchCalls() { return searchCalls }, previewCalls, candidateCalls, cardCalls, audioCalls, get wakeCount() { return wakeCount } } }
}

test('full A-scheme flow: table buttons fill commands, old cards recall, real single-frame preview then confirm charge', async () => {
  const { service, store, fake } = svc()
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  let flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  assert.equal(flow.stage, 'song')
  assert.equal(fake.searchCalls, 1)
  assert.equal(fake.candidateCalls.length, 1)
  assert.equal(fake.candidateCalls[0].length, 2, 'all candidates are passed to the original candidate-list card renderer')
  assert.ok(session.lastText().indexOf('data:image/png;base64') < session.lastText().indexOf('序号'), 'original candidate card appears above the numeric table')
  assert.ok(!session.lastText().includes('晚风与潮汐'), 'table cells must not repeat candidate song names')
  assert.ok(session.lastText().includes('| 序号 | 渲染 | 播放 | 下载 |'), 'render, play and download actions are separate columns')
  assert.ok(!session.lastText().includes('| 序号 | 操作 |'), 'old combined operation column is gone')
  assert.ok(session.lastText().includes(encodeURIComponent('渲染视频')))
  assert.ok(session.lastText().includes(encodeURIComponent('直接播放')))
  assert.ok(session.lastText().includes(encodeURIComponent('下载')))
  assert.ok(!session.lastText().includes('做视频 1'))
  assert.match(session.lastText(), /qqbot-cmd-input/)
  assert.ok(!session.lastText().includes('请按序号操作') && !session.lastText().includes('点选只'), 'candidate Markdown omits all instructional prose')
  assert.ok(session.lastText().includes(encodeURIComponent(`smpick ${flow.id} 1 1`)))
  assert.ok(session.lastText().includes(encodeURIComponent(`smdownload ${flow.id} 1 1`)))
  assert.ok(
    session.lastText().indexOf(encodeURIComponent(`smplay ${flow.id} 1 1`)) < session.lastText().indexOf(encodeURIComponent(`smdownload ${flow.id} 1 1`)),
    'download button sits after direct play',
  )
  assert.equal(session.sent[0], '加载中…', 'candidate-card render starts by sending a loading line')
  assert.equal(session.recalled.length, 1)
  assert.equal(session.recalled[0], 'msg-1', 'candidate loading line is recalled after rendering')
  assert.equal(flow.cardMessageId, 'msg-2', 'final candidate card follows the recalled loading line')

  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'style')
  assert.ok(session.recalled.includes('msg-2'), 'selecting a song recalls the candidate card')
  assert.equal(session.sent[2], '加载中…', 'lyric-card render starts by sending a loading line')
  assert.ok(session.recalled.includes('msg-3'), 'lyric-card loading line is recalled after rendering')
  assert.ok(session.events.indexOf('send:msg-3') < session.events.indexOf('recall:msg-3'))
  assert.ok(session.events.indexOf('recall:msg-3') < session.events.indexOf('send:msg-4'))
  const lyricCardMessage = session.sent.at(-2) as h
  const lyricCardId = `msg-${session.sent.length - 1}`
  assert.equal(lyricCardMessage.type, 'img', 'original ShareMusic lyric card is sent as its own plain-image message')
  assert.match(JSON.stringify(lyricCardMessage), /data:image\/png;base64/)
  assert.ok(!session.recalled.includes(lyricCardId), 'original standalone lyric card stays after loading cleanup')
  assert.ok(!session.lastText().includes('data:image/png;base64'), 'style Markdown panel has no embedded lyric card, so it can be recalled independently')
  assert.equal(flow.cardMessageId, `msg-${session.sent.length}`, 'only the style Markdown panel is tracked')
  const stylePanelId = flow.cardMessageId!
  assert.ok(session.lastText().includes(encodeURIComponent('活字印刷')), 'mod style name is the visible button label without the English id')
  assert.ok(!session.lastText().includes('press'), 'mod id English suffix is removed from the picker')
  const modOption = BUILTIN_STYLES.length + 1
  assert.ok(BUILTIN_STYLES.length >= 19, 'all registered builtin Folia lyric styles are included')
  assert.ok(session.lastText().includes(encodeURIComponent(`smpick ${flow.id} ${flow.version} ${modOption}`)), 'all registered builtin styles + the installed mod style')
  assert.ok(session.lastText().includes(encodeURIComponent(`smback ${flow.id} ${flow.version}`)), 'style table has a back-to-song button')
  assert.ok(session.lastText().includes('| 样式 | 样式 | 样式 | 样式 |'), 'style grid has four columns with no row-number/source columns')
  assert.ok(!session.lastText().includes('| # |'), 'no row-number header')
  assert.ok(!session.lastText().includes('本地模组'), 'no mod/builtin source labels')
  assert.ok(!session.lastText().includes('选它'), 'redundant 选它 buttons are removed')
  assert.ok(!session.lastText().includes('点样式名') && !session.lastText().includes('自动排列') && !session.lastText().includes('不会被撤回'), 'style grid has no verbose hint paragraph')
  assert.ok(session.lastText().includes(encodeURIComponent('调谐')), 'the Chinese style name itself is the command-input button label')
  // First grid row contains styles 1, 2, 3, 4 as buttons in left-to-right order.
  const text = session.lastText()
  const pos1 = text.indexOf(encodeURIComponent('调谐'))
  const pos2 = text.indexOf(encodeURIComponent('商籁'))
  const pos3 = text.indexOf(encodeURIComponent('凝彩'))
  const pos4 = text.indexOf(encodeURIComponent('绘光'))
  assert.ok(pos1 >= 0 && pos2 > pos1 && pos3 > pos2 && pos4 > pos3, 'first four styles are auto-arranged in one row of four button cells')
  for (const english of ['Tune', 'Sonnet', 'Tempera', 'Lumiere', 'Hanabi', 'Machi']) assert.ok(!text.includes(english), `picker removes English label ${english}`)
  assert.equal(store.countJobsByStatus('queued'), 0)
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 0)

  // Stale replay of the first button cannot advance or charge.
  const sendsBefore = session.sent.length
  await service.pick(session, flow.id, 1, '2')
  assert.equal(store.getFlow(flow.id)?.stage, 'style')
  assert.match(session.lastText(), /过期/)
  assert.equal(session.sent.length, sendsBefore + 1)

  await service.pick(session, flow.id, flow.version, String(modOption))
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'preview')
  assert.ok(session.recalled.includes(stylePanelId), 'selecting a style recalls the style Markdown panel')
  assert.ok(!session.recalled.includes(lyricCardId), 'original standalone lyric card is never recalled')
  assert.equal(session.sent.at(-2), '加载中…', 'preview rendering starts with a loading line')
  assert.ok(session.recalled.includes(loadingMessageIds(session).at(-1)!), 'preview loading line is recalled')
  assert.equal(fake.previewCalls.length, 1)
  assert.equal(fake.previewCalls[0].timeSec, 12, 'random()=0 picks first non-interlude lyric line at its midpoint')
  assert.equal(fake.previewCalls[0].lyrics.lines.length, 3)
  assert.equal(fake.previewCalls[0].styleMode, 'mod:letterpress:press')
  assert.ok(fs.existsSync(flow.payload.previewPath as string))
  assert.match(session.lastText(), /smconfirm/)
  assert.ok(session.lastText().includes(encodeURIComponent(`smback ${flow.id} ${flow.version}`)), 'preview table has a back-to-style button')
  assert.ok(session.lastText().includes(encodeURIComponent(`smtrial ${flow.id} ${flow.version}`)), 'preview offers a zero-charge trial render button')
  assert.ok(session.lastText().includes(encodeURIComponent('试渲染')))
  assert.ok(session.lastText().includes('请选择操作'))
  assert.ok(!session.lastText().includes('| 请选择操作'), 'action prompt has no table header')
  assert.ok(session.lastText().includes(encodeURIComponent('smrange ')) && session.lastText().includes(encodeURIComponent('00:00-00:60')))
  assert.equal(session.lastText().match(/data:image\/png;base64/g)?.length, 1, 'preview confirmation panel carries the Folia frame and buttons')
  assert.ok(!session.lastText().includes('ShareMusic 原版歌词卡'), 'original lyric card is not duplicated inside the preview panel')
  assert.ok(!session.lastText().includes('点选只') && !session.lastText().includes('预览不计次') && !session.lastText().includes('生成失败自动退回'), 'preview confirmation panel only shows compact metadata and buttons')
  assert.equal(flow.cardMessageId, `msg-${session.sent.length}`, 'the preview Markdown panel is tracked for back/confirm')
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 0, 'preview is free')

  Object.assign(session, { messageId: 'incoming-confirm-msg', timestamp: NOW, seq: 0, qq: { t: 'GROUP_MESSAGE_CREATE', id: 'incoming-event-1' } })
  await service.confirm(session, flow.id, flow.version)
  assert.equal(store.countJobsByStatus('queued'), 1)
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 1)
  assert.equal(fake.wakeCount, 1)
  const job = store.getJobByFlow(flow.id)!
  assert.equal(job.payload.styleMode, 'mod:letterpress:press')
  assert.deepEqual(job.payload.modSources, { letterpress: '/tmp/letterpress' })
  assert.deepEqual(job.payload.passiveReply, {
    platform: 'qq', selfId: 'bot-1', channelId: 'group-1', guildId: 'group-1', userId: 'user-1', isDirect: false,
    messageId: 'incoming-confirm-msg', timestamp: NOW, seq: 1, qq: { t: 'GROUP_MESSAGE_CREATE', id: 'incoming-event-1' },
  }, 'confirmation stores the incoming QQ msg_id context and reserves msg_seq=1 for its own reply')
  assert.equal(store.getFlow(flow.id)?.stage, 'submitted')
  // A duplicate confirmation is idempotent and never charges again.
  await service.confirm(session, flow.id, flow.version)
  assert.equal(store.countJobsByStatus('queued'), 1)
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 1)
  assert.match(session.lastText(), /不会重复扣次/)

  await service.progress(session)
  assert.match(session.lastText(), /排队中.*0%/)
  store.claimNextJob({ owner: 'w', leaseMs: 1000, now: NOW + 1 })
  store.heartbeat(job.id, 'w', { now: NOW + 2, leaseMs: 1000, progress: 42, stage: 'rendering' })
  assert.equal(store.getProgress(job.id, NOW + 3)?.percent, 42)
  assert.equal(store.listJobsForUser('qq:bot-1:user-1')[0]?.id, job.id)
  await service.progress(session, job.id.slice(-8))
  assert.match(session.lastText(), /42%/)
  store.close()
})

test('pure music is rejected immediately after selection, never previews, and never charges', async () => {
  const { service, store, fake } = svc({ instrumental: true })
  const session = new FakeSession()
  await service.searchAndOffer(session, '伴奏')
  let flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'expired')
  assert.match(session.lastText(), /纯音乐/)
  assert.equal(fake.previewCalls.length, 0)
  assert.equal(store.countJobsByStatus('queued'), 0)
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 0)
  store.close()
})

test('preview render failure expires the flow without charging or creating a job', async () => {
  const { service, store, fake } = svc({ previewThrows: true })
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  let flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  const style = flow.version
  await service.pick(session, flow.id, style, '1')
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'expired')
    assert.match(session.lastText(), /预览生成失败/)
    assert.equal(loadingMessageIds(session).length, 3)
    assert.ok(loadingMessageIds(session).every(id => session.recalled.includes(id)), 'failed preview render still recalls its loading line')
    assert.equal(fake.previewCalls.length, 1)
  assert.equal(store.countJobsByStatus('queued'), 0)
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 0)
  store.close()
})

test('ordinary direct 点歌 branch recalls the search card, sends anonymous audio, and never charges', async () => {
  const { service, store, fake } = svc()
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  const flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  assert.ok(session.lastText().includes(encodeURIComponent(`smplay ${flow.id} ${flow.version} 1`)))
  await service.playDirect(session, flow.id, flow.version, 1)
  assert.equal(store.getFlow(flow.id)?.stage, 'expired')
  assert.equal(session.recalled[0], 'msg-1')
  assert.match(session.lastText(), /"type":"audio".*cdn\.example\.test\/song\.mp3/)
  assert.equal(fake.previewCalls.length, 0)
  assert.equal(store.countJobsByStatus('queued'), 0)
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 0)
  // Replaying the same search card cannot send a second audio.
  const sends = session.sent.length
  await service.playDirect(session, flow.id, flow.version, 1)
  assert.equal(session.sent.length, sends + 1)
  assert.match(session.lastText(), /过期|已处理/)
  store.close()
})

test('VIP metadata from search reaches both candidate-list and selected-song card renderers', async () => {
  const { service, store, fake } = svc({ vip: true })
  const session = new FakeSession()
  await service.searchAndOffer(session, '晴天')
  const flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  assert.equal(fake.candidateCalls[0][0].vip, true)
  assert.equal(fake.candidateCalls[0][1].vip, false)
  await service.pick(session, flow.id, flow.version, 1)
  assert.equal(fake.cardCalls.length, 1)
  assert.equal(fake.cardCalls[0].vip, true)
  store.close()
})

test('public self-render adds a browser-open button under the style picker and shares only built-in styles', async () => {
  let shared: SelfRenderShareInput | undefined
  const { service, store } = svc({
    selfRenderLink: input => { shared = input; return 'https://music.example.test/s/deadbeef' },
  })
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  let flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  assert.ok(!session.lastText().includes('在自己的浏览器中渲染'), 'the button appears on the render/style picker, not the first search card')
  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'style')
  const text = session.lastText()
  assert.ok(text.includes('[在自己的浏览器中渲染](https://music.example.test/s/deadbeef)'))
  assert.ok(text.indexOf('smback') < text.indexOf('在自己的浏览器中渲染'), 'browser button sits below the whole style table including back')
  const body = lastMarkdownBody(session)
  assert.ok(body.split('\n').filter(line => line.trimStart().startsWith('|')).every(line => !line.includes('smback')), 'the back button is not a table row or table cell')
  const backLine = body.split('\n').find(line => line.includes('smback'))
  assert.ok(backLine && !backLine.trimStart().startsWith('|'), 'back button is emitted as its own standalone line before the browser link')
  const linkPos = body.indexOf('[在自己的浏览器中渲染](https://music.example.test/s/deadbeef)')
  assert.ok(body.indexOf('smback') < linkPos, 'standalone back button comes before the browser link')
  const copyBlock = '\n\n```点击复制使用浏览器打开→\nhttps://music.example.test/s/deadbeef\n```'
  assert.ok(body.endsWith(copyBlock), 'the copy hint is the opening-fence info string, followed directly by the URL line')
  assert.ok(body.indexOf('\n\n```点击复制使用浏览器打开→') > linkPos, 'copy code block comes after the browser-render button')
  assert.equal(shared?.song.id, '100')
  assert.equal(shared?.lyrics.length, 3)
  assert.ok(shared?.styles.length === BUILTIN_STYLES.length && shared.styles.every(style => !style.mode.startsWith('mod:')))
  store.close()
})

test('self-render button stays hidden when the public service is not configured', async () => {
  const { service, store } = svc()
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  const flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  await service.pick(session, flow.id, flow.version, '1')
  assert.ok(!session.lastText().includes('在自己的浏览器中渲染'))
  store.close()
})

test('direct 点歌 splits an over-5-minute QQ song into voice segments and never sends a file', async () => {
  const bytes = Buffer.from('ID3-fake-mp3-payload')
  const downloads: string[] = []
  const splitCalls: any[] = []
  const { service, store, fake } = svc({
    songDurationMs: 325868,
    fetchImpl: async (input) => {
      downloads.push(String(input))
      return new Response(bytes, { status: 200 })
    },
    splitAudioForVoice: async (input) => {
      splitCalls.push(input)
      return [Buffer.from('first-voice-segment'), Buffer.from('second-voice-segment')]
    },
  })
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  const flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  await service.playDirect(session, flow.id, flow.version, 1)
  assert.deepEqual(downloads, ['https://cdn.example.test/song.mp3'])
  assert.equal(splitCalls.length, 1)
  assert.deepEqual(splitCalls[0].input, bytes)
  assert.equal(splitCalls[0].inputFormat, 'mp3')
  assert.equal(splitCalls[0].segmentSeconds, 295)
  assert.equal(store.getFlow(flow.id)?.stage, 'expired')
  const note = session.sent.at(-3) as string
  assert.match(note, /QQ 语音最长 5 分钟，已切成 2 段发送/)
  const sentAudio = session.sent.slice(-2) as h[]
  assert.deepEqual(sentAudio.map(item => item.type), ['audio', 'audio'])
  assert.equal(sentAudio[0].attrs.src, `data:audio/mpeg;base64,${Buffer.from('first-voice-segment').toString('base64')}`)
  assert.equal(sentAudio[1].attrs.src, `data:audio/mpeg;base64,${Buffer.from('second-voice-segment').toString('base64')}`)
  assert.ok(!session.sent.some(item => item instanceof h && item.type === 'file'), 'direct play must not fall back to a file')
  assert.equal(fake.previewCalls.length, 0)
  assert.equal(store.countJobsByStatus('queued'), 0)
  assert.equal(store.getQuotaUsage('qq:bot-1:group-1:user-1', 3, NOW, 'Asia/Shanghai').used, 0)
  store.close()
})

test('direct-audio transport only splits long tracks on QQ', () => {
  assert.equal(shouldSplitDirectAudio({ platform: 'qq' }, { durationMs: QQ_VOICE_MAX_DURATION_MS }), false)
  assert.equal(shouldSplitDirectAudio({ platform: 'qq' }, { durationMs: QQ_VOICE_MAX_DURATION_MS + 1 }), true)
  assert.equal(shouldSplitDirectAudio({ platform: 'qq' }, { durationMs: 0 }, { sizeBytes: 5214920, bitrate: 128000 }), true)
  assert.equal(shouldSplitDirectAudio({ platform: 'onebot' }, { durationMs: 325868 }), false)
})

test('download button opens a new Markdown quality card; selecting a quality always sends a file', async () => {
  const bytes = Buffer.from('ID3-downloadable-mp3')
  const { service, store, fake } = svc({
    fetchImpl: async () => new Response(bytes, { status: 200 }),
    audioResult: (_song, options) => ({
      url: 'https://cdn.example.test/song.mp3', source: 'netease', songId: '100',
      bitrate: options.level === 'standard' ? 128000 : 320000, format: 'mp3',
      quality: options.level === 'lossless' ? 'exhigh' : options.level,
    }),
  })
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  let flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  await service.openDownload(session, flow.id, flow.version, 1)
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'download')
  assert.equal(session.recalled[0], 'msg-1')
  const card = session.sent.at(-1) as h
  assert.equal(card.type, 'markdown')
  const cardText = JSON.stringify(card)
  assert.ok(cardText.includes('下载 · 晚风与潮汐'))
  assert.ok(cardText.includes('全部以文件发送'))
  for (const quality of ['standard', 'higher', 'exhigh', 'lossless', 'hires', 'jyeffect', 'sky', 'dolby', 'jymaster']) {
    assert.ok(cardText.includes(encodeURIComponent(`smget ${flow.id} ${flow.version} 1 ${quality}`)), `quality option ${quality} must be selectable`)
  }
  const downloadBody = lastMarkdownBody(session)
  assert.ok(downloadBody.includes('| 标准 | 较高 | 极高 | 无损 | Hi-Res | 高清臻音 | 沉浸环绕声 | 杜比全景声 | 超清母带 |'), 'each column header is directly the quality tier name')
  const downloadButtons = downloadBody.match(/<qqbot-cmd-input[^>]*show="%E4%B8%8B%E8%BD%BD"/g) ?? []
  assert.equal(downloadButtons.length, 9, 'the row below the tier headers contains only nine buttons labelled 下载')
  assert.ok(!downloadBody.includes('128k') && !downloadBody.includes('192k') && !downloadBody.includes('320k') && !downloadBody.includes('kbps'), 'quality grid does not show bitrate numbers')
  assert.ok(cardText.includes(encodeURIComponent(`smback ${flow.id} ${flow.version}`)), 'quality card has a back button')
  assert.ok(lastMarkdownBody(session).split('\n').filter(line => line.trimStart().startsWith('|')).every(line => !line.includes('smback')), 'download back button lives outside the quality table')
  assert.equal(fake.audioCalls.length, 0)

  await service.downloadAudio(session, flow.id, flow.version, 1, 'lossless')
  assert.equal(store.getFlow(flow.id)?.stage, 'expired')
  assert.equal(fake.audioCalls.at(-1)?.options.level, 'lossless')
  const notice = session.sent.at(-2) as string
  assert.match(notice, /所选无损当前不可用，按实际返回的极高 320kbps MP3 发送/)
  const file = session.sent.at(-1) as h
  assert.equal(file.type, 'file')
  assert.equal(file.attrs.filename, '晚风与潮汐 - 沈遥 [极高 320K].mp3')
  assert.equal(file.attrs.src, `data:audio/mpeg;base64,${bytes.toString('base64')}`)
  assert.equal(store.countJobsByStatus('queued'), 0)
  assert.equal(store.getQuotaUsage('qq:bot-1:group-1:user-1', 3, NOW, 'Asia/Shanghai').used, 0)
  store.close()
})

test('jymaster download requests jymaster, sends a real FLAC file and names the returned master quality', async () => {
  const bytes = Buffer.from('fLaC-master-bytes')
  const { service, store, fake } = svc({
    fetchImpl: async () => new Response(bytes, { status: 200 }),
    audioResult: (_song, options) => ({ url: 'https://cdn.example.test/song.flac', source: 'netease', songId: '100', bitrate: 4089000, format: 'flac', quality: options.level }),
  })
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  let flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  await service.openDownload(session, flow.id, flow.version, 1)
  flow = store.getFlow(flow.id)!
  await service.downloadAudio(session, flow.id, flow.version, 1, 'jymaster')
  assert.equal(fake.audioCalls.at(-1)?.options.level, 'jymaster')
  const notice = session.sent.at(-2) as string
  assert.match(notice, /超清母带 4089kbps FLAC/)
  const file = session.sent.at(-1) as h
  assert.equal(file.type, 'file')
  assert.equal(file.attrs.filename, '晚风与潮汐 - 沈遥 [超清母带 4089K].flac')
  assert.equal(file.attrs.src, `data:audio/flac;base64,${bytes.toString('base64')}`)
  store.close()
})

test('download quality card can return to the candidate song list', async () => {
  const { service, store } = svc()
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  let flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  await service.openDownload(session, flow.id, flow.version, 1)
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'download')
  await service.back(session, flow.id, flow.version)
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'song')
  assert.ok(session.lastText().includes(encodeURIComponent(`smdownload ${flow.id} ${flow.version} 1`)))
  store.close()
})

test('返回上一级 works from style to reissued candidate list and from preview back to styles, without charging', async () => {
  const { service, store, fake } = svc()
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  let flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  const candidateCalls = fake.candidateCalls.length
  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'style')
  const styleVersion = flow.version
  const originalLyricCardId = `msg-${session.sent.length - 1}`
  const firstStylePanelId = flow.cardMessageId!
  assert.notEqual(firstStylePanelId, originalLyricCardId)
  // Stale version of the back button is rejected and changes nothing.
  await service.back(session, flow.id, styleVersion - 1)
  assert.equal(store.getFlow(flow.id)?.stage, 'style')
  assert.match(session.lastText(), /过期|已经处理/)
  // Back from style to the original candidate list, recalling the style card.
  await service.back(session, flow.id, styleVersion)
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'song')
  assert.equal(flow.version, styleVersion + 1)
  assert.equal(session.recalled.at(-1), firstStylePanelId)
  assert.ok(!session.recalled.includes(originalLyricCardId), 'back recalls the style MD panel, not the standalone original lyric card')
  assert.equal(fake.candidateCalls.length, candidateCalls, 'reissues cached original list card instead of regenerating it')
  assert.ok(session.lastText().includes(encodeURIComponent(`smpick ${flow.id} ${flow.version} 1`)))
  assert.ok(session.lastText().indexOf('data:image/png;base64') < session.lastText().indexOf('序号'))
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 0)
  // Replaying the old style option cannot jump forward from the restored song step.
  await service.pick(session, flow.id, styleVersion, String(BUILTIN_STYLES.length + 1))
  assert.equal(store.getFlow(flow.id)?.stage, 'song')
  // Choose again, reach preview, then go back from preview to styles.
  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'style')
  const secondLyricCardId = `msg-${session.sent.length - 1}`
  const secondStylePanelId = flow.cardMessageId!
  assert.equal((session.sent.at(-2) as h).type, 'img', 'choosing a song again posts its lyric card as another standalone image')
  assert.ok(!session.recalled.includes(secondLyricCardId))
  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'preview')
  const previewVersion = flow.version
  const uiMessageId = flow.cardMessageId!
  assert.notEqual(uiMessageId, secondLyricCardId)
  assert.ok(session.recalled.includes(secondStylePanelId), 'style selection recalls its MD panel')
  assert.equal(session.sent.at(-2), '加载中…', 'style selection announces preview rendering')
  assert.ok(session.recalled.includes(loadingMessageIds(session).at(-1)!), 'preview loading line is recalled before preview card')
  await service.back(session, flow.id, previewVersion)
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'style')
  assert.equal(flow.version, previewVersion + 1)
  assert.ok(session.recalled.includes(uiMessageId), 'back recalls the interactive button message')
  assert.ok(!session.recalled.includes(secondLyricCardId), 'original standalone lyric card remains after preview back')
  assert.ok(!session.recalled.includes(originalLyricCardId), 'earlier standalone lyric card also remains')
  assert.ok(session.events.indexOf(`recall:${uiMessageId}`) < session.events.indexOf(`send:msg-${session.sent.length}`), 'preview MD panel recalled before reissuing style panel')
  assert.ok(session.lastText().includes(encodeURIComponent(`smpick ${flow.id} ${flow.version} 1`)))
  assert.ok(session.lastText().includes(encodeURIComponent(`smback ${flow.id} ${flow.version}`)))
  // Neither the old confirm button nor the old preview-back button can act now.
  await service.confirm(session, flow.id, previewVersion)
  assert.equal(store.countJobsByStatus('queued'), 0)
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 0)
  // Selecting the style again produces a fresh preview and can be confirmed.
  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'preview')
  await service.confirm(session, flow.id, flow.version)
  assert.equal(store.countJobsByStatus('queued'), 1)
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 1)
  store.close()
})

test('all registered builtin and mod styles are shown at once in a four-column grid; deprecated paging does nothing', async () => {
  const { service, store, fake } = svc({ modStyles: 30 })
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  let flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'style')
  assert.equal((flow.payload.styles as any[]).length, BUILTIN_STYLES.length + 30)
  const totalStyles = BUILTIN_STYLES.length + 30
  assert.ok(session.lastText().includes(`| 样式 | 样式 | 样式 | 样式 |`), 'four column headers')
  for (const option of [1, 19, 20, 21, 40, totalStyles]) {
    assert.ok(session.lastText().includes(encodeURIComponent(`smpick ${flow.id} ${flow.version} ${option}`)), `style ${option} is visible on the single all-styles card`)
  }
  assert.ok(!session.lastText().includes(encodeURIComponent(`smpick ${flow.id} ${flow.version} ${totalStyles + 1}`)), 'no nonexistent option')
  assert.ok(!session.lastText().includes('smstyle'), 'no previous/next paging commands remain')
  assert.ok(!session.lastText().includes('上一页') && !session.lastText().includes('下一页') && !session.lastText().includes('第 1/3 页'))
  assert.equal((session.lastText().match(/qqbot-cmd-input/g) ?? []).length, totalStyles + 1, 'all styles plus one back button in one Markdown card')
  const page1Version = flow.version
  const firstGridPanelId = flow.cardMessageId!
  // Deprecated paging clicks from an old card only get a notice; nothing is recalled or invalidated.
  const recalledBeforePage = session.recalled.length
  await service.changeStylePage(session, flow.id, page1Version, '99')
  assert.equal(store.getFlow(flow.id)?.version, page1Version)
  await service.changeStylePage(session, flow.id, page1Version, '2')
  assert.equal(store.getFlow(flow.id)?.version, page1Version)
  assert.equal(session.recalled.length, recalledBeforePage)
  assert.equal(store.getFlow(flow.id)?.cardMessageId, firstGridPanelId)
  assert.match(session.lastText(), /已取消翻页/)
  // Choose the last style -> real preview -> back shows all styles again on the single card.
  await service.pick(session, flow.id, flow.version, String(totalStyles))
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'preview')
  assert.equal(fake.previewCalls.at(-1).styleMode, `mod:demo${totalStyles - BUILTIN_STYLES.length}:stage`)
  await service.back(session, flow.id, flow.version)
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'style')
  assert.equal(flow.payload.stylePage, 1)
  assert.ok(session.lastText().includes(encodeURIComponent(`smpick ${flow.id} ${flow.version} ${totalStyles}`)))
  assert.ok(!session.lastText().includes('smstyle'))
  assert.equal(store.countJobsByStatus('queued'), 0)
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, 0)
  store.close()
})

test('styleButtonLabel strips trailing English names and mod ids, keeping Chinese labels', () => {
  assert.equal(styleButtonLabel('调谐 Tune'), '调谐')
  assert.equal(styleButtonLabel('绘光 Lumiere'), '绘光')
  assert.equal(styleButtonLabel('星潮·银河 Stardrift'), '星潮·银河')
  assert.equal(styleButtonLabel('活字印刷 · press'), '活字印刷')
  assert.equal(styleButtonLabel('演示样式 2'), '演示样式 2')
})

test('QQ card sending dynamically falls back to image + text Markdown only when media-image upload rejects', async () => {
  class MediaRejectingSession extends FakeSession {
    failures = 0
    async send(content: h | string) {
      if (!this.failures && typeof content !== 'string' && content.type === 'markdown' && JSON.stringify(content).includes('data:image/png')) {
        const error = new Error('Bad Request')
        error.stack = 'Error: Bad Request\n    at async uploadMaterial (adapter-qq-crack/lib/index.js:2798:40)\n    at async prepareMediaImage (adapter-qq-crack/lib/index.js:1450:34)'
        this.failures += 1
        throw error
      }
      return super.send(content)
    }
  }
  const { service, store } = svc()
  const session = new MediaRejectingSession()
  await service.searchAndOffer(session, '晚风')
  const flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  assert.equal(session.failures, 1, 'inline Markdown image upload is attempted first')
  assert.equal(session.sent[0], '加载中…')
  assert.equal((session.sent[1] as h).type, 'img', 'after the rejection the bitmap is sent through the normal image path')
  assert.match(JSON.stringify(session.sent[1]), /data:image\/png;base64/)
  assert.equal((session.sent[2] as h).type, 'markdown', 'controls follow as text-only Markdown')
  assert.ok(!session.lastText().includes('data:image/png;base64'))
  assert.ok(session.lastText().includes(encodeURIComponent(`smpick ${flow.id} 1 1`)))
  assert.equal(flow.cardMessageId, 'msg-2,msg-3', 'fallback stores both message ids')
  await service.pick(session, flow.id, flow.version, '1')
  assert.ok(session.recalled.includes('msg-2') && session.recalled.includes('msg-3'), 'later selections recall both fallback parts')
  store.close()
})

test('QQ Markdown material quota is reclaimed from the real server-side list before upload, keeping the combined card', async () => {
  const { service, store } = svc()
  const session = new FakeSession()
  let materials = Array.from({ length: 100 }, (_, index) => ({ image_id: `old-${index}`, created_at: 1_700_000_000_000 + index }))
  const deleted: string[] = []
  let uploads = 0
  ;(session.bot as any).internal = {
    getMediaImages: async () => ({ images: materials.map(item => ({ ...item })), next_cursor: '', total: materials.length }),
    deleteMediaImage: async (id: string) => {
      deleted.push(id)
      materials = materials.filter(item => item.image_id !== id)
      return {}
    },
  }
  const rawSend = session.bot.sendMessage
  session.bot.sendMessage = async (channel, content) => {
    if (content[0]?.type === 'markdown' && JSON.stringify(content).includes('data:image/png')) {
      if (materials.length >= 100) {
        const error = new Error('Bad Request') as Error & { response?: { data?: unknown } }
        error.response = { data: { message: 'markdown image quota exceeded', code: 40035007, err_code: 40035007 } }
        throw error
      }
      uploads += 1
      materials.push({ image_id: `new-${uploads}`, created_at: Date.now() })
    }
    return rawSend!.call(session.bot, channel, content)
  }
  await service.searchAndOffer(session, '晚风')
  const flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  assert.equal(deleted.length, 20, 'oldest 20 materials are removed when the library is full')
  assert.ok(deleted.includes('old-0') && !deleted.includes('old-99'), 'oldest first, newest retained')
  assert.equal(materials.length, 81, '80 old remain plus the new upload')
  assert.equal(uploads, 1)
  assert.equal(session.sent.length, 2, 'only loading line and the original single combined Markdown card')
  assert.equal((session.sent[1] as h).type, 'markdown')
  assert.match(session.lastText(), /data:image\/png;base64/)
  assert.equal(flow.cardMessageId, 'msg-2')
  store.close()
})

test('unrelated QQ send errors do not trigger the media-upload fallback', async () => {
  class NetworkRejectingSession extends FakeSession {
    async send(content: h | string) {
      if (typeof content !== 'string' && content.type === 'markdown') {
        const error = new Error('socket hang up')
        error.stack = 'Error: socket hang up\n    at sendMessage (transport.js:1:1)'
        throw error
      }
      return super.send(content)
    }
  }
  const { service, store } = svc()
  const session = new NetworkRejectingSession()
  await service.searchAndOffer(session, '晚风')
  assert.match(session.lastText(), /点歌失败/)
  assert.equal(session.sent.filter(item => typeof item !== 'string' && item.type === 'img').length, 0, 'generic errors are not retried as separate images')
  store.close()
})

test('five-second trial button renders a separate zero-charge job even when daily quota is exhausted; cache is bypassed', async () => {
  const { service, store, fake } = svc()
  const session = new FakeSession()
  await service.searchAndOffer(session, '晚风')
  let flow = store.getActiveFlow('qq:bot-1:group-1:user-1', NOW)!
  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  await service.pick(session, flow.id, flow.version, '1')
  flow = store.getFlow(flow.id)!
  assert.equal(flow.stage, 'preview')
  assert.ok(session.lastText().includes(encodeURIComponent('试渲染')))
  assert.ok(session.lastText().includes(encodeURIComponent(`smtrial ${flow.id} ${flow.version}`)))
  const usedBefore = store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used
  await service.trial(session, flow.id, flow.version)
  assert.equal(TRIAL_RENDER_SECONDS, 5)
  const job = store.getJobByFlow(flow.id)!
  assert.equal(job.payload.trialSeconds, 5)
  assert.equal(job.maxAttempts, 1)
  assert.equal(job.charged, false)
  assert.equal(job.billingState, 'none')
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, usedBefore, 'trial does not consume any generation')
  assert.match(session.lastText(), /已开始试渲染/)
  assert.match(session.lastText(), /不消耗次数/)
  assert.equal(fake.wakeCount, 1)
  const claimed = store.claimNextJob({ owner: 'trial-worker', leaseMs: 5000, now: NOW + 1 })!
  const ready = store.completeJob(claimed.id, 'trial-worker', { resultPath: 'trial.mp4', now: NOW + 2 })
  assert.equal(ready.billingState, 'none')
  assert.equal(ready.charged, false)
  assert.equal(store.getQuotaUsage('qq:bot-1:user-1', 3, NOW, 'Asia/Shanghai').used, usedBefore)
  store.close()
})
