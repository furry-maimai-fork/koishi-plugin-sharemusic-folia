/**
 * Koishi 侧的 QQ 富媒体交付适配。
 *
 * adapter-qq-crack 的 sendFile 会把 `h('video')` 编成 file_type=2，把
 * `h('file', { filename })` 编成 file_type=4。发送函数由调用方注入（通常包一层
 * session.send），因此本模块不需要真实的 Koishi Bot 就可以单测。
 */
import { h } from 'koishi'
import { isQqGroupFileLimitError } from './diagnose'
import {
  planDelivery,
  isSendablePlan,
  QQ_VIDEO_SOFT_LIMIT_BYTES,
  type DeliveryPlan,
  type DeliveryPlanInput,
  type FileDeliveryPlan,
  type SendableDeliveryPlan,
  type TranscodeDeliveryPlan,
  type VideoDeliveryPlan,
} from './plan'

export type DeliverySender<Result = unknown> = (element: h, plan: SendableDeliveryPlan) => Result | Promise<Result>

export interface TranscodedArtifact {
  /** 转码后 MP4 的本地绝对路径或可下载 URL。 */
  src: string
  /** 转码后实际落盘的字节数（必须用 stat 等真实大小，不要按码率估算）。 */
  bytes: number
  filename?: string
}

export interface TranscodeRequest {
  src: string
  bytes: number
  filename: string
  attempt: number
  plan: DeliveryPlan
  /** Present for server-quota recovery: aim below this many bytes so the result can be sent as a real video message. */
  maxBytes?: number
  reason?: 'artifact-hard-limit' | 'qq-group-file-limit'
}

export type TranscodeHandler = (request: TranscodeRequest) => TranscodedArtifact | Promise<TranscodedArtifact>

export interface DeliverMediaOptions extends DeliveryPlanInput {
  /** MP4 的本地绝对路径或 adapter 可下载 URL，传给 h('video') / h('file') 的 src。 */
  src: string
  /** 可注入的发送器；Koishi 集成可传 (element) => session.send(element)。 */
  send: DeliverySender
  /**
   * 仅当 planDelivery 返回 transcode 时调用。返回后本模块会用新文件的实际 bytes
   * 再次调用 planDelivery，而不是假定转码已达标。
   */
  transcode?: TranscodeHandler
  /** 超过硬上限后最多尝试转码几次，默认 2。 */
  maxTranscodeAttempts?: number
}

export interface DeliveryResult<Sent = unknown> {
  /** 最终实际发送的 video/file 计划。 */
  plan: SendableDeliveryPlan
  /** 实际交给 sender 的 Koishi 元素。 */
  element: h
  /** sender 的返回值（如 adapter 的消息 ID 数组）。 */
  sent: Sent
  /** 发送前的转码轮数。 */
  transcodes: number
  /** 最终发送的源（若转过码则是转码产物）。 */
  src: string
  /** 最终文件的实际字节数。 */
  bytes: number
  /** 最终文件的 .mp4 文件名。 */
  filename: string
}

/** 需要转码但调用方没有提供 transcode handler。 */
export class TranscodeRequiredError extends Error {
  readonly plan: TranscodeDeliveryPlan
  readonly src: string

  constructor(plan: TranscodeDeliveryPlan, src: string) {
    super(`MP4 大小 ${plan.bytes} 字节超过 QQ 文件上限 ${plan.limitBytes}，需要先压缩/转码：${plan.filename}`)
    this.name = 'TranscodeRequiredError'
    this.plan = plan
    this.src = src
  }
}

/** 已执行允许次数的转码，输出仍超过 QQ 硬上限。 */
export class DeliveryHardLimitError extends Error {
  readonly plan: TranscodeDeliveryPlan
  readonly src: string
  readonly attempts: number

  constructor(plan: TranscodeDeliveryPlan, src: string, attempts: number) {
    super(`转码 ${attempts} 次后仍有 ${plan.bytes} 字节，超过 QQ 上限 ${plan.limitBytes}：${plan.filename}`)
    this.name = 'DeliveryHardLimitError'
    this.plan = plan
    this.src = src
    this.attempts = attempts
  }
}

/**
 * 把一个可发送计划变成 Koishi 元素：
 *   - video -> h('video', { src })
 *   - file  -> h('file', { src, filename })，显式保留 .mp4 文件名，触发 file_type=4
 * transcode 计划不能直接构造发送元素，会抛出 TranscodeRequiredError。
 */
