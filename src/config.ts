/** Koishi Schema and resolved runtime paths. Every tunable concurrency/quota value is a config field. */

import path from 'node:path'
import { Schema } from 'koishi'

export interface Config {
  dataDir: string
  music: {
    /** Run the bundled NetEase API in this process (default). */
    embedded: boolean
    /** Loopback port for the bundled API; 0 lets the OS choose a free port. */
    backendPort: number
    ncmBaseUrl: string
    timeoutMs: number
    maxResults: number
    maxRetries: number
    retryDelayMs: number
  }
  theme: {
    enabled: boolean
    cloudBaseUrl: string
    preferMode: 'dark' | 'light' | 'auto'
    keywordColoring: boolean
    timeoutMs: number
  }
  mods: {
    directory: string
    autoWatch: boolean
  }
  render: {
    runtimeDir: string
    browserPath: string
    ffmpegPath: string
    style: string
    width: number
    height: number
    fps: number
    maxConcurrent: number
    /** webgpu = hardware GPU + WebGPU flags preferred (SwiftShader fallback allowed); software = forced CPU SwiftShader. */
    backend: 'webgpu' | 'software'
    background: 'theme' | 'transparent'
    preset: string
    crf: number
    audioBitrateKbps: number
    timeoutMs: number
  }
  queue: {
    capacity: number
    perUserPending: number
    maxAttempts: number
    leaseMs: number
    pollMs: number
  }
  limits: {
    dailyPerUser: number
    timezone: string
    ownerBypass: boolean
    adminAuthority: number
  }
  qq: {
    recallPrevious: boolean
    cardTtlMs: number
  }
  selfRender: {
    /** Expose the browser self-render page. */
    enabled: boolean
    /** Public origin users can reach, e.g. https://music.example.com (required when enabled). */
    publicUrl: string
    /** TCP port the public self-render service listens on. */
    port: number
    /** Bind address; 0.0.0.0 exposes it on the LAN/public interfaces. */
    host: string
    /** Lifetime of a one-song browser-render link. */
    linkTtlMs: number
  }
}

