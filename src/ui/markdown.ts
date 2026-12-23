/**
 * QQ 官方 Markdown 步骤卡的原语与 builder。
 *
 * A 方案：表格格子里的 `<qqbot-cmd-input>` 只会把指令填入输入框，用户还要再按发送，
 * 收到那条指令后才推进流程并撤回上一张机器人卡。这里绝不生成点击即发的 cmd-enter。
 *
 * 图卡：直接把原版 ShareMusic 唱片 PNG 的 data URI 放在 `h('markdown', [...])`
 * 的 `h.image(...)` 子元素中；adapter-qq-crack 会通过 QQ 素材接口上传并替换为
 * `qqbot-media://...` 引用。也可选 `qq:rawmarkdown`，把同样的 data URI 内联进
 * 原始 markdown 字符串。
 */
import { h } from 'koishi'

/** adapter-qq-crack `markdown-image.ts` 的单张素材上限：10 MiB。 */
export const QQ_MARKDOWN_IMAGE_MAX_BYTES = 10 * 1024 * 1024
/** 十进制 10MB 仅作为说明；真正用于素材校验的是上面的 10 MiB。 */
export const QQ_MARKDOWN_IMAGE_MAX_BASE64_LENGTH = Math.ceil(QQ_MARKDOWN_IMAGE_MAX_BYTES / 3) * 4
export const PNG_DATA_URI_PREFIX = 'data:image/png;base64,'
export const GIF_DATA_URI_PREFIX = 'data:image/gif;base64,'

/** Animated GIF attachment for QQ Markdown image tags (same size/format boundary as PNG uploads). */
export function toGifDataUri(gif: Uint8Array | Buffer): string {
  const bytes = Buffer.from(gif.buffer, gif.byteOffset, gif.byteLength)
  if (!bytes.length || bytes.length > QQ_MARKDOWN_IMAGE_MAX_BYTES) throw new RangeError('GIF 动图超出 QQ Markdown 单图大小上限')
  const header = bytes.subarray(0, 6).toString('ascii')
  if (header !== 'GIF87a' && header !== 'GIF89a') throw new TypeError('toGifDataUri: 输入不是有效 GIF')
  return `${GIF_DATA_URI_PREFIX}${bytes.toString('base64')}`
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const

export type PngInput = string | Uint8Array
export type MarkdownTransport = 'markdown' | 'rawmarkdown'

function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (bytes[index] !== PNG_SIGNATURE[index]) return false
  }
  return true
}

/**
 * 接受 PNG 原始字节或已是 PNG 的 data URI，做类型/魔数/10 MiB 校验后返回规范 data URI。
 * 不读取路径、不访问网络，因此不会把任意本地文件误内联进消息。
 */
export function toPngDataUri(input: PngInput): string {
  let bytes: Buffer
  if (typeof input === 'string') {
    const value = input.trim()
    if (!value.toLowerCase().startsWith(PNG_DATA_URI_PREFIX)) {
      throw new TypeError('toPngDataUri: 字符串必须是 data:image/png;base64 开头的 PNG data URI')
    }
    const encoded = value.slice(PNG_DATA_URI_PREFIX.length)
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
      throw new TypeError('toPngDataUri: PNG data URI 的 base64 无效')
    }
    if (encoded.length > QQ_MARKDOWN_IMAGE_MAX_BASE64_LENGTH) {
      throw new RangeError(`图卡 PNG 超过 QQ Markdown 单图上限 ${QQ_MARKDOWN_IMAGE_MAX_BYTES} 字节`)
    }
    bytes = Buffer.from(encoded, 'base64')
  } else if (input instanceof Uint8Array) {
    bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
  } else {
    throw new TypeError('toPngDataUri: 需要 Uint8Array 或 PNG data URI 字符串')
  }

  if (!bytes.length) throw new RangeError('toPngDataUri: PNG 不能为空')
  if (bytes.length > QQ_MARKDOWN_IMAGE_MAX_BYTES) {
    throw new RangeError(`图卡 PNG 超过 QQ Markdown 单图上限 ${QQ_MARKDOWN_IMAGE_MAX_BYTES} 字节`)
  }
  if (!isPng(bytes)) throw new TypeError('toPngDataUri: 输入不是有效 PNG（文件头不匹配）')
  return `${PNG_DATA_URI_PREFIX}${bytes.toString('base64')}`
}

