/** Optional live read-only smoke: real third-party search → original glass card → real Folia preview frame. */

import fs from 'node:fs'
import path from 'node:path'
import { createMusicClient } from '../src/music'
import { createThemeLookup } from '../src/theme'
import { resolveRuntimePaths, type Config } from '../src/config'
import { StateStore } from '../src/core/store'
import { ShareMusicBotService, type BotSessionLike } from '../src/service'
import { FoliaSingleFramePreviewRenderer } from '../src/render/preview-renderer'
import { createModRegistry } from '../src/mods'
import { renderCandidateListCard } from '../src/card'

const outRoot = path.resolve('test-output/live-preview')
fs.mkdirSync(outRoot, { recursive: true })
const config: Config = {
  dataDir: outRoot,
  music: { ncmBaseUrl: 'http://localhost:3000', timeoutMs: 20000, maxResults: 5, maxRetries: 2, retryDelayMs: 600 },
  theme: { enabled: true, cloudBaseUrl: 'https://api.folia-ce.cn', preferMode: 'dark', keywordColoring: true, timeoutMs: 8000 },
  mods: { directory: '', autoWatch: false },
  render: { runtimeDir: '', browserPath: '', ffmpegPath: 'ffmpeg', style: 'tilt', width: 1280, height: 720, fps: 30, maxConcurrent: 1, backend: 'webgpu', background: 'transparent', preset: 'veryfast', crf: 24, audioBitrateKbps: 128, timeoutMs: 3600000 },
  queue: { capacity: 20, perUserPending: 2, maxAttempts: 2, leaseMs: 30000, pollMs: 400 },
  limits: { dailyPerUser: 3, timezone: 'Asia/Shanghai', ownerBypass: false, adminAuthority: 5 },
  qq: { recallPrevious: true, cardTtlMs: 600000 },
}

async function main() {
  const paths = resolveRuntimePaths(config, process.cwd(), process.cwd())
  fs.rmSync(outRoot, { recursive: true, force: true })
  fs.mkdirSync(outRoot, { recursive: true })
  const registry = createModRegistry({ modsDir: paths.modsDir, autoWatch: false })
  await registry.start()
  let sent = 0
  const session: BotSessionLike = {
    platform: 'qq', selfId: 'bot', channelId: 'private:u', guildId: 'private:u', userId: 'u',
    async send(content: unknown) {
      sent += 1
      const name = `message-${sent}.json`
      fs.writeFileSync(path.join(outRoot, name), JSON.stringify(content, null, 2))
      return [`message-${sent}`]
    },
  }
  const store = new StateStore({ dbPath: ':memory:' })
  const client = createMusicClient({ timeoutMs: config.music.timeoutMs, maxRetries: config.music.maxRetries, retryDelayMs: config.music.retryDelayMs, neteaseBaseUrl: config.music.ncmBaseUrl })
  const themeLookup = createThemeLookup({ enabled: true, baseUrl: config.theme.cloudBaseUrl, timeoutMs: 8000 })
  const preview = new FoliaSingleFramePreviewRenderer({ runtimeDir: paths.runtimeDir, width: 1280, height: 720, backend: config.render.backend, getMods: () => ({}), onWarning: m => console.log('[render warn]', m) })
  const service = new ShareMusicBotService({ store, config, paths, music: client, themeLookup, previewRenderer: preview, candidateCardRenderer: (entries, options) => renderCandidateListCard(entries, options), random: () => 0.35, now: () => Date.now() })
  await service.searchAndOffer(session, '小星星 儿歌')
  let flow = store.getActiveFlow('qq:bot:private:u:u', Date.now())
  if (!flow) throw new Error('no flow after search')
  console.log('searched', flow.id, (flow.payload.results as any[]).map((song: any) => `${song.title}/${song.artists.map((a: any) => a.name).join('/')}`))
  await service.pick(session, flow.id, String(flow.version), '1')
  flow = store.getFlow(flow.id)!
  console.log('after song pick', flow.stage, flow.payload.pending, flow.payload.error ?? '')
  if (flow.stage !== 'style') throw new Error(`song pick did not reach style: ${JSON.stringify(flow.payload.error)}`)
  await service.pick(session, flow.id, String(flow.version), '1')
  flow = store.getFlow(flow.id)!
  console.log('after style pick', flow.stage, flow.stage === 'preview' ? { previewPath: flow.payload.previewPath, timeSec: flow.payload.previewTimeSec, line: flow.payload.previewLineText, theme: flow.payload.themeStatus, themeSource: (flow.payload.themeSnapshot as any)?.source } : flow.payload.error)
  if (flow.stage !== 'preview') throw new Error('style pick did not produce a preview')
  await registry.dispose()
  store.close()
}
main().catch(error => { console.error(error); process.exitCode = 1 })