export const Config: Schema<Config> = Schema.intersect([
  Schema.object({
    dataDir: Schema.string().default('').description('运行数据目录；留空使用 <Koishi baseDir>/data/sharemusic-folia。'),
  }).description('基础'),
  Schema.object({
    music: Schema.object({
      embedded: Schema.boolean().default(true).description('内置并自动启动网易云音乐 API 后端（默认开启）；不再连接用户另行启动的外部服务。'),
      backendPort: Schema.number().min(0).max(65535).default(0).description('内置网易云后端监听的本地回环端口；0 为自动选择空闲端口。'),
      ncmBaseUrl: Schema.string().default('http://localhost:3000').description('仅当 music.embedded=false 时使用的旧版外部音乐 API 基址；内置后端开启时自动改写为回环地址。'),
      timeoutMs: Schema.number().min(1000).max(60000).default(15000).description('音乐接口超时。'),
      maxResults: Schema.number().min(1).max(10).default(5).description('点歌搜索结果数。'),
      maxRetries: Schema.number().min(0).max(6).default(1).description('匿名音乐接口瞬时连接失败/超时的自动重试次数（退避后重试；持续故障最终仍会失败并自动退次）。'),
      retryDelayMs: Schema.number().min(0).max(10000).default(600).description('网络重试基础退避毫秒；后续每次翻倍。'),
    }).description('匿名音乐接口'),
  }),
  Schema.object({
    theme: Schema.object({
      enabled: Schema.boolean().default(true).description('查询 Folia 公共云主题；未命中时使用普通默认主题。'),
      cloudBaseUrl: Schema.string().default('https://api.folia-ce.cn').description('Folia 云缓存基址。'),
      preferMode: Schema.union(['dark', 'light', 'auto']).default('dark').description('命中双主题时优先使用的明暗分支。'),
      keywordColoring: Schema.boolean().default(true).description('启用云主题的 wordColors 关键词着色。'),
      timeoutMs: Schema.number().min(500).max(30000).default(8000).description('云主题查询超时。'),
    }).description('Folia 云主题与关键词色'),
  }),
  Schema.object({
    mods: Schema.object({
      directory: Schema.string().default('').description('模组目录；留空使用数据目录下 mods/。'),
      autoWatch: Schema.boolean().default(true).description('自动扫描目录 / ZIP 更新可用模组。'),
    }).description('模组'),
  }),
  Schema.object({
    render: Schema.object({
      runtimeDir: Schema.string().default('').description('内置真实 Folia 导出运行时目录；留空使用插件 vendor。'),
      browserPath: Schema.string().default('').description('Chromium/Edge 可执行文件；留空自动探测。'),
      ffmpegPath: Schema.string().default('').description('FFmpeg 可执行文件；留空用 FFMPEG_PATH 或 PATH。'),
      style: Schema.string().default('tilt').description('默认真实歌词 visualizer 模式；如 tilt、classic 或模组注册的 mod:<id>:<id>。'),
      width: Schema.number().min(320).max(1920).default(1280).description('成片宽度。'),
      height: Schema.number().min(180).max(1080).default(720).description('成片高度。'),
      fps: Schema.number().min(10).max(60).default(30).description('成片帧率。'),
      maxConcurrent: Schema.number().min(1).max(32).default(1).description('同时渲染任务上限。默认 1 串行；可调大，渲染 Worker 数会跟随。'),
      backend: Schema.union(['webgpu', 'software']).default('webgpu').description('webgpu：优先用真实 GPU 加速并启用 WebGPU（Folia 内置实际走 WebGL2；无 GPU 时可回退 SwiftShader）；software：强制纯 CPU SwiftShader。'),
      background: Schema.union(['theme', 'transparent']).default('transparent').description('默认 transparent：关闭外层主题背景层，只渲染歌词样式自身图层，帧捕获/合成更快；theme 可恢复整组主题背景。MP4 无透明通道，透明区域编码为黑。'),
      preset: Schema.string().default('veryfast').description('FFmpeg libx264 preset。'),
      crf: Schema.number().min(0).max(51).default(24).description('FFmpeg libx264 CRF。'),
      audioBitrateKbps: Schema.number().min(32).max(320).default(128).description('AAC 音频码率。'),
      timeoutMs: Schema.number().min(10000).max(86400000).default(3600000).description('单任务超时（一小时内默认）。'),
    }).description('真实 Folia CPU 渲染'),
  }),
  Schema.object({
    queue: Schema.object({
      capacity: Schema.number().min(1).max(10000).default(20).description('等待队列容量。'),
      perUserPending: Schema.number().min(1).max(100).default(2).description('每位用户同时排队 + 运行的任务上限。'),
      maxAttempts: Schema.number().min(1).max(5).default(2).description('基础设施型失败的最大尝试次数；确定性失败不重试。'),
      leaseMs: Schema.number().min(5000).max(600000).default(30000).description('渲染 Worker 租约时间，运行中持续续租。'),
      pollMs: Schema.number().min(100).max(10000).default(400).description('空队列轮询间隔。'),
    }).description('持久队列'),
  }),
  Schema.object({
    limits: Schema.object({
      dailyPerUser: Schema.number().min(0).max(1000).default(3).description('每位用户每日生成次数上限；确认时扣 1，失败自动退回。'),
      timezone: Schema.string().default('Asia/Shanghai').description('每日重置的 IANA 时区。'),
      ownerBypass: Schema.boolean().default(false).description('是否允许 Koishi 管理员（authority 达标或 owner 名单）不占每日生成次数。'),
      adminAuthority: Schema.number().min(1).max(100).default(5).description('允许使用 /smadmin 扫码登录的最低 Koishi 用户权限等级（数据库 user.authority）。默认 5；配置的 owner 名单仍始终允许。'),
    }).description('配额'),
  }),
  Schema.object({
    qq: Schema.object({
      recallPrevious: Schema.boolean().default(true).description('有效选择后撤回上一张机器人步骤卡；先使旧卡失效再撤回。'),
      cardTtlMs: Schema.number().min(30000).max(86400000).default(600000).description('选择卡有效时间。'),
    }).description('QQ 交互'),
  }),
  Schema.object({
    selfRender: Schema.object({
      enabled: Schema.boolean().default(false).description('是否开放公网自助渲染页；开启后必须填写用户可访问的 publicUrl，并监听 port。'),
      publicUrl: Schema.string().default('').description('公网访问基址（开启公网自助渲染时必填），例如 https://music.example.com；反向代理到 port 时填写外部地址。'),
      port: Schema.number().min(1024).max(65535).default(3210).description('自助渲染服务监听端口，需在防火墙/路由器放行并指向 publicUrl；不要与 Koishi 5140 等端口冲突。'),
      host: Schema.string().default('0.0.0.0').description('自助渲染服务监听地址；默认 0.0.0.0 对公网网卡开放，仅本机可改为 127.0.0.1。'),
      linkTtlMs: Schema.number().min(60000).max(86400000).default(86400000).description('浏览器自助渲染链接有效期。'),
    }).description('公网 · 在自己的浏览器中渲染'),
  }),
])

export interface RuntimePaths {
  dataDir: string
  modsDir: string
  databasePath: string
  sqliteDir: string
  artifactsDir: string
  cardsDir: string
  coversDir: string
  themeCacheDir: string
  tempDir: string
  runtimeDir: string
  fontsDir: string
}

export function resolveRuntimePaths(config: Config, baseDir: string, pluginRoot: string): RuntimePaths {
  const dataDir = path.resolve(config.dataDir || path.join(baseDir, 'data', 'sharemusic-folia'))
  const sqliteDir = path.join(dataDir, 'sqlite')
  return {
    dataDir,
    sqliteDir,
    databasePath: path.join(sqliteDir, 'state.sqlite'),
    modsDir: path.resolve(config.mods.directory || path.join(dataDir, 'mods')),
    artifactsDir: path.join(dataDir, 'artifacts'),
    cardsDir: path.join(dataDir, 'cards'),
    coversDir: path.join(dataDir, 'covers'),
    themeCacheDir: path.join(dataDir, 'cache', 'themes'),
    tempDir: path.join(dataDir, 'temp'),
    fontsDir: path.join(dataDir, 'fonts'),
    runtimeDir: path.resolve(config.render.runtimeDir || path.join(pluginRoot, 'vendor', 'folia-runtime', 'dist')),
  }
}

export function resolvePluginRoot(currentDir: string): string {
  // Compiled entry is <root>/lib/config.js; source tests run from <root>/src/config.ts.
  return path.basename(currentDir) === 'lib' || path.basename(currentDir) === 'src'
    ? path.resolve(currentDir, '..')
    : currentDir
}