/**
 * 单行纯文本的安全转义：
 * - 反斜杠先转义，避免用户内容吞掉后面的表格分隔符/转义符；
 * - `|`、反引号按 CommonMark 反斜杠转义，防止拆列或开代码段；
 * - CR/LF 折成空格，保证表格行不被换行截断；
 * - `& < >` 转成 HTML 实体，防止歌曲名/模版名伪造 qqbot-* 标签。
 */
export function escapeMarkdownCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value)
    .replace(/\r\n?|\n/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/`/g, '\\`')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** 文本场景沿用同样的一行转义，避免标题/说明注入原生 QQ 控制标签。 */
export const escapeMarkdownText = escapeMarkdownCell

function encodeAttributeValue(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
}

/**
 * 点选后只填指令的 QQ 官方原生标签。`text` 是真正填进输入框的命令，`show` 是显示文案。
 * 不生成 `qqbot-cmd-enter`（群聊不支持点击直发，也不符合 A 方案）。
 */
export function buildCommandInput(command: string, label?: string): string {
  const commandText = String(command ?? '')
  if (!commandText.trim()) throw new RangeError('buildCommandInput: command 不能为空')
  const showText = label === undefined ? commandText : String(label)
  const text = encodeAttributeValue(commandText)
  const show = encodeAttributeValue(showText || commandText)
  return `<qqbot-cmd-input text="${text}" show="${show}" reference="false" />`
}

export type SelectionAlignment = 'left' | 'center' | 'right'

export interface SelectionAction {
  /** 提交后才推进流程的完整指令（由用户再按发送）。 */
  command: string
  /** 标签显示文字；省略时显示指令本身。 */
  label?: string
}

export type SelectionCell =
  | string
  | number
  | boolean
  | null
  | undefined
  | SelectionAction
  | readonly SelectionAction[]

export type SelectionRow = readonly SelectionCell[] | Readonly<Record<string, SelectionCell>>

export interface SelectionColumn {
  /** 对象行按该 key 取值；省略时用 title。 */
  key?: string
  title: string
  align?: SelectionAlignment
}

export interface SelectionTableInput {
  columns: readonly (string | SelectionColumn)[]
  rows: readonly SelectionRow[]
}

function normalizeColumn(column: string | SelectionColumn): SelectionColumn {
  if (typeof column === 'string') {
    if (!column.trim()) throw new RangeError('buildSelectionTable: 列标题不能为空')
    return { title: column }
  }
  if (!column || typeof column.title !== 'string' || !column.title.trim()) {
    throw new RangeError('buildSelectionTable: 列标题不能为空')
  }
  if (column.align !== undefined && !['left', 'center', 'right'].includes(column.align)) {
    throw new RangeError(`buildSelectionTable: 不支持的列对齐方式 ${String(column.align)}`)
  }
  return column
}

function alignMarker(align?: SelectionAlignment): string {
  if (align === 'left') return ':---'
  if (align === 'center') return ':---:'
  if (align === 'right') return '---:'
  return '---'
}

function isSelectionAction(value: unknown): value is SelectionAction {
  return typeof value === 'object' && value !== null && typeof (value as SelectionAction).command === 'string'
}

/** 把一个单元格值转成行内 markdown；操作对象自动变成 cmd-input 标签，文本自动转义。 */
export function renderSelectionCell(value: SelectionCell): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) {
    return value.map((action) => {
      if (!isSelectionAction(action)) throw new TypeError('renderSelectionCell: 数组单元格只能包含 { command, label? }')
      return buildCommandInput(action.command, action.label)
    }).join(' ')
  }
  if (isSelectionAction(value)) return buildCommandInput(value.command, value.label)
  if (typeof value === 'object') throw new TypeError('renderSelectionCell: 对象单元格必须是 { command, label? }')
  return escapeMarkdownCell(value)
}

