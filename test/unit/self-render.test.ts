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

test('public self-render host serves one-song lyrics/styles, audio redirect, and the Lite-style page', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-self-host-'))
  const port = await freePort()
  const store = new SelfRenderShareStore(dir, 600_000)
  const host = await startSelfRenderHost({
    publicUrl: `http://127.0.0.1:${port}`, host: '127.0.0.1', port,
    runtimeDir: path.join(process.cwd(), 'vendor', 'folia-runtime', 'dist'),
    pageDir: path.join(process.cwd(), 'assets', 'self-render'),
    shares: store,
    resolveAudio: async () => ({ url: 'https://cdn.example.test/song.mp3?token=abc' }),
  })
  try {
    const link = host.createLink(sampleShare())
    const token = link.split('/').pop()!
    assert.equal(link, `http://127.0.0.1:${port}/s/${token}`)
    const page = await fetch(link)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /Folia Lite/)
    assert.ok(html.includes(token), 'page embeds its unguessable share token')
    assert.ok(html.includes('/assets/modExport-'), 'page boots the real vendored Folia runtime')

    const response = await fetch(`http://127.0.0.1:${port}/api/self-render/${token}`)
    assert.equal(response.status, 200)
    const payload = await response.json() as any
    assert.equal(payload.song.title, '浏览器的歌')
    assert.equal(payload.config.visualizerMode, 'tilt')
    assert.equal(payload.config.lyricData.lines.length, 2)
    assert.deepEqual(payload.styles.map((style: any) => style.mode), ['tilt', 'classic'])
    assert.deepEqual(payload.backgrounds, ['obsidian', 'ocean', 'sunset', 'forest', 'paper'])

    const audio = await fetch(`http://127.0.0.1:${port}/api/self-render/${token}/audio`, { redirect: 'manual' })
    assert.equal(audio.status, 302)
    assert.equal(audio.headers.get('location'), 'https://cdn.example.test/song.mp3?token=abc')
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/self-render/${'0'.repeat(48)}`)).status, 404)
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200)
  } finally {
    await host.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Lite-style control panel only exposes style and background controls', () => {
  const html = fs.readFileSync(path.join(process.cwd(), 'assets', 'self-render', 'index.html'), 'utf-8')
  const script = fs.readFileSync(path.join(process.cwd(), 'assets', 'self-render', 'app.js'), 'utf-8')
  assert.match(html, /id="sr-fab"/)
  assert.match(html, /这里只开放样式与背景/)
  assert.match(html, /id="sr-styles"/)
  assert.match(html, /id="sr-backgrounds"/)
  assert.ok(!html.includes('id="sr-settings"'), 'no general settings tab is wired in')
  assert.match(script, /pointerdown/)
  assert.match(script, /sr-ui-visible/)
  assert.ok(script.includes("$('sr-styles')") && script.includes("$('sr-backgrounds')"))
  assert.ok(!/id="sr-[^"]*(volume|font|animation|account|playlist|lyric)/i.test(html), 'no other Lite settings surfaces are wired in')
})
