/**
 * FFmpeg 编码码率预算工具（纯计算，不启动进程）。
 *
 * QQ 文件硬上限是 200,000,000 字节。因为 MP4 封装、VBV 平均码率偏差和
 * 音频流都会让成品略大于纯 (video + audio) * duration / 8，这里先留目标
 * 体积余量（默认 5%），再留容器开销（默认 1%），最后才分配给视频。
 * 实际转码完成后仍必须用 planDelivery 检查新文件的实际字节数。
 */
import { QQ_FILE_HARD_LIMIT_BYTES, QQ_FILE_MAX_BYTES } from './plan'

export const DEFAULT_AUDIO_BITRATE_BPS = 128_000
export const DEFAULT_MIN_VIDEO_BITRATE_BPS = 100_000
export const DEFAULT_TRANSCODE_HEADROOM_RATIO = 0.05
export const DEFAULT_CONTAINER_OVERHEAD_RATIO = 0.01
export const DEFAULT_FFMPEG_PRESET = 'veryfast'

export interface TranscodeProfile {
  id: string
  /** 只缩小、不放大；输出宽高会按比例适配。 */
  maxWidth: number
  maxHeight: number
  fps: number
  audioBitrateBps: number
  minVideoBitrateBps: number
  maxVideoBitrateBps: number
}

/** 从高画质到低画质的 fallback 阶梯；硬上限仍只有一个：200,000,000 字节。 */
export const DEFAULT_TRANSCODE_PROFILES: readonly TranscodeProfile[] = Object.freeze([
  Object.freeze({
    id: '720p30',
    maxWidth: 1280,
    maxHeight: 720,
    fps: 30,
    audioBitrateBps: 128_000,
    minVideoBitrateBps: 1_200_000,
    maxVideoBitrateBps: 8_000_000,
  }),
  Object.freeze({
    id: '720p24',
    maxWidth: 1280,
    maxHeight: 720,
    fps: 24,
    audioBitrateBps: 128_000,
    minVideoBitrateBps: 700_000,
    maxVideoBitrateBps: 8_000_000,
  }),
  Object.freeze({
    id: '480p24',
    maxWidth: 854,
    maxHeight: 480,
    fps: 24,
    audioBitrateBps: 96_000,
    minVideoBitrateBps: 300_000,
    maxVideoBitrateBps: 3_000_000,
  }),
  Object.freeze({
    id: '360p15',
    maxWidth: 640,
    maxHeight: 360,
    fps: 15,
    audioBitrateBps: 64_000,
    minVideoBitrateBps: 150_000,
    maxVideoBitrateBps: 1_200_000,
  }),
  Object.freeze({
    id: '240p10',
    maxWidth: 426,
    maxHeight: 240,
    fps: 10,
    audioBitrateBps: 48_000,
    minVideoBitrateBps: 64_000,
    maxVideoBitrateBps: 500_000,
  }),
])

export interface BitrateBudgetOptions {
  /** 成片时长（秒），必须大于 0。 */
  durationSeconds: number
  /** 硬上限，默认 QQ_FILE_MAX_BYTES (200,000,000)。 */
  maxBytes?: number
  /** AAC 音频码率（bps），默认 128,000。 */
  audioBitrateBps?: number
  /** 可接受的视频最低码率；低于它时 feasible=false，交给 fallback。 */
  minVideoBitrateBps?: number
  /** 可选视频平均码率上限（例如 720p 的 8,000,000）。 */
  videoBitrateCapBps?: number
  /** 先从硬上限里扣掉的体积余量比例，默认 5%。 */
  sizeHeadroomRatio?: number
  /** 再扣掉的 MP4 封装/码率控制开销比例，默认 1%。 */
  containerOverheadRatio?: number
}

export interface BitrateBudget {
  durationSeconds: number
  maxBytes: number
  /** 扣掉体积余量后的目标字节数，正常情况下应 <= maxBytes。 */
  targetBytes: number
  sizeHeadroomRatio: number
  containerOverheadRatio: number
  audioBitrateBps: number
  videoBitrateBps: number
  totalBitrateBps: number
  audioBits: number
  videoBits: number
  /** 用选定的 average bitrate 估算的最终文件字节数（含封装开销）。 */
  estimatedOutputBytes: number
  minVideoBitrateBps: number
  videoBitrateCapBps: number | null
  videoBitrateCapped: boolean
  feasible: boolean
  reason: 'video-bitrate-below-minimum' | null
}