/** 纯字符串 builder：生成带表头/对齐行的 Markdown 表格。 */
export function buildSelectionTable(input: SelectionTableInput): string {
  if (!input || !Array.isArray(input.columns) || !input.columns.length) {
    throw new RangeError('buildSelectionTable: columns 至少需要一列')
  }
  if (!Array.isArray(input.rows)) throw new TypeError('buildSelectionTable: rows 必须是数组')

  const columns = input.columns.map(normalizeColumn)
  const header = `| ${columns.map((column) => escapeMarkdownCell(column.title)).join(' | ')} |`
  const separator = `| ${columns.map((column) => alignMarker(column.align)).join(' | ')} |`
  const lines = [header, separator]

  input.rows.forEach((row, rowIndex) => {
    let values: readonly SelectionCell[]
    if (Array.isArray(row)) {
      if (row.length !== columns.length) {
        throw new RangeError(`buildSelectionTable: 第 ${rowIndex + 1} 行有 ${row.length} 格，但表格有 ${columns.length} 列`)
      }
      values = row as readonly SelectionCell[]
    } else if (typeof row === 'object' && row !== null) {
      const record = row as Readonly<Record<string, SelectionCell>>
      values = columns.map((column) => record[column.key ?? column.title])
    } else {
      throw new TypeError(`buildSelectionTable: 第 ${rowIndex + 1} 行格式无效`)
    }
    lines.push(`| ${values.map(renderSelectionCell).join(' | ')} |`)
  })

  return lines.join('\n')
}

export const DEFAULT_SELECTION_HINT = '点选只会把指令填入输入框，请再手动发送；收到指令后才继续。'

export interface SelectionMessageInput extends SelectionTableInput {
  title?: string
  description?: string
  /** 省略时使用默认的“点选只填、仍需手动发送”提示；传 null 可隐藏。 */
  hint?: string | null
  /** 原版 ShareMusic 唱片图卡的 PNG 字节或 PNG data URI。 */
  cardPng: PngInput
  cardAlt?: string
  /** 默认标准 `markdown` 元素；传 rawmarkdown 使用 adapter-qq-crack 的 `qq:rawmarkdown`。 */
  transport?: MarkdownTransport
}

/** 生成不含图卡的 Markdown 正文（标题、说明、选择表、A 方案提示）。 */
export function buildSelectionText(input: SelectionTableInput & { title?: string; description?: string; hint?: string | null }): string {
  const parts: string[] = []
  if (input.title !== undefined && input.title !== null && String(input.title).trim()) {
    parts.push(`### ${escapeMarkdownCell(input.title)}`)
  }
  if (input.description !== undefined && input.description !== null && String(input.description).trim()) {
    parts.push(`> ${escapeMarkdownCell(input.description)}`)
  }
  parts.push(buildSelectionTable(input))

  const hint = input.hint === undefined ? DEFAULT_SELECTION_HINT : input.hint
  if (hint !== null && String(hint).trim()) parts.push(escapeMarkdownCell(hint))
  return parts.join('\n\n')
}

function sanitizeImageAlt(value: unknown): string {
  const alt = String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    // adapter 的 data URI 拆分正则不理解 alt 里转义的方括号，这里直接去掉以保留匹配。
    .replace(/[\\[\]]/g, '')
    .trim()
  return alt || 'ShareMusic 原版唱片图卡'
}

export function buildMarkdownImage(dataUri: string, alt?: string): string {
  return `![${sanitizeImageAlt(alt)}](${dataUri})`
}

export interface BuildMarkdownMessageOptions {
  transport?: MarkdownTransport
  cardAlt?: string
}

/**
 * 将正文 + 原版图卡 data URI 装成可交给 `session.send` 的 Koishi 元素。
 * 默认 `h('markdown', [h.text(`${content}\n\n`), h.image(dataUri)])`；
 * rawmarkdown 模式则把 `![alt](dataUri)` 内联进 content。
 */
export function buildMarkdownMessage(content: string, cardPng: PngInput, options: BuildMarkdownMessageOptions = {}): h {
  if (typeof content !== 'string' || !content.trim()) throw new RangeError('buildMarkdownMessage: content 不能为空')
  const dataUri = toPngDataUri(cardPng)
  const alt = sanitizeImageAlt(options.cardAlt)
  const body = content.trimEnd()

  if (options.transport === 'rawmarkdown') {
    return h('qq:rawmarkdown', {
      content: `${body}\n\n${buildMarkdownImage(dataUri, alt)}`,
    })
  }
  if (options.transport !== undefined && options.transport !== 'markdown') {
    throw new RangeError(`buildMarkdownMessage: 不支持的 transport ${String(options.transport)}`)
  }

  // 正文与图片之间保留两个换行，防止表格最后一行的单元格吞掉紧跟的图片语法。
  return h('markdown', {},
    h.text(`${body}\n\n`),
    h.image(dataUri, { alt }),
  )
}