export function buildDeliveryElement(
  plan: SendableDeliveryPlan | DeliveryPlan,
  src: string,
): h {
  if (typeof src !== 'string' || !src.trim()) throw new TypeError('buildDeliveryElement: src 不能为空')
  if (!isSendablePlan(plan)) throw new TranscodeRequiredError(plan, src)

  if (plan.action === 'video') {
    return h('video', { src })
  }

  return h('file', { src, filename: plan.filename })
}

export function isVideoPlan(plan: DeliveryPlan): plan is VideoDeliveryPlan {
  return plan.action === 'video'
}

export function isFilePlan(plan: DeliveryPlan): plan is FileDeliveryPlan {
  return plan.action === 'file'
}

/** 把 Koishi session 的 send 包成可注入的 sender，便于上层统一传参。 */
export function sessionSender(session: { send(content: h): unknown }): DeliverySender {
  return (element: h) => session.send(element)
}

/**
 * 完整交付：计划 -> (必要时多轮转码并重新实测) -> 选择 video/file 元素 -> sender。
 * 不会自动把超限 MP4 当文件硬发；没有 transcode handler 时明确抛错。
 */
export async function deliverMedia<Sent = unknown>(options: DeliverMediaOptions): Promise<DeliveryResult<Sent>> {
  if (!options || typeof options.send !== 'function') {
    throw new TypeError('deliverMedia: 必须提供可注入的 send 函数')
  }
  if (typeof options.src !== 'string' || !options.src.trim()) {
    throw new TypeError('deliverMedia: src 不能为空')
  }

  const maxTranscodeAttempts = options.maxTranscodeAttempts ?? 2
  if (!Number.isInteger(maxTranscodeAttempts) || maxTranscodeAttempts < 0) {
    throw new RangeError('deliverMedia: maxTranscodeAttempts 必须是非负整数')
  }

  let src = options.src
  let bytes = options.bytes
  let filename = options.filename
  let transcodes = 0

  while (true) {
    const plan = planDelivery({ bytes, filename })
    if (plan.action === 'transcode') {
      if (!options.transcode) throw new TranscodeRequiredError(plan, src)
      if (transcodes >= maxTranscodeAttempts) throw new DeliveryHardLimitError(plan, src, transcodes)

      const attempt = transcodes + 1
      const output = await options.transcode({
        src,
        bytes,
        filename: plan.filename,
        attempt,
        plan,
      })
      if (!output || typeof output.src !== 'string' || !output.src.trim()) {
        throw new TypeError('deliverMedia: transcode 必须返回非空 src')
      }
      if (!Number.isSafeInteger(output.bytes) || output.bytes <= 0) {
        throw new TypeError('deliverMedia: transcode 必须返回真实的正整数 bytes')
      }

      src = output.src
      bytes = output.bytes
      if (output.filename !== undefined) filename = output.filename
      transcodes += 1
      continue
    }

    const element = buildDeliveryElement(plan, src)
    try {
      const sent = await options.send(element, plan) as Sent
      return {
        plan,
        element,
        sent,
        transcodes,
        src,
        bytes,
        filename: plan.filename,
      }
    } catch (error) {
      // QQ accepts uploads up to 200MB, but >30MB MP4s go through the group file-card path.
      // When that storage quota is full (40093003), compress below the video soft limit and retry as file_type=2.
      if (plan.action === 'file' && bytes > QQ_VIDEO_SOFT_LIMIT_BYTES && options.transcode && isQqGroupFileLimitError(error)) {
        if (transcodes >= maxTranscodeAttempts) throw error
        const attempt = transcodes + 1
        const output = await options.transcode({
          src,
          bytes,
          filename: plan.filename,
          attempt,
          plan,
          maxBytes: QQ_VIDEO_SOFT_LIMIT_BYTES,
          reason: 'qq-group-file-limit',
        })
        if (!output || typeof output.src !== 'string' || !output.src.trim()) {
          throw new TypeError('deliverMedia: transcode 必须返回非空 src')
        }
        if (!Number.isSafeInteger(output.bytes) || output.bytes <= 0) {
          throw new TypeError('deliverMedia: transcode 必须返回真实的正整数 bytes')
        }
        src = output.src
        bytes = output.bytes
        if (output.filename !== undefined) filename = output.filename
        transcodes += 1
        continue
      }
      throw error
    }
  }
}

/** 语义化别名；上层可以按发送动作命名导入。 */
export const sendDelivery = deliverMedia
