/**
 * QQ 官方机器人富媒体上限的纯计划器。
 *
 * 官方群聊/C2C 对视频消息（file_type=2）有 30MB 软上限、200MB 硬上限；
 * 普通文件消息（file_type=4）上限 200MB。这里刻意使用十进制字节数，避免
 * 把 30 MiB / 200 MiB 误当成 QQ 的额度：
 *   - bytes <= 30,000,000        -> 视频消息
 *   - 30,000,000 < bytes <= 200,000,000 -> 显式文件，保留 .mp4
 *   - bytes > 200,000,000        -> 必须转码后重新检查
 */

/** QQ 视频消息的软上限（十进制 30MB，保守硬界）。 */
export const QQ_VIDEO_SOFT_LIMIT_BYTES = 30_000_000
/** QQ 普通文件消息以及视频硬上限（十进制 200MB）。 */
export const QQ_FILE_HARD_LIMIT_BYTES = 200_000_000

/** 便于调用方从业务常量发现同一组限额。 */
export const QQ_VIDEO_MAX_BYTES = QQ_VIDEO_SOFT_LIMIT_BYTES
export const QQ_FILE_MAX_BYTES = QQ_FILE_HARD_LIMIT_BYTES
export const QQ_VIDEO_FILE_TYPE = 2 as const
export const QQ_FILE_FILE_TYPE = 4 as const

export const DEFAULT_VIDEO_FILENAME = 'sharemusic-folia.mp4'

export type DeliveryAction = 'video' | 'file' | 'transcode'

export interface DeliveryPlanInput {
  /** 已落盘 MP4 的实际字节数（正整数）。 */
  bytes: number
  /** 输出/展示文件名；没有 .mp4 后缀时会补上。 */
  filename?: string
}

interface DeliveryPlanBase {
  /** 决定实际发送方式（或要求转码）的判别字段。 */
  action: DeliveryAction
  bytes: number
  /** 始终是带 .mp4 后缀的纯文件名，不含目录。 */
  filename: string
}

export interface VideoDeliveryPlan extends DeliveryPlanBase {
  action: 'video'
  fileType: typeof QQ_VIDEO_FILE_TYPE
  limitBytes: typeof QQ_VIDEO_SOFT_LIMIT_BYTES
}

export interface FileDeliveryPlan extends DeliveryPlanBase {
  action: 'file'
  fileType: typeof QQ_FILE_FILE_TYPE
  limitBytes: typeof QQ_FILE_HARD_LIMIT_BYTES
}

export interface TranscodeDeliveryPlan extends DeliveryPlanBase {
  action: 'transcode'
  /** 转码前不能以视频或文件直发。 */
  fileType: null
  /** 转码目标上限；转码后必须再次调用 planDelivery 检查实际大小。 */
  limitBytes: typeof QQ_FILE_HARD_LIMIT_BYTES
  targetBytes: typeof QQ_FILE_HARD_LIMIT_BYTES
}

export type DeliveryPlan = VideoDeliveryPlan | FileDeliveryPlan | TranscodeDeliveryPlan
export type SendableDeliveryPlan = VideoDeliveryPlan | FileDeliveryPlan

export type DeliveryPlanOptions = Omit<DeliveryPlanInput, 'bytes'>

function basename(value: string): string {
  const normalized = value.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  return (index >= 0 ? normalized.slice(index + 1) : normalized).trim()
}

/**
 * 文件路径/URL 的用户可见名统一成带 .mp4 的纯文件名。
 * 已含 .mp4（不区分大小写）时原样保留大小写；意外传入目录名时回落到默认名。
 */
export function normalizeMp4Filename(filename?: string | null): string {
  const name = basename(String(filename ?? ''))
  if (!name) return DEFAULT_VIDEO_FILENAME
  if (/\.mp4$/i.test(name)) return name
  return `${name.replace(/\.+$/, '') || 'sharemusic-folia'}.mp4`
}

function assertBytes(bytes: number): asserts bytes is number {
  if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new RangeError('planDelivery: bytes 必须是正整数（实际文件字节数）')
  }
}

/**
 * 纯函数：只根据实际字节数决定发送路径，不读写磁盘、不调用适配器。
 * 超过 200,000,000 字节时返回 transcode；调用方转码后须用新文件的实际
 * 大小再次调用本函数，不能假定转码结果已经合格。
 */
export function planDelivery(input: DeliveryPlanInput | number, options: DeliveryPlanOptions = {}): DeliveryPlan {
  const source = typeof input === 'number' ? { bytes: input, ...options } : input
  const bytes = source.bytes
  assertBytes(bytes)
  const filename = normalizeMp4Filename(source.filename)

  if (bytes <= QQ_VIDEO_SOFT_LIMIT_BYTES) {
    return {
      action: 'video',
      fileType: QQ_VIDEO_FILE_TYPE,
      bytes,
      filename,
      limitBytes: QQ_VIDEO_SOFT_LIMIT_BYTES,
    }
  }

  if (bytes <= QQ_FILE_HARD_LIMIT_BYTES) {
    return {
      action: 'file',
      fileType: QQ_FILE_FILE_TYPE,
      bytes,
      filename,
      limitBytes: QQ_FILE_HARD_LIMIT_BYTES,
    }
  }

  return {
    action: 'transcode',
    fileType: null,
    bytes,
    filename,
    limitBytes: QQ_FILE_HARD_LIMIT_BYTES,
    targetBytes: QQ_FILE_HARD_LIMIT_BYTES,
  }
}

export function isSendablePlan(plan: DeliveryPlan): plan is SendableDeliveryPlan {
  return plan.action === 'video' || plan.action === 'file'
}

/** 方便状态机/日志落库的一个小摘要，不包含任何环境或 I/O 状态。 */
export function describeDeliveryPlan(plan: DeliveryPlan): string {
  if (plan.action === 'video') return `video(file_type=2), ${plan.bytes} bytes <= ${QQ_VIDEO_SOFT_LIMIT_BYTES}`
  if (plan.action === 'file') return `file(file_type=4, ${plan.filename}), ${plan.bytes} bytes <= ${QQ_FILE_HARD_LIMIT_BYTES}`
  return `transcode required: ${plan.bytes} bytes > ${QQ_FILE_HARD_LIMIT_BYTES}`
}
