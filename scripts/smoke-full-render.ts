/** Manual live proof: real anonymous song → real Folia preview → confirm → child CPU worker → full-song MP4. */

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createMusicClient } from '../src/music'
import { createThemeLookup } from '../src/theme'
import { resolveRuntimePaths, type Config } from '../src/config'
import { StateStore } from '../src/core/store'
import { JobScheduler } from '../src/core/scheduler'
import { ShareMusicBotService, type BotSessionLike } from '../src/service'
import { FoliaSingleFramePreviewRenderer } from '../src/render/preview-renderer'
import { WorkerPoolExecutor } from '../src/render/worker-executor'
import { createModRegistry } from '../src/mods'
import { renderCandidateListCard } from '../src/card'

const argValue = (name: string, fallback: string) => {
  const hit = process.argv.slice(2).find(arg => arg.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const width = Number(argValue('width', '640'))
const height = Number(argValue('height', '360'))
const fps = Number(argValue('fps', '10'))
const backend = argValue('backend', 'webgpu') === 'software' ? 'software' as const : 'webgpu' as const
const keyword = argValue('keyword', '小星星 儿歌')
const outRoot = path.resolve(argValue('out', 'test-output/live-full'))

async function main() {
  fs.rmSync(outRoot, { recursive: true, force: true })
  fs.mkdirSync(outRoot, { recursive: true })
  const config: Config = {
    dataDir: outRoot,
    music: { ncmBaseUrl: 'http://localhost:3000', timeoutMs: 20000, maxResults: 5, maxRetries: 2, retryDelayMs: 600 },
    theme: { enabled: true, cloudBaseUrl: 'https://api.folia-ce.cn', preferMode: 'dark', keywordColoring: true, timeoutMs: 8000 },
    mods: { directory: '', autoWatch: false },
    render: { runtimeDir: '', browserPath: '', ffmpegPath: 'ffmpeg', style: 'tilt', width, height, fps, maxConcurrent: 1, backend, background: 'transparent', preset: 'ultrafast', crf: 28, audioBitrateKbps: 96, timeoutMs: 1200000 },
    queue: { capacity: 20, perUserPending: 2, maxAttempts: 1, leaseMs: 30000, pollMs: 200 },
  limits: { dailyPerUser: 3, timezone: 'Asia/Shanghai', ownerBypass: false, adminAuthority: 5 },
    qq: { recallPrevious: true, cardTtlMs: 600000 },
  }
  const paths = resolveRuntimePaths(config, process.cwd(), process.cwd())
  const registry = createModRegistry({ modsDir: paths.modsDir, autoWatch: false })
  await registry.start()
  const store = new StateStore({ dbPath: ':memory:' })
  const client = createMusicClient({ timeoutMs: config.music.timeoutMs, maxRetries: config.music.maxRetries, retryDelayMs: config.music.retryDelayMs, neteaseBaseUrl: config.music.ncmBaseUrl })
  const themeLookup = createThemeLookup({ enabled: true, baseUrl: config.theme.cloudBaseUrl, timeoutMs: 8000 })
  const preview = new FoliaSingleFramePreviewRenderer({ runtimeDir: paths.runtimeDir, width, height, backend, getMods: () => ({}), onWarning: m => console.log('[render warn]', m) })
  let sent = 0
  const messages: string[] = []
  const session: BotSessionLike = {
    platform: 'qq', selfId: 'bot', channelId: 'private:u', guildId: 'private:u', userId: 'u',
    async send(content: unknown) {
      sent += 1
      const text = JSON.stringify(content)
      messages.push(text)
      fs.writeFileSync(path.join(outRoot, `message-${sent}.json`), JSON.stringify(content, null, 2))
      return [`message-${sent}`]
    },
  }
  let scheduler: JobScheduler
  const executor = new WorkerPoolExecutor({ config, paths, onLog: m => console.log('[worker stderr]', m.slice(0, 500)) })
  const service = new ShareMusicBotService({
    store, config, paths, music: client, themeLookup, previewRenderer: preview, random: () => 0.35, now: () => Date.now(),
    candidateCardRenderer: (entries, options) => renderCandidateListCard(entries, options),
    wakeScheduler: () => scheduler.wakeUp(),
  })
  scheduler = new JobScheduler({
    store, executor, maxConcurrent: 1, leaseMs: config.queue.leaseMs, pollMs: 200, jobTimeoutMs: config.render.timeoutMs,
    maxAttempts: 1, onReady: async job => {
      console.log('READY', JSON.stringify({ id: job.id, resultPath: job.resultPath, bytes: job.payload.sizeBytes, frames: job.payload.frameCount, durationSec: job.payload.durationSec, encodeElapsedMs: job.payload.encodeElapsedMs }))
      store.markJobDelivered(job.id, Date.now())
    }, onError: (error, job) => console.log('JOB ERROR', job?.id, error instanceof Error ? error.message : String(error)),
  })
  scheduler.start()
  try {
    await service.searchAndOffer(session, keyword)
    let flow = store.getActiveFlow('qq:bot:private:u:u', Date.now())
    if (!flow) throw new Error('no flow')
    console.log('song', JSON.stringify((flow.payload.results as any[])[0]))
    await service.pick(session, flow.id, String(flow.version), '1')
    flow = store.getFlow(flow.id)!
    if (flow.stage !== 'style') throw new Error(`song pick failed: ${String(flow.payload.error)}\n${messages.at(-1)}`)
    await service.pick(session, flow.id, String(flow.version), '1')
    flow = store.getFlow(flow.id)!
    if (flow.stage !== 'preview') throw new Error(`preview failed: ${String(flow.payload.error)}\n${messages.at(-1)}`)
    console.log('PREVIEW', JSON.stringify({ path: flow.payload.previewPath, timeSec: flow.payload.previewTimeSec, line: flow.payload.previewLineText, theme: flow.payload.themeStatus }))
    await service.confirm(session, flow.id, String(flow.version))
    const job = store.getJobByFlow(flow.id)
    if (!job) throw new Error(`confirm failed: ${messages.at(-1)}`)
    console.log('QUEUED', job.id, 'usage', store.getQuotaUsage(job.userKey, 3, Date.now(), 'Asia/Shanghai'))
    const started = Date.now()
    let lastBucket = -1
    let lastStatus = ''
    while (Date.now() - started < 20 * 60_000) {
      const current = store.getJob(job.id)!
      if (current.status !== lastStatus || Math.floor(current.progress / 5) !== lastBucket) {
        lastStatus = current.status
        lastBucket = Math.floor(current.progress / 5)
        console.log('PROGRESS', current.status, current.stage, current.progress, `${Math.round((Date.now() - started) / 1000)}s`, current.error ?? '')
      }
      if (['ready', 'delivered'].includes(current.status)) {
        const stat = fs.statSync(current.resultPath!)
        console.log('RESULT', JSON.stringify({ path: current.resultPath, bytes: stat.size, sha256: spawnSync('certutil', ['-hashfile', current.resultPath!, 'SHA256'], { encoding: 'utf8' }).stdout.trim().split(/\r?\n/).filter((line: string) => /^[0-9a-f ]+$/i.test(line.trim())).join('').replace(/\s/g, ''), wallMs: Date.now() - started, usage: store.getQuotaUsage(job.userKey, 3, Date.now(), 'Asia/Shanghai') }))
        break
      }
      if (current.status === 'failed') throw new Error(`job failed: ${current.error}`)
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
    fs.writeFileSync(path.join(outRoot, 'messages.json'), JSON.stringify(messages, null, 2))
  } finally {
    await scheduler.stop()
    await executor.dispose()
    await registry.dispose()
    store.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
