/** User-facing terminal failure notification. Kept pure so wording can be unit-tested. */

import type { JobRecord } from './types'

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message
  }
  return String(error ?? '未知错误')
}

/** Short, single-line technical detail with likely credentials/query strings stripped. */
export function conciseTechnicalFailure(error: unknown, limit = 220): string {
  let text = errorText(error)
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/https?:\/\/[^\s"'<>]+/g, url => {
      try {
        const parsed = new URL(url)
        return `${parsed.origin}${parsed.pathname}`
      } catch {
        return '[链接]'
      }
    })
    .replace(/\b(cookie|token|authorization|password|secret)\b\s*[:=]\s*[^\s,;]+/gi, '$1=[已隐藏]')
    .replace(/\s+/g, ' ')
    .trim()
  if (text.length > limit) text = `${text.slice(0, limit - 1)}…`
  return text || '未知错误'
}

/** Translate common render/audio failures into an actionable reason; always returns text. */
export function describeGenerationFailure(error: unknown): string {
  const raw = errorText(error)
  if (/43\.5\s*秒.*trial|trial clip|only\s+(?:a\s+)?43\.5|试听片段.{0,30}(?:拒绝|完整时长)/i.test(raw)) {
    return '第三方音源只返回了 43.5 秒试听片段，没有取得完整音频。通常是本机音乐服务管理员登录态失效，或账号没有该曲完整播放权限；请管理员发送 /smadmin status 检查并重新登录。'
  }
  if (/RENDER_TIMEOUT|exceeded render\.timeoutMs/i.test(raw)) {
    return '渲染超过配置的超时时间，任务已终止。可尝试降低 fps / 分辨率或换较轻的样式后重试。'
  }
  if (/RENDER_WORKER_CRASHED|render worker exited code=/i.test(raw)) {
    return `渲染 Worker 异常退出（${conciseTechnicalFailure(raw)}）。请查看服务日志后重试；若反复出现可降低分辨率或 fps。`
  }
  if (/FFMPEG_STDIN_CLOSED/i.test(raw)) {
    return 'FFmpeg 编码进程提前退出，成片没有写完（FFMPEG_STDIN_CLOSED）。请检查磁盘空间、音频源和 FFmpeg 日志后重试。'
  }
  if (/FFMPEG_|TRANSCODE_FAILED|ffprobe|ffmpeg/i.test(raw)) {
    return `FFmpeg 音频/视频处理失败（${conciseTechnicalFailure(raw)}）。请检查磁盘空间、音频源和 FFmpeg 后重试。`
  }
  if (/ENOSPC|no space left on device/i.test(raw)) return '渲染磁盘空间不足，成片无法写入。请清理磁盘后重试。'
  if (/EACCES|EPERM|permission denied/i.test(raw)) return '渲染文件写入权限不足。请检查数据目录权限后重试。'
  if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|UND_ERR_|socket hang up/i.test(raw)) {
    return `下载音频或渲染依赖时网络失败（${conciseTechnicalFailure(raw)}）。请检查音源/网络后重试。`
  }
  if (/FoliaRenderError|FoliaRender|configure-failed|render timed out|browser|Chromium|Playwright/i.test(raw)) {
    return `Folia 渲染引擎出错（${conciseTechnicalFailure(raw)}）。请查看服务日志；可先换一个样式重试。`
  }
  return `渲染引擎返回错误：${conciseTechnicalFailure(raw)}`
}

function jobTitle(job: JobRecord): string {
  const song = job.payload.song as { title?: unknown } | undefined
  const title = typeof song?.title === 'string' ? song.title.trim() : ''
  return title || '未知歌曲'
}

function jobStyle(job: JobRecord): string {
  const style = job.payload.style as { label?: unknown } | undefined
  if (typeof style?.label === 'string' && style.label.trim()) return style.label.trim()
  return typeof job.payload.styleMode === 'string' ? job.payload.styleMode : '未知样式'
}

/** Complete message sent to the originating group/channel after a terminal generation failure. */
export function buildGenerationFailureNotice(job: JobRecord, error: unknown): string {
  const refund = job.billingState === 'refunded' && job.charged
    ? '已自动退回 1 次，本次不扣次数。'
    : '本任务未扣次数。'
  const trial = Math.max(0, Number(job.payload.trialSeconds) || 0)
  return [
    `❌ ${trial > 0 ? `${trial} 秒试渲染` : '视频生成'}失败`,
    `歌曲：${jobTitle(job)}　样式：${jobStyle(job)}`,
    `原因：${describeGenerationFailure(error)}`,
    `${refund}（任务 ${job.id.slice(-8)}；可修复原因后重新点歌生成）`,
  ].join('\n')
}
