import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { startSelfRenderHost } from '../../src/self-render/host'
import { SelfRenderShareStore, type SelfRenderShareInput } from '../../src/self-render/share'

function sampleShare(): SelfRenderShareInput {
  return {
    song: { source: 'netease', id: '42', title: '浏览器的歌', artists: [{ name: '测试歌手' }], durationMs: 182000 },
    lyrics: [
      { fullText: '第一句歌词', startTime: 0.5, endTime: 3, words: [] },
      { fullText: '第二句歌词', startTime: 3.3, endTime: 6, words: [] },
    ],
    styles: [{ mode: 'tilt', label: '倾诉' }, { mode: 'classic', label: '流光' }],
  }
}

async function freePort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()) })
  const port = (server.address() as net.AddressInfo).port
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}

test('self-render share store round-trips unguessable links and expires old ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-self-share-'))
  try {
    let now = 10_000
    const store = new SelfRenderShareStore(dir, 60_000, () => now)
    const { token } = store.save(sampleShare())
    assert.match(token, /^[a-f0-9]{48}$/)
    assert.equal(store.read(token)?.song.title, '浏览器的歌')
    assert.equal(store.read(token)?.lyrics.length, 2)
    assert.equal(store.read('../../secret'), undefined)
    now += 60_001
    assert.equal(store.read(token), undefined, 'expired links no longer resolve')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('public self-render host hydrates the original Folia Lite UI with this song, mods, spectrum and highlights', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-self-host-'))
  const port = await freePort()
  const store = new SelfRenderShareStore(dir, 600_000)
  const host = await startSelfRenderHost({
    publicUrl: `http://127.0.0.1:${port}`, host: '127.0.0.1', port,
    runtimeDir: path.join(process.cwd(), 'vendor', 'folia-runtime', 'dist'),
    pageDir: path.join(process.cwd(), 'assets', 'self-render'),
    shares: store,
    resolveAudio: async () => ({ url: `data:audio/mpeg;base64,${Buffer.from('ID3fake-audio').toString('base64')}` }),
    getLiteMods: () => [{ id: 'candy', name: '糖果飞行', version: '1.2.3', author: 'host', description: '宿主模组', clientRelative: 'client.js', dirPath: os.tmpdir(), hasMain: false }],
  })
  try {
    const link = host.createLink(sampleShare())
    const token = link.split('/').pop()!
    assert.equal(link, `http://127.0.0.1:${port}/s/${token}`)
    const page = await fetch(link)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /<title>Folia-Lite<\/title>/)
    assert.ok(html.includes(token), 'page embeds its unguessable share token')
    assert.ok(html.includes('/__lite/shim.js') && html.includes('/lite-bridge.js'), 'page uses the original Lite shim plus browser bridge')
    const init = /window\.__LITE_INIT=(\{.*?\});window\.__SHAREMUSIC_TOKEN__/.exec(html)
    assert.ok(init, 'original Lite snapshot is injected')
    const snapshot = JSON.parse(init[1]) as Record<string, any>
    const state = JSON.parse(snapshot.state)
    assert.equal(state.track.title, '浏览器的歌')
    assert.equal(state.track.key, 'netease:42')
    assert.equal(state.playing, false)
    const lyric = JSON.parse(snapshot.lyric)
    assert.equal(lyric.lines[0].s, 500)
    assert.equal(lyric.lines[0].e, 3000)
    assert.equal(lyric.lines[0].t, '第一句歌词')
    const hostMod = JSON.parse(snapshot.mods)[0]
    assert.equal(hostMod.name, '糖果飞行')
    assert.equal(hostMod.client, 'client.js')
    assert.equal(hostMod.hasMain, false, 'Lite only imports client registrations when hasMain is false')
    assert.equal(JSON.parse(snapshot.spectrum).enabled, true)
    assert.equal(JSON.parse(snapshot.queue).entries[0].key, 'netease:42')
    assert.equal((await fetch(`http://127.0.0.1:${port}/lite-bridge.js`)).status, 200)
    assert.equal((await fetch(`http://127.0.0.1:${port}/__lite/shim.js`)).status, 200)

    const response = await fetch(`http://127.0.0.1:${port}/api/self-render/${token}`)
    assert.equal(response.status, 200)
    const payload = await response.json() as any
    assert.equal(payload.song.title, '浏览器的歌')
    assert.equal(payload.config.visualizerMode, 'tilt')
    assert.equal(payload.config.lyricData.lines.length, 2)
    assert.deepEqual(payload.styles.map((style: any) => style.mode), ['tilt', 'classic'])
    assert.equal(payload.ui, 'folia-lite')

    const audio = await fetch(`http://127.0.0.1:${port}/api/self-render/${token}/audio`)
    assert.equal(audio.status, 200)
    assert.match(audio.headers.get('content-type') ?? '', /^audio\/mpeg/)
    assert.equal(Buffer.from(await audio.arrayBuffer()).toString(), 'ID3fake-audio')
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/self-render/${'0'.repeat(48)}`)).status, 404)
    const health = await (await fetch(`http://127.0.0.1:${port}/healthz`)).json() as any
    assert.equal(health.ui, 'folia-lite')
  } finally {
    await host.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the real Lite build is vendored and the bridge exposes only lyric-animation and background settings', () => {
  const dir = path.join(process.cwd(), 'assets', 'self-render', 'lite')
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf-8')
  const bridge = fs.readFileSync(path.join(process.cwd(), 'assets', 'self-render', 'lite-bridge.js'), 'utf-8')
  assert.match(html, /Folia-Lite/)
  assert.ok(html.includes('./assets/index-iKSZFMgL.js'), 'uses the original Lite compiled frontend')
  assert.match(bridge, /歌词样式/)
  assert.match(bridge, /背景类型/)
  for (const hidden of ["'封面'", "'AI'", "'歌词'", "'队列'", "'模组'", "'关于'"]) assert.ok(bridge.includes(hidden))
  assert.match(bridge, /__foliaSpectrum/, 'feeds real analyser data into the original visualizers')
  assert.match(bridge, /wordColors|themeCache|folia_lite_active_theme_v1/, 'hydrates the original keyword highlight theme cache')
  assert.match(bridge, /FoliaNative\.control|native\.control/, 'drives real playback through the original native control hook')
  assert.match(bridge, /button\[aria-label="返回"\].*button\[aria-label="HUD 投影"\]/, 'only top chrome buttons are hidden')
  assert.ok(!bridge.includes("querySelectorAll('.lite-chrome-item,.lite-hud-toggle')"), 'the bottom playback bar also has lite-chrome-item and must never be hidden')
})
