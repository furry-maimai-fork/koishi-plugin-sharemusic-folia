import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGenerationFailureNotice, conciseTechnicalFailure, describeGenerationFailure } from '../../src/core/failure-notice'
import type { JobRecord } from '../../src/core/types'

function job(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: 'job_mxz3u6me_007f3b3675db', flowId: null, userKey: 'u', scopeKey: 's', platform: 'qq', selfId: 'bot', channelId: 'channel', userId: 'user',
    status: 'failed', stage: 'failed', progress: 1, payload: { song: { title: 'Approve Please, Genie!' }, style: { label: '提示词 · prompt' } }, resultPath: null,
    thumbnailPath: null, error: 'Netease returned only a 43.5 秒 trial clip，完整时长约 165 秒.', attempts: 1, maxAttempts: 2,
    leaseOwner: null, leaseExpiresAt: null, charged: true, billingState: 'refunded', createdAt: 1, startedAt: 1, finishedAt: 2, updatedAt: 2, deliveredAt: null,
    ...overrides,
  }
}

test('terminal failure notice names the song/style, explains trial-clip auth issue and states refund', () => {
  const text = buildGenerationFailureNotice(job(), new Error('Netease returned only a 43.5 秒 trial clip，完整时长约 165 秒.'))
  assert.match(text, /^❌ 视频生成失败/)
  assert.match(text, /Approve Please, Genie!/)
  assert.match(text, /提示词 · prompt/)
  assert.match(text, /只返回了 43\.5 秒试听片段/)
  assert.match(text, /\/smadmin status/)
  assert.match(text, /已自动退回 1 次，本次不扣次数/)
  assert.match(text, /81892315|b3675db/)
})

test('render failure mapper always gives an explicit actionable reason', () => {
  assert.match(describeGenerationFailure(new Error('FFMPEG_STDIN_CLOSED')), /FFmpeg 编码进程提前退出/)
  assert.match(describeGenerationFailure(new Error('RENDER_TIMEOUT: job exceeded render.timeoutMs')), /超过配置的超时时间/)
  assert.match(describeGenerationFailure(new Error('RENDER_WORKER_CRASHED: render worker exited code=1 signal=null')), /Worker 异常退出/)
  assert.match(describeGenerationFailure(new Error('FoliaRenderError: configure-failed browser crashed')), /Folia 渲染引擎出错/)
  assert.match(describeGenerationFailure(new Error('ERR_UNKNOWN_SOMETHING')), /ERR_UNKNOWN_SOMETHING/)
  assert.match(describeGenerationFailure(new Error('ENOSPC: no space left on device')), /磁盘空间不足/)
})

test('technical detail redacts query strings/credentials and non-charged jobs do not claim a refund', () => {
  const clean = conciseTechnicalFailure(new Error('GET https://api.example.test/song?token=SECRET failed token=abc123 cookie=xyz'))
  assert.ok(!clean.includes('SECRET') && !clean.includes('abc123') && !clean.includes('cookie=xyz'))
  assert.ok(clean.includes('https://api.example.test/song'))
  const text = buildGenerationFailureNotice(job({ charged: false, billingState: 'none' }), new Error('FFMPEG_STDIN_CLOSED'))
  assert.match(text, /本任务未扣次数/)
  assert.doesNotMatch(text, /已自动退回/)
})