function assertPositiveFinite(name: string, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} 必须是大于 0 的有限数字`)
  }
}

function assertRatio(name: string, value: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1) {
    throw new RangeError(`${name} 必须在 [0, 1) 范围内`)
  }
}

/** 根据时长、字节预算和音频码率算出视频平均码率；预算不够时明确标成不可行。 */
export function calculateBitrateBudget(options: BitrateBudgetOptions): BitrateBudget {
  const durationSeconds = options.durationSeconds
  assertPositiveFinite('durationSeconds', durationSeconds)

  const maxBytes = Math.floor(options.maxBytes ?? QQ_FILE_MAX_BYTES)
  assertPositiveFinite('maxBytes', maxBytes)

  const audioBitrateBps = options.audioBitrateBps ?? DEFAULT_AUDIO_BITRATE_BPS
  if (!Number.isFinite(audioBitrateBps) || audioBitrateBps < 0) {
    throw new RangeError('audioBitrateBps 必须是非负有限数字')
  }

  const minVideoBitrateBps = options.minVideoBitrateBps ?? DEFAULT_MIN_VIDEO_BITRATE_BPS
  if (!Number.isFinite(minVideoBitrateBps) || minVideoBitrateBps < 0) {
    throw new RangeError('minVideoBitrateBps 必须是非负有限数字')
  }

  const sizeHeadroomRatio = options.sizeHeadroomRatio ?? DEFAULT_TRANSCODE_HEADROOM_RATIO
  const containerOverheadRatio = options.containerOverheadRatio ?? DEFAULT_CONTAINER_OVERHEAD_RATIO
  assertRatio('sizeHeadroomRatio', sizeHeadroomRatio)
  assertRatio('containerOverheadRatio', containerOverheadRatio)

  let videoBitrateCapBps: number | null = null
  if (options.videoBitrateCapBps !== undefined) {
    assertPositiveFinite('videoBitrateCapBps', options.videoBitrateCapBps)
    videoBitrateCapBps = Math.floor(options.videoBitrateCapBps)
  }

  const targetBytes = Math.floor(maxBytes * (1 - sizeHeadroomRatio))
  if (targetBytes <= 0) throw new RangeError('maxBytes 扣掉体积余量后没有可用字节')

  const usableBits = targetBytes * 8 * (1 - containerOverheadRatio)
  const audioBits = audioBitrateBps * durationSeconds
  const availableVideoBits = usableBits - audioBits
  const uncappedVideoBitrateBps = Math.max(0, Math.floor(availableVideoBits / durationSeconds))
  const capped = videoBitrateCapBps !== null && uncappedVideoBitrateBps > videoBitrateCapBps
  const videoBitrateBps = capped ? videoBitrateCapBps as number : uncappedVideoBitrateBps
  const totalBitrateBps = videoBitrateBps + audioBitrateBps
  const videoBits = videoBitrateBps * durationSeconds
  const estimatedOutputBytes = Math.ceil((totalBitrateBps * durationSeconds / 8) / (1 - containerOverheadRatio))
  const feasible = videoBitrateBps > 0 && videoBitrateBps >= minVideoBitrateBps

  return {
    durationSeconds,
    maxBytes,
    targetBytes,
    sizeHeadroomRatio,
    containerOverheadRatio,
    audioBitrateBps,
    videoBitrateBps,
    totalBitrateBps,
    audioBits,
    videoBits,
    estimatedOutputBytes,
    minVideoBitrateBps,
    videoBitrateCapBps,
    videoBitrateCapped: capped,
    feasible,
    reason: feasible ? null : 'video-bitrate-below-minimum',
  }
}

export interface ResolveBitrateBudgetOptions {
  durationSeconds: number
  maxBytes?: number
  profiles?: readonly TranscodeProfile[]
  sizeHeadroomRatio?: number
  containerOverheadRatio?: number
}

export type ResolvedBitrateBudget =
  | {
    ok: true
    profile: TranscodeProfile
    budget: BitrateBudget
    attempts: BitrateBudget[]
    fallbackUsed: boolean
  }
  | {
    ok: false
    profile: null
    budget: null
    attempts: BitrateBudget[]
    fallbackUsed: true
    reason: 'no-feasible-profile'
  }

/**
 * 按默认（或调用方传入的）画质阶梯寻找第一条可行预算。
 * 高分辨率放不下时自动退到更低帧率/分辨率/音频码率；全部不满足则返回失败。
 */
export function resolveBitrateBudget(options: ResolveBitrateBudgetOptions): ResolvedBitrateBudget {
  const profiles = options.profiles ?? DEFAULT_TRANSCODE_PROFILES
  if (!profiles.length) throw new RangeError('profiles 不能为空')
  const attempts: BitrateBudget[] = []

  for (let index = 0; index < profiles.length; index += 1) {
    const profile = profiles[index]
    const budget = calculateBitrateBudget({
      durationSeconds: options.durationSeconds,
      maxBytes: options.maxBytes,
      audioBitrateBps: profile.audioBitrateBps,
      minVideoBitrateBps: profile.minVideoBitrateBps,
      videoBitrateCapBps: profile.maxVideoBitrateBps,
      sizeHeadroomRatio: options.sizeHeadroomRatio,
      containerOverheadRatio: options.containerOverheadRatio,
    })
    attempts.push(budget)
    if (budget.feasible) {
      return {
        ok: true,
        profile,
        budget,
        attempts,
        fallbackUsed: index > 0,
      }
    }
  }

  return {
    ok: false,
    profile: null,
    budget: null,
    attempts,
    fallbackUsed: true,
    reason: 'no-feasible-profile',
  }
}

/** 输出给 ffmpeg 的平均/峰值码率参数；不能把不可行预算交给 ffmpeg。 */
export function buildFfmpegBitrateArgs(budget: BitrateBudget): string[] {
  if (!budget.feasible || budget.videoBitrateBps <= 0) {
    throw new RangeError('不能为不可行的码率预算构造 ffmpeg 参数')
  }
  const maxrate = Math.floor(budget.videoBitrateBps * 1.05)
  const bufsize = maxrate * 2
  return [
    '-b:v', String(budget.videoBitrateBps),
    '-maxrate:v', String(maxrate),
    '-bufsize:v', String(bufsize),
    '-b:a', String(budget.audioBitrateBps),
  ]
}

/** 只缩不放大的等比缩放滤镜，宽高同时取偶以满足 H.264 yuv420p。 */
export function buildScaleFilter(profile: Pick<TranscodeProfile, 'maxWidth' | 'maxHeight'>): string {
  assertPositiveFinite('maxWidth', profile.maxWidth)
  assertPositiveFinite('maxHeight', profile.maxHeight)
  return `scale=w='min(iw,${Math.floor(profile.maxWidth)})':h='min(ih,${Math.floor(profile.maxHeight)})':force_original_aspect_ratio=decrease:force_divisible_by=2`
}

export interface FfmpegTranscodeOptions {
  input: string
  output: string
  budget: BitrateBudget
  /** 提供时加缩放与 fps 限制；预算与 profile 通常来自 resolveBitrateBudget。 */
  profile?: TranscodeProfile
  preset?: string
  /** 两遍编码时传 1 或 2；第一遍输出由调用方指向 NUL 或 /dev/null。 */
  pass?: 1 | 2
  passLogFile?: string
}

/** 生成 H.264 + AAC + faststart 的 MP4 转码参数数组（不包含可执行文件名）。 */
export function buildFfmpegTranscodeArgs(options: FfmpegTranscodeOptions): string[] {
  if (!options.input || !options.output) throw new RangeError('input/output 不能为空')
  if (options.pass !== undefined && options.pass !== 1 && options.pass !== 2) {
    throw new RangeError('pass 只能是 1 或 2')
  }

  const args = ['-hide_banner', '-y', '-i', options.input]
  args.push('-map', '0:v:0', '-map', '0:a?')

  if (options.profile) {
    args.push('-vf', `${buildScaleFilter(options.profile)},fps=${options.profile.fps}`)
  }

  args.push('-c:v', 'libx264', '-preset', options.preset ?? DEFAULT_FFMPEG_PRESET, '-pix_fmt', 'yuv420p')
  args.push(...buildFfmpegBitrateArgs(options.budget))

  if (options.pass !== undefined) {
    args.push('-pass', String(options.pass))
    if (options.passLogFile) args.push('-passlogfile', options.passLogFile)
  }

  if (options.pass === 1) {
    args.push('-an')
  } else {
    args.push('-c:a', 'aac', '-ar', '48000', '-ac', '2')
  }

  args.push('-movflags', '+faststart', options.output)
  return args
}

export interface RetryBudgetOptions {
  /** 默认沿用 previous.audioBitrateBps。 */
  audioBitrateBps?: number
  /** 默认沿用 previous.minVideoBitrateBps。 */
  minVideoBitrateBps?: number
  /** 默认沿用 previous.videoBitrateCapBps。 */
  videoBitrateCapBps?: number | null
  containerOverheadRatio?: number
  sizeHeadroomRatio?: number
  /** 在按超限比例缩小后额外保留的安全系数，默认 0.95。 */
  safetyFactor?: number
}

/**
 * 一次转码实际仍超过硬上限时，用实际大小按比例收紧目标体积，得到下一轮预算。
 * 未超限时原样返回 previous。缩得过低导致不可行时返回 feasible=false，调用方应
 * 走 resolveBitrateBudget 的更低画质 profile 或明确失败，而不是无限重试。
 */
export function retryBitrateBudget(
  previous: BitrateBudget,
  actualOutputBytes: number,
  options: RetryBudgetOptions = {},
): BitrateBudget {
  assertPositiveFinite('actualOutputBytes', actualOutputBytes)
  if (actualOutputBytes <= previous.maxBytes) return previous

  const safetyFactor = options.safetyFactor ?? 0.95
  assertPositiveFinite('safetyFactor', safetyFactor)
  if (safetyFactor > 1) throw new RangeError('safetyFactor 不能大于 1')

  // 用“本次实际大小 / 本次目标大小”作为码率偏差的近似，缩到目标以内再多留 safetyFactor。
  const reducedTargetBytes = Math.floor(previous.targetBytes * (previous.targetBytes / actualOutputBytes) * safetyFactor)
  if (reducedTargetBytes <= 0) throw new RangeError('收紧后的目标体积不足 1 字节')

  const sizeHeadroomRatio = options.sizeHeadroomRatio ?? previous.sizeHeadroomRatio
  assertRatio('sizeHeadroomRatio', sizeHeadroomRatio)
  const nextMaxBytes = Math.floor(reducedTargetBytes / (1 - sizeHeadroomRatio))

  const cap = options.videoBitrateCapBps === undefined
    ? previous.videoBitrateCapBps
    : options.videoBitrateCapBps

  return calculateBitrateBudget({
    durationSeconds: previous.durationSeconds,
    maxBytes: nextMaxBytes,
    audioBitrateBps: options.audioBitrateBps ?? previous.audioBitrateBps,
    minVideoBitrateBps: options.minVideoBitrateBps ?? previous.minVideoBitrateBps,
    videoBitrateCapBps: cap ?? undefined,
    sizeHeadroomRatio,
    containerOverheadRatio: options.containerOverheadRatio ?? previous.containerOverheadRatio,
  })
}

/** 语义化别名，方便调用方按用途导入。 */
export const computeBitrateBudget = calculateBitrateBudget
export const planTranscodeBudget = resolveBitrateBudget
export const deriveRetryBitrateBudget = retryBitrateBudget

/** 确保常量始终指向同一个 QQ 文件上限。 */
export const TRANSCODE_HARD_LIMIT_BYTES = QQ_FILE_HARD_LIMIT_BYTES as typeof QQ_FILE_HARD_LIMIT_BYTES
