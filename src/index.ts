/** Koishi plugin entry: config, commands, persistent render queue and delivery binding. */

import fs from 'node:fs'
import path from 'node:path'
import { Context, h } from 'koishi'
import { Config as ConfigSchema, resolvePluginRoot, resolveRuntimePaths, type Config } from './config'
import { StateStore } from './core/store'
import { KoishiStatePersistence } from './core/koishi-persistence'
import { JobScheduler } from './core/scheduler'
import { buildGenerationFailureNotice } from './core/failure-notice'
import { scopeKeyOf } from './core/selection'
import { afterImmediateConfirmation, capturePassiveReply, clonePassiveReply, passiveReplyUsable, revivePassiveReply, type PassiveReplySession } from './delivery/passive'
import { createMusicClient } from './music'
import { startEmbeddedNeteaseBackend, type EmbeddedNeteaseBackend } from './music/embedded-backend'
import { startSelfRenderHost, type SelfRenderHost } from './self-render/host'
import { SelfRenderShareStore } from './self-render/share'
import { createThemeLookup, type ThemeSnapshot } from './theme'
import { createModRegistry, type ModRegistry, type ModRecord } from './mods'
import { WorkerPoolExecutor } from './render/worker-executor'
import { ContentAddressedExecutor } from './render/cached-executor'
import { FoliaSingleFramePreviewRenderer } from './render/preview-renderer'
import { ModSamplePreviewCache } from './render/sample-preview'
import { transcodeForQq } from './render/transcode'
import { deliverMedia } from './delivery/koishi'
import { describeDeliveryError } from './delivery/diagnose'
import { inlineLocalMediaForQqAdapter } from './delivery/adapter-source'
import { probeDurationSeconds, probeBinaryPath } from './render/media'
import { closeSharedCardBrowser, renderCandidateListCard } from './card'
import { NeteaseAdminAuth } from './music/netease-auth'
import { ShareMusicBotService, BUILTIN_STYLES, type BotSessionLike, type ServiceLogger, type StyleOption } from './service'
import type { JobRecord } from './core/types'

export { Config } from './config'
export const name = 'sharemusic-folia'
export const inject = ['database'] as const
export const usage = `
### ShareMusic × Folia

- \`/sharemusic 歌名\`（别名 \`/点歌\`、\`/sm\`）：通过插件内置的网易云后端搜索；唯一音乐平台为网易云。
- 搜索结果的原始候选列表由原版 ShareMusic 列表卡展示；下方 Markdown 表只列序号和「渲染视频」「直接播放」。按钮是 A 方案：**点选只填入指令，需要你再发送**；成功后撤回上一张机器人卡。
- 选择歌曲后会发原版 ShareMusic 液态玻璃唱片图；选择样式后发真实 Folia 单帧预览。纯音乐直接拒绝。
- 已接入内置运行时注册的全部可渲染样式与本地模组样式；选样式/看预览时可点「返回上一步」回到上一级，不扣次。
- 预览不计次；确认生成时才扣一次，失败自动退回；全曲成片成功才留账。
- \`/smprogress\`（别名 \`/进度\`）只在手动查询时回复百分比，不主动刷屏。
- 模组放到数据目录的 \`mods/\`（目录或 ZIP），自动扫描；渲染在独立 CPU Worker 中完成。
- 管理员（仅 Koishi 主人，群内也可）：\`/smadmin login\` 发本机音乐服务扫码登录二维码（群内所有人可见，请本人立即扫码）；\`/smadmin status\` 查状态；\`/smadmin logout\` 清除登录 Cookie。
`

function mergeStyles(records: readonly ModRecord[]): StyleOption[] {
  const result: StyleOption[] = []
  for (const record of records) {
    if (record.status !== 'loaded') continue
    for (const mode of record.modes ?? []) {
      if (!mode.startsWith('mod:')) continue
      const id = mode.split(':')[2] ?? ''
      if (!(record.visualizerIds ?? []).includes(id)) continue
      result.push({
        mode,
        label: `${record.name} · ${id}`,
        origin: 'mod',
        modId: record.id,
        description: record.description ?? undefined,
      })
    }
  }
  return result
}