/** 选择卡的最终 Koishi 元素（正文表格 + 每个格子的 cmd-input + 原版 PNG 图卡）。 */
export function buildSelectionMessage(input: SelectionMessageInput): h {
  const content = buildSelectionText(input)
  return buildMarkdownMessage(content, input.cardPng, {
    transport: input.transport,
    cardAlt: input.cardAlt,
  })
}

/**
 * 与旧插件同名的入口，但返回的是包含图卡子元素、可直接发送的 Koishi `h` 元素，
 * 不是单独字符串。纯正文请用 buildSelectionText。
 */
export const buildSelectionMarkdown = buildSelectionMessage
export const buildSelectionCard = buildSelectionMessage

export type ProgressStatus =
  | 'queued'
  | 'running'
  | 'rendering'
  | 'ready'
  | 'delivered'
  | 'failed'
  | 'canceled'

/** 与 core/types.ts 的 JobProgress 字段兼容，并补充真实帧计数。 */
export interface ProgressSnapshot {
  status: ProgressStatus
  renderedFrames?: number | null
  totalFrames?: number | null
  /** 只有拿不到帧计数时才退回持久化的 percent。 */
  percent?: number | null
  queuedPosition?: number | null
  error?: string | null
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** 基于已渲染帧 / 全曲总帧的向下取整百分比（未完成不四舍五入成 100）。 */
export function progressPercent(renderedFrames: number, totalFrames: number): number {
  const done = finiteNonNegative(renderedFrames)
  const total = finiteNonNegative(totalFrames)
  if (done === null || total === null || total <= 0) return 0
  if (done >= total) return 100
  return Math.max(0, Math.min(99, Math.floor(done / total * 100)))
}

/** 手动 /进度 时的帧进度文本；不主动推送。 */
export function formatFrameProgress(renderedFrames: number, totalFrames: number): string {
  const done = finiteNonNegative(renderedFrames) ?? 0
  const total = finiteNonNegative(totalFrames) ?? 0
  const clampedDone = total > 0 ? Math.min(Math.floor(done), Math.floor(total)) : Math.floor(done)
  return `已渲染 ${clampedDone}/${Math.floor(total)} 帧（${progressPercent(done, total)}%）`
}

function progressError(error: unknown): string {
  const line = String(error ?? '').replace(/\s+/g, ' ').trim()
  if (!line) return ''
  return line.length > 160 ? `${line.slice(0, 159)}…` : line
}

/**
 * 只有用户主动查询进度时才调用的回复文案：
 * - queued：排队中 / 第 N 位（0%）
 * - running/rendering：优先真实帧数，不用估算值冒充百分比
 * - ready/delivered：100%
 * - failed/canceled：简要原因
 */
export function formatProgressText(snapshot: ProgressSnapshot): string {
  switch (snapshot.status) {
    case 'queued': {
      const position = finiteNonNegative(snapshot.queuedPosition)
      const at = position !== null && position >= 1 ? `第 ${Math.floor(position)} 位，` : ''
      return `排队中（${at}0%）`
    }
    case 'running':
    case 'rendering': {
      const rendered = finiteNonNegative(snapshot.renderedFrames)
      const total = finiteNonNegative(snapshot.totalFrames)
      if (rendered !== null && total !== null && total > 0) {
        return `渲染中：${formatFrameProgress(rendered, total)}`
      }
      const percent = finiteNonNegative(snapshot.percent)
      return `渲染中（${percent === null ? 0 : Math.min(100, Math.floor(percent))}%）`
    }
    case 'ready':
      return '视频已生成，正在交付（100%）'
    case 'delivered':
      return '视频已交付（100%）'
    case 'canceled':
      return '视频生成任务已取消。'
    case 'failed': {
      const reason = progressError(snapshot.error)
      return reason ? `视频生成失败：${reason}` : '视频生成失败。'
    }
    default:
      throw new RangeError(`formatProgressText: 未知状态 ${String((snapshot as { status?: unknown }).status)}`)
  }
}

export function formatNoActiveJobText(): string {
  return '当前没有正在生成或排队的视频任务。'
}

export const formatProgress = formatProgressText
export const noActiveJobText = formatNoActiveJobText