function modSources(records: readonly ModRecord[]): Record<string, string> {
  const sources: Record<string, string> = {}
  for (const record of records) {
    if (record.status === 'loaded' && record.dirPath && record.clientRelative) sources[record.id] = record.dirPath
  }
  return sources
}

function isOwner(ctx: Context, userId: string | undefined): boolean {
  if (!userId) return false
  const root = ctx as unknown as { config?: { owner?: string | string[] }; root?: { config?: { owner?: string | string[] } } }
  const owner = root.config?.owner ?? root.root?.config?.owner
  if (Array.isArray(owner)) return owner.map(String).includes(userId)
  if (typeof owner === 'string') return owner.split(/[,\s]+/).includes(userId)
  return false
}

/** Koishi exposes the persisted user.authority on the command session (or under session.user). */
export function sessionAuthority(session: unknown): number {
  const value = session as { authority?: unknown; user?: { authority?: unknown } } | undefined
  const raw = value?.user?.authority ?? value?.authority
  const authority = Number(raw)
  return Number.isFinite(authority) ? authority : 0
}

/** QR login is for configured owners and Koishi users at/above the configured authority level. */
export function isAdminSession(ctx: Context, session: unknown, minAuthority: number): boolean {
  const userId = (session as { userId?: string } | undefined)?.userId
  return isOwner(ctx, userId) || sessionAuthority(session) >= minAuthority
}

function friendlyFilename(job: JobRecord): string {
  const song = job.payload.song as { title?: string; artists?: Array<{ name?: string }> } | undefined
  const raw = [song?.artists?.map(artist => artist.name).filter(Boolean).join('、'), song?.title].filter(Boolean).join(' - ') || 'sharemusic-folia'
  const stem = raw.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 90) || 'sharemusic-folia'
  return `${stem}.mp4`
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const logger = ctx.logger('sharemusic-folia')
  const pluginRoot = resolvePluginRoot(__dirname)
  const paths = resolveRuntimePaths(config, ctx.baseDir || process.cwd(), pluginRoot)
  for (const dir of [paths.dataDir, paths.sqliteDir, paths.modsDir, paths.artifactsDir, paths.cardsDir, paths.coversDir, paths.tempDir]) {
    fs.mkdirSync(dir, { recursive: true })
  }

  // Durable state is stored through Koishi's configured ctx.database. The synchronous scheduling
  // engine keeps an in-memory working copy; a one-time import upgrades the legacy plugin SQLite file.
  const store = new StateStore({ dbPath: ':memory:' })
  const persistence = new KoishiStatePersistence(ctx, store, logger)
  const persistenceSource = await persistence.load(paths.databasePath)
  persistence.attach()
  logger.info('存储后端：Koishi ctx.database（%s）', persistenceSource)
  const registry: ModRegistry = createModRegistry({
    modsDir: paths.modsDir,
    cacheDir: path.join(paths.modsDir, '.extracted'),
    autoWatch: config.mods.autoWatch,
    hostVersion: '0.8.3',
    logger,
    onChange: (snapshot) => {
      logger.info(`模组扫描更新：可用 ${snapshot.records.filter(record => record.status === 'loaded').length}，错误 ${snapshot.counts.errors}，样式 ${snapshot.visualizerModes.length}`)
    },
  })
  try {
    await registry.start()
  } catch (error) {
    logger.warn('模组初始扫描失败，仍可渲染内置样式：%s', error instanceof Error ? error.message : String(error))
  }

  // The enhanced NetEase API is now part of the plugin. It listens only on loopback and is the
  // single music backend used by the service, login flow, and render workers.
  let embeddedNetease: EmbeddedNeteaseBackend | undefined
  if (config.music.embedded !== false) {
    embeddedNetease = await startEmbeddedNeteaseBackend({ port: config.music.backendPort })
    config = {
      ...config,
      music: { ...config.music, ncmBaseUrl: embeddedNetease.baseUrl, backendPort: embeddedNetease.port },
    }
    logger.info('内置网易云后端已启动：%s', embeddedNetease.baseUrl)
  }

  const neteaseAuth = new NeteaseAdminAuth({
    baseUrl: config.music.ncmBaseUrl,
    filePath: path.join(paths.dataDir, 'auth', 'netease.json'),
    onWarning: message => logger.warn(message),
  })
  const music = createMusicClient({
    timeoutMs: config.music.timeoutMs,
    maxRetries: config.music.maxRetries,
    retryDelayMs: config.music.retryDelayMs,
    neteaseBaseUrl: config.music.ncmBaseUrl,
    getNeteaseCookie: () => neteaseAuth.getCookie(),
  })
  const themeLookup = createThemeLookup({
    enabled: config.theme.enabled,
    baseUrl: config.theme.cloudBaseUrl,
    timeoutMs: config.theme.timeoutMs,
  })
  let selfRenderHost: SelfRenderHost | undefined
  if (config.selfRender?.enabled) {
    const publicUrl = String(config.selfRender.publicUrl ?? '').trim()
    if (!publicUrl) throw new Error('已开启公网自助渲染，但未填写 selfRender.publicUrl（用户可访问的公网地址）。')
    try {
      const parsed = new URL(publicUrl)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol')
    } catch {
      throw new Error('selfRender.publicUrl 必须是有效的 http(s) 公网地址，例如 https://music.example.com')
    }
    const shares = new SelfRenderShareStore(path.join(paths.dataDir, 'self-render'), config.selfRender.linkTtlMs)
    selfRenderHost = await startSelfRenderHost({
      publicUrl,
      host: config.selfRender.host || '0.0.0.0',
      port: config.selfRender.port,
      runtimeDir: paths.runtimeDir,
      pageDir: path.join(pluginRoot, 'assets', 'self-render'),
      shares,
      resolveAudio: song => music.resolveAudio(song, { timeoutMs: config.music.timeoutMs }),
      getLiteMods: () => registry.getSnapshot().records
        .filter(record => record.status === 'loaded' && Boolean(record.dirPath) && Boolean(record.clientRelative))
        .map(record => ({
          id: record.id,
          name: record.name,
          version: record.version,
          author: record.author,
          description: record.description,
          clientRelative: record.clientRelative!,
          dirPath: record.dirPath!,
          hasMain: Boolean(record.manifest?.main),
        })),
      log: message => logger.info(message),
    })
    logger.info('公网自助渲染已启动：监听 %s:%s，公网地址 %s', config.selfRender.host, config.selfRender.port, selfRenderHost.baseUrl)
  }
  const previewRenderer = new FoliaSingleFramePreviewRenderer({
    runtimeDir: paths.runtimeDir,
    browserPath: config.render.browserPath || undefined,
    width: config.render.width,
    height: config.render.height,
    backend: config.render.backend,
    background: config.render.background,
    getMods: () => modSources(registry.getSnapshot().records),
    onWarning: (message) => logger.debug(message),
  })
  const samplePreviews = new ModSamplePreviewCache(config, paths, registry, message => logger.info(message))
  // Builtin example frames are bundled PNGs. A local mod renders its fixed demo frame only on the
  // first startup for that version/content digest; later startups and real song previews read cache.
  void samplePreviews.warmUp().catch(error => logger.warn('模组示例预览预热失败：%s', error instanceof Error ? error.message : String(error)))
  const executor = new WorkerPoolExecutor({
    config,
    paths,
    onLog: (message) => logger.debug(message.slice(0, 800)),
  })
  const cachedExecutor = new ContentAddressedExecutor(executor, config, paths)

  let scheduler: JobScheduler | undefined
  let disposed = false
  const delivering = new Set<string>()
  /** Freshest inbound QQ message per scope. Used only to renew the passive reply window for old ready jobs. */
  const freshPassiveReplies = new Map<string, PassiveReplySession>()

  const rememberPassiveReply = (session: unknown): PassiveReplySession | null => {
    const captured = capturePassiveReply(session)
    if (!captured) return null
    // The handler for this inbound command may already have used msg_seq=1 for its own reply.
    // Reserve that sequence so asynchronous task messages continue at 2, 3, ...
    const reserved = afterImmediateConfirmation(session, captured)
    if (!reserved) return null
    const scope = scopeKeyOf({ platform: reserved.platform, selfId: reserved.selfId, channelId: reserved.channelId, userId: reserved.userId })
    freshPassiveReplies.set(scope, reserved)
    for (const job of store.listJobsByStatus('ready', 500)) {
      if (job.scopeKey !== scope) continue
      try { store.updateJobPayload(job.id, { passiveReply: clonePassiveReply(reserved) }, Date.now()) } catch (error) {
        logger.debug('写入被动回复上下文失败：任务 %s：%s', job.id, describeDeliveryError(error))
      }
    }
    return reserved
  }

  const passiveReplyForJob = (job: JobRecord): PassiveReplySession | null => {
    const stored = job.payload.passiveReply
    if (passiveReplyUsable(stored)) return clonePassiveReply(stored)
    const fresh = freshPassiveReplies.get(job.scopeKey)
    if (passiveReplyUsable(fresh)) {
      const copy = clonePassiveReply(fresh)
      try { store.updateJobPayload(job.id, { passiveReply: copy }, Date.now()) } catch { /* timer will retry with the in-memory copy */ }
      return copy
    }
    return null
  }

  const persistPassiveSeq = (jobId: string, reply: PassiveReplySession): void => {
    try { store.updateJobPayload(jobId, { passiveReply: clonePassiveReply(reply) }, Date.now()) } catch (error) {
      logger.debug('保存被动消息序号失败：任务 %s：%s', jobId, describeDeliveryError(error))
    }
  }

  /** Every asynchronous outbound message goes through QQ's msg_id passive-reply path; never proactive. */
  const sendReply = async (bot: any, job: JobRecord, reply: PassiveReplySession, element: h | string): Promise<any> => {
    const carrier = revivePassiveReply(bot, reply)
    try {
      return await bot.sendMessage(job.channelId, element, undefined, { session: carrier })
    } finally {
      // The encoder mutates carrier.seq before each network attempt (success or failure).
      if (Number.isFinite(Number(carrier.seq))) reply.seq = Math.max(reply.seq, Number(carrier.seq))
      persistPassiveSeq(job.id, reply)
    }
  }

  const deliverReady = async (job: JobRecord): Promise<void> => {
    if (disposed || delivering.has(job.id) || job.status !== 'ready' || !job.resultPath) return
    delivering.add(job.id)
    const finalizeMissingArtifact = async (reason: string): Promise<void> => {
      const wasSettled = job.billingState === 'settled' && job.charged
      const ended = store.invalidateReadyArtifact(job.id, reason, Date.now(), config.limits.timezone)
      logger.warn('任务 %s 的成片文件已不存在，停止交付重试并结案（%s；计费=%s）。%s', job.id, reason, ended.billingState, wasSettled ? '已自动退回1次。' : '本次没有重复退款。')
      pendingFailureNotices.set(job.id, `任务 ${job.id.slice(-8)} 的成片文件已不存在（可能已被清理或判定为失效试听），已停止重试${wasSettled ? '并退回 1 次' : ''}。请重新点歌生成视频。`)
      await flushFailureNotices()
    }
    try {
      if (!fs.existsSync(job.resultPath)) {
        await finalizeMissingArtifact('成片文件不存在，无法交付')
        return
      }
      const bot = ctx.bots.find(candidate => candidate.platform === job.platform && (!job.selfId || candidate.selfId === job.selfId))
      if (!bot) throw new Error(`找不到对应机器人 ${job.platform}/${job.selfId}，成片仍在等待交付`)
      const passiveReply = passiveReplyForJob(job)
      if (!passiveReply) {
        logger.debug('任务 %s 的成片已就绪，等待用户在本群发送一条消息以更新被动回复凭据', job.id)
        return
      }
      const bytes = fs.statSync(job.resultPath).size
      const filename = friendlyFilename(job)
      const trialSeconds = Math.max(0, Number(job.payload.trialSeconds) || 0)
      const range = job.payload.renderRange as { startSec?: unknown; endSec?: unknown } | null | undefined
      const rangeMs = Number(range?.endSec) > Number(range?.startSec) ? (Number(range?.endSec) - Number(range?.startSec)) * 1000 : 0
      const expectedMs = trialSeconds > 0 ? trialSeconds * 1000 : rangeMs > 0 ? rangeMs : Number((job.payload.song as { durationMs?: unknown } | undefined)?.durationMs)
      if (Number.isFinite(expectedMs) && expectedMs > 0) {
        let actualSec: number | undefined
        try {
          actualSec = await probeDurationSeconds(job.resultPath, probeBinaryPath(config.render.ffmpegPath || 'ffmpeg'))
        } catch (error) {
          logger.debug('交付前 ffprobe 时长校验跳过：%s', describeDeliveryError(error))
        }
        if (actualSec !== undefined && actualSec * 1000 + Math.max(3000, expectedMs * 0.05) < expectedMs) {
          const reason = `成片仅 ${actualSec.toFixed(1)} 秒，歌曲完整时长约 ${(expectedMs / 1000).toFixed(1)} 秒；疑似试听片段/截断音频，拒绝交付并退款`
          store.invalidateReadyArtifact(job.id, reason, Date.now(), config.limits.timezone)
          const renderKey = typeof job.payload.renderKey === 'string' ? job.payload.renderKey : ''
          if (renderKey) {
            try { fs.rmSync(path.join(paths.artifactsDir, 'cache', `${renderKey}.mp4`), { force: true }) } catch { /* cache cleanup best effort */ }
          }
          logger.warn('任务 %s 未交付并自动退款：%s。请管理员检查 /smadmin status，清理后的 Cookie 生效后重新生成。', job.id, reason)
          pendingFailureNotices.set(job.id, `任务 ${job.id.slice(-8)} 的成片经校验只有 ${actualSec.toFixed(1)} 秒，而歌曲完整时长约 ${(expectedMs / 1000).toFixed(1)} 秒，疑似音源试听片段，已拒绝交付并自动退回 1 次。请管理员确认本机音乐服务登录态后重新点歌生成完整视频。`)
          await flushFailureNotices()
          return
        }
      }
      let sentAs: 'video' | 'file' | undefined
      const result = await deliverMedia({
        src: job.resultPath,
        bytes,
        filename,
        send: async (element, plan) => {
          sentAs = plan.action
          const adapterElement = inlineLocalMediaForQqAdapter(element, filename)
          try {
            return await sendReply(bot, job, passiveReply, adapterElement)
          } catch (videoError) {
            // Some QQ bot accounts/grants reject file_type=2 video messages but still accept the identical MP4 as file_type=4.
            // Only this best-effort fallback is added after an actual adapter error; the normal path stays h('video').
            if (plan.action !== 'video') throw videoError
            logger.warn('视频消息发送失败，尝试以显式 MP4 文件（file_type=4）回退：%s', describeDeliveryError(videoError))
            try {
              const fallbackElement = inlineLocalMediaForQqAdapter(h('file', { src: job.resultPath, filename }), filename)
              const fallbackResult = await sendReply(bot, job, passiveReply, fallbackElement)
              sentAs = 'file'
              return fallbackResult
            } catch (fileError) {
              throw new Error(`QQ 视频发送失败：${describeDeliveryError(videoError)}；MP4 文件回退也失败：${describeDeliveryError(fileError)}`, { cause: fileError })
            }
          }
        },
        transcode: request => transcodeForQq(request, config.render.ffmpegPath || 'ffmpeg'),
        maxTranscodeAttempts: 2,
      })
      if (Array.isArray(result.sent) && result.sent.length === 0) {
        throw new Error('QQ adapter 未返回消息 ID；不把空回执误记为已交付')
      }
      if (result.transcodes > 0 && result.src !== job.resultPath) {
        // Remember the smaller, QQ-deliverable rendition for future RenderKey cache hits.
        const renderKey = typeof job.payload.renderKey === 'string' ? job.payload.renderKey : ''
        if (renderKey) {
          try {
            const cachePath = path.join(paths.artifactsDir, 'cache', `${renderKey}.mp4`)
            const cacheTmp = `${cachePath}.delivery-${process.pid}-${Date.now()}.tmp`
            fs.copyFileSync(result.src, cacheTmp)
            fs.renameSync(cacheTmp, cachePath)
          } catch (error) {
            logger.debug('压缩成片写回缓存失败（不影响本次交付）：%s', describeDeliveryError(error))
          }
        }
        try { fs.rmSync(result.src, { force: true }) } catch { /* temp cleanup is best effort */ }
      }
      store.markJobDelivered(job.id, Date.now())
      logger.info('已交付%s Folia 视频：任务 %s（%s 字节，%s）', trialSeconds > 0 ? `${trialSeconds} 秒试渲染` : rangeMs > 0 ? `时间轴 ${Math.round(rangeMs / 1000)} 秒` : '全曲', job.id, bytes, sentAs === 'video' ? '视频消息' : sentAs === 'file' ? 'MP4 文件消息' : '富媒体消息')
    } catch (error) {
      // The file may vanish during probe/upload (manual cleanup, disk issue). Retrying forever cannot succeed.
      if (job.resultPath && !fs.existsSync(job.resultPath)) {
        await finalizeMissingArtifact('成片文件在交付过程中丢失')
        return
      }
      throw error
    } finally {
      delivering.delete(job.id)
    }
  }

  // Terminal failures are user-visible. Keep the notice pending until a send succeeds;
  // keyed by job id so scheduler retries/overlapping flushes cannot spam the channel.
  const pendingFailureNotices = new Map<string, string>()
  const failureNoticesInFlight = new Set<string>()
  const flushFailureNotices = async (): Promise<void> => {
    for (const [jobId, text] of [...pendingFailureNotices]) {
      if (failureNoticesInFlight.has(jobId)) continue
      const job = store.getJob(jobId)
      if (!job) {
        pendingFailureNotices.delete(jobId)
        continue
      }
      const bot = ctx.bots.find(candidate => candidate.platform === job.platform && (!job.selfId || candidate.selfId === job.selfId))
      if (!bot) continue
      const reply = passiveReplyForJob(job)
      if (!reply) continue
      failureNoticesInFlight.add(jobId)
      try {
        await sendReply(bot, job, reply, text)
        pendingFailureNotices.delete(jobId)
        logger.info('已发送任务通知：任务 %s', jobId)
      } catch (error) {
        logger.warn('渲染失败通知发送失败，将重试：任务 %s：%s', jobId, describeDeliveryError(error))
      } finally {
        failureNoticesInFlight.delete(jobId)
      }
    }
  }
  const notifyTerminalFailure = async (job: JobRecord, error: unknown): Promise<void> => {
    pendingFailureNotices.set(job.id, buildGenerationFailureNotice(job, error))
    await flushFailureNotices()
  }

  scheduler = new JobScheduler({
    store,
    executor: cachedExecutor,
    maxConcurrent: config.render.maxConcurrent,
    leaseMs: config.queue.leaseMs,
    pollMs: config.queue.pollMs,
    jobTimeoutMs: config.render.timeoutMs,
    maxAttempts: config.queue.maxAttempts,
    defaultTimezone: config.limits.timezone,
    onReady: async (job) => {
      try { await deliverReady(job) } catch (error) {
        // Artifact is complete and charged; keep status ready and retry delivery without rerendering.
        logger.warn('成片交付失败，将稍后只重试发送：%s', describeDeliveryError(error))
      }
    },
    onError: (error, job) => {
      if (job) logger.warn('渲染任务 %s 出错：%s', job.id, error instanceof Error ? error.message : String(error))
      else logger.debug('调度器：%s', error instanceof Error ? error.message : String(error))
    },
    onFailed: notifyTerminalFailure,
  })

  const serviceLogger: ServiceLogger = {
    info: message => logger.info(message),
    warn: (message, error) => logger.warn('%s %s', message, error instanceof Error ? error.message : error ?? ''),
    debug: message => logger.debug(message),
  }
  const service = new ShareMusicBotService({
    store, config, paths, music, themeLookup, previewRenderer, samplePreviews,
    candidateCardRenderer: (entries, options) => renderCandidateListCard({
      songs: entries,
      keyword: options?.keyword,
      platform: options?.platform,
      page: 1,
    }, { executablePath: options?.executablePath, signal: options?.signal }),
    getStyles: () => mergeStyles(registry.getSnapshot().records),
    getModSources: () => modSources(registry.getSnapshot().records),
    getModFingerprint: () => Object.fromEntries(registry.getSnapshot().records
      .filter(record => record.status === 'loaded' && record.digest)
      .map(record => [record.id, `${record.version ?? ''}:${record.digest}`])),
    wakeScheduler: () => scheduler?.wakeUp(),
    createSelfRenderLink: selfRenderHost ? input => selfRenderHost!.createLink(input) : undefined,
    logger: serviceLogger,
    userIsOwner: session => isOwner(ctx, session.userId) || sessionAuthority(session) >= config.limits.adminAuthority,
  })

  const retryDelivery = async () => {
    if (disposed) return
    for (const job of store.listJobsByStatus('ready', 20)) {
      try { await deliverReady(job) } catch (error) {
        logger.warn('重试交付任务 %s 失败：%s', job.id, describeDeliveryError(error))
      }
    }
  }
  // Only inbound messages open QQ's passive-reply window. Cache that fresh context so an older
  // ready job (created before this feature, or whose original window expired) can resume delivery.
  ctx.on('message', (session: unknown) => {
    try {
      const fresh = rememberPassiveReply(session)
      if (fresh) logger.debug('已更新被动回复上下文：频道 %s，消息序号基准 %s', fresh.channelId, String(fresh.seq))
    } catch (error) {
      logger.debug('记录被动回复上下文失败：%s', describeDeliveryError(error))
    }
  })
  scheduler.start()
  const deliveryTimer = setInterval(() => { void retryDelivery(); void flushFailureNotices() }, 15000)
  deliveryTimer.unref?.()
  void retryDelivery()
  void flushFailureNotices()

  const asSession = (session: unknown) => session as BotSessionLike
  ctx.command('sharemusic <keyword:text>', 'ShareMusic 点歌 / 生成真实 Folia 全曲歌词视频')
    .alias('点歌').alias('sm')
    .action(async ({ session }, keyword) => {
      if (!session) return
      await service.searchAndOffer(asSession(session), String(keyword ?? ''))
    })
  ctx.command('smpick <flowId:string> <version:string> <option:string>', '选择卡片操作（由按钮填入，请直接发送）')
    .action(async ({ session }, flowId, version, option) => {
      if (!session) return
      await service.pick(asSession(session), String(flowId ?? ''), String(version ?? ''), String(option ?? ''))
    })
  ctx.command('smconfirm <flowId:string> <version:string>', '确认全曲 Folia 视频生成（由预览卡按钮填入）')
    .action(async ({ session }, flowId, version) => {
      if (!session) return
      await service.confirm(asSession(session), String(flowId ?? ''), String(version ?? ''))
    })
  ctx.command('smtrial <flowId:string> <version:string>', '免费试渲染前5秒 Folia 视频（不消耗次数）')
    .action(async ({ session }, flowId, version) => {
      if (!session) return
      await service.trial(asSession(session), String(flowId ?? ''), String(version ?? ''))
    })
  ctx.command('smrange <flowId:string> <version:string> <range:string>', '按时间轴渲染所选区间（由预览面板按钮填入后修改）')
    .action(async ({ session }, flowId, version, range) => {
      if (!session) return
      await service.range(asSession(session), String(flowId ?? ''), String(version ?? ''), String(range ?? ''))
    })
  ctx.command('smplay <flowId:string> <version:string> <option:string>', '直接匿名点歌（由搜索表格按钮填入，不占视频次数）')
    .action(async ({ session }, flowId, version, option) => {
      if (!session) return
      await service.playDirect(asSession(session), String(flowId ?? ''), String(version ?? ''), String(option ?? ''))
    })
  ctx.command('smdownload <flowId:string> <version:string> <option:string>', '打开下载音质选择卡（以文件发送，不占视频次数）')
    .action(async ({ session }, flowId, version, option) => {
      if (!session) return
      await service.openDownload(asSession(session), String(flowId ?? ''), String(version ?? ''), String(option ?? ''))
    })
  ctx.command('smget <flowId:string> <version:string> <option:string> <quality:string>', '按所选音质下载歌曲文件（由音质卡按钮填入，不占视频次数）')
    .action(async ({ session }, flowId, version, option, quality) => {
      if (!session) return
      await service.downloadAudio(asSession(session), String(flowId ?? ''), String(version ?? ''), String(option ?? ''), String(quality ?? ''))
    })
  ctx.command('smback <flowId:string> <version:string>', '返回上一级选择（由样式表或预览卡的按钮填入）')
    .action(async ({ session }, flowId, version) => {
      if (!session) return
      await service.back(asSession(session), String(flowId ?? ''), String(version ?? ''))
    })
  ctx.command('smstyle <flowId:string> <version:string> <page:string>', '已取消翻页：全部 Folia 样式都在最新卡片中')
    .action(async ({ session }, flowId, version, page) => {
      if (!session) return
      await service.changeStylePage(asSession(session), String(flowId ?? ''), String(version ?? ''), String(page ?? ''))
    })
  ctx.command('smadmin <action:string>', 'ShareMusic 管理员本机音乐服务扫码登录（仅管理员）')
    .action(async ({ session }, actionRaw) => {
      if (!session) return
      const ownerSession = session as unknown as { userId?: string; send(message: h | string): Promise<unknown> }
      if (!isAdminSession(ctx, session, config.limits.adminAuthority)) {
        await ownerSession.send(`需要 Koishi 管理员权限（authority ≥ ${config.limits.adminAuthority}）或位于 owner 名单才能使用 /smadmin；当前 authority=${sessionAuthority(session)}。`)
        return
      }
      const action = String(actionRaw ?? 'help').trim().toLowerCase()
      if (action === 'login' || action === 'qr') {
        try {
          const ticket = await neteaseAuth.beginQrLogin({
            onScanned: async () => { await ownerSession.send('已扫码，请在本机音乐服务绑定的手机客户端上确认登录。') },
            onSuccess: async profile => {
              const name = typeof profile.nickname === 'string' && profile.nickname ? `：${profile.nickname}` : ''
              await ownerSession.send(`本机音乐服务管理员登录成功${name}。Cookie 已保存到插件数据目录，后续搜索、歌词和取码会使用该登录态；Cookie 不会在消息或日志中回显。`)
            },
            onError: async error => {
              await ownerSession.send(`本机音乐服务管理员登录未完成：${error.message}。可重新发送 /smadmin login。`)
            },
          })
          await ownerSession.send('请管理员本人用本机音乐服务绑定的手机客户端扫码。二维码会显示在当前群，其他成员也能看到，请不要代扫或转发；大约 5 分钟内有效。')
          await ownerSession.send(h.image(ticket.qrimg))
        } catch (error) {
          await ownerSession.send(`生成本机音乐服务登录二维码失败：${error instanceof Error ? error.message : String(error)}`)
        }
        return
      }
      if (action === 'status') {
        const status = neteaseAuth.status()
        if (!status.loggedIn) {
          await ownerSession.send('本机音乐服务管理员登录：未登录。发送 /smadmin login 扫码。')
          return
        }
        const nickname = status.profile?.nickname ? ` · ${status.profile.nickname}` : ''
        const saved = status.savedAt ? ` · 保存于 ${new Date(status.savedAt).toLocaleString('zh-CN', { timeZone: config.limits.timezone, hour12: false })}` : ''
        await ownerSession.send(`本机音乐服务管理员登录：已保存登录态${nickname}${saved}。退出请发送 /smadmin logout。`)
        return
      }
      if (action === 'logout') {
        const had = await neteaseAuth.logout()
        await ownerSession.send(had ? '已退出本机音乐服务管理员登录并清除本地 Cookie；未登录状态恢复匿名访问。' : '当前没有保存本机音乐服务管理员登录 Cookie。')
        return
      }
      await ownerSession.send('用法：/smadmin login 扫码登录；/smadmin status 查状态；/smadmin logout 退出。')
    })
  ctx.command('smprogress [jobId:string]', '手动查询当前 Folia 视频生成进度（百分比）')
    .alias('进度')
    .action(async ({ session }, jobId) => {
      if (!session) return
      // A fresh /进度 message renews QQ's passive-reply window. Old ready jobs without a stored
      // msg_id snapshot can now be delivered as a reply to this command (within seconds).
      rememberPassiveReply(session)
      await service.progress(asSession(session), jobId ? String(jobId) : undefined)
      void retryDelivery()
    })

  ctx.on('dispose', async () => {
    disposed = true
    clearInterval(deliveryTimer)
    await scheduler?.stop().catch(() => undefined)
    await executor.dispose().catch(() => undefined)
    await selfRenderHost?.close().catch(() => undefined)
    await embeddedNetease?.close().catch(() => undefined)
    neteaseAuth.dispose()
    try { await registry.dispose() } catch { /* ignore */ }
    await persistence.flush().catch(() => undefined)
    await closeSharedCardBrowser().catch(() => undefined)
    store.close()
  })
}
