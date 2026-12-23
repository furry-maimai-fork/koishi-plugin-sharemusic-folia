import assert from 'node:assert/strict'
import { test } from 'node:test'
import { h } from 'koishi'
import { isQqGroupFileLimitError } from '../../src/delivery/diagnose'
import { buildFfmpegArgs } from '../../src/render/video'
import {
  DEFAULT_FFMPEG_PRESET,
  DEFAULT_TRANSCODE_PROFILES,
  buildFfmpegBitrateArgs,
  buildFfmpegTranscodeArgs,
  buildScaleFilter,
  calculateBitrateBudget,
  computeBitrateBudget,
  deriveRetryBitrateBudget,
  planTranscodeBudget,
  resolveBitrateBudget,
  retryBitrateBudget,
} from '../../src/delivery/bitrate'
import {
  DeliveryHardLimitError,
  TranscodeRequiredError,
  buildDeliveryElement,
  deliverMedia,
  isFilePlan,
  isVideoPlan,
  sendDelivery,
  sessionSender,
  type DeliverySender,
} from '../../src/delivery/koishi'
import {
  QQ_FILE_FILE_TYPE,
  QQ_FILE_HARD_LIMIT_BYTES,
  QQ_VIDEO_FILE_TYPE,
  QQ_VIDEO_SOFT_LIMIT_BYTES,
  describeDeliveryPlan,
  isSendablePlan,
  normalizeMp4Filename,
  planDelivery,
  type DeliveryPlan,
} from '../../src/delivery/plan'

test('QQ 上限使用保守的十进制字节边界', () => {
  assert.equal(QQ_VIDEO_SOFT_LIMIT_BYTES, 30_000_000)
  assert.equal(QQ_FILE_HARD_LIMIT_BYTES, 200_000_000)
  assert.equal(QQ_VIDEO_FILE_TYPE, 2)
  assert.equal(QQ_FILE_FILE_TYPE, 4)
  assert.notEqual(QQ_VIDEO_SOFT_LIMIT_BYTES, 30 * 1024 * 1024)
  assert.notEqual(QQ_FILE_HARD_LIMIT_BYTES, 200 * 1024 * 1024)
})

test('planDelivery 在 30MB 与 200MB 的四个边界及外侧取值正确', () => {
  const expected: Array<[number, DeliveryPlan['action'], number | null]> = [
    [1, 'video', 2],
    [29_999_999, 'video', 2],
    [30_000_000, 'video', 2],
    [30_000_001, 'file', 4],
    [199_999_999, 'file', 4],
    [200_000_000, 'file', 4],
    [200_000_001, 'transcode', null],
  ]
  for (const [bytes, action, fileType] of expected) {
    const plan = planDelivery(bytes)
    assert.equal(plan.action, action, `bytes=${bytes}`)
    assert.equal(plan.fileType, fileType, `bytes=${bytes}`)
    assert.equal(plan.bytes, bytes)
    assert.equal(plan.filename, 'sharemusic-folia.mp4')
    assert.equal(plan.limitBytes, action === 'video' ? 30_000_000 : 200_000_000)
  }
})

test('planDelivery 接受对象输入并明确保留/补齐 .mp4 文件名', () => {
  const file = planDelivery({ bytes: 30_000_001, filename: 'D:\\renders\\我的歌.MP4' })
  assert.equal(file.action, 'file')
  assert.equal(file.filename, '我的歌.MP4')
  assert.equal(planDelivery({ bytes: 30_000_001, filename: 'song.name' }).filename, 'song.name.mp4')
  assert.equal(planDelivery(31_000_000, { filename: '/tmp/out/song.mp4' }).filename, 'song.mp4')
  assert.equal(normalizeMp4Filename('song...'), 'song.mp4')
  assert.equal(normalizeMp4Filename('   '), 'sharemusic-folia.mp4')

  const tooBig = planDelivery({ bytes: 200_000_001, filename: 'full.mp4' })
  assert.equal(tooBig.action, 'transcode')
  assert.equal(tooBig.fileType, null)
  assert.equal(tooBig.filename, 'full.mp4')
  assert.equal(tooBig.targetBytes, 200_000_000)
  assert.equal(isSendablePlan(tooBig), false)
  assert.match(describeDeliveryPlan(tooBig), /transcode required/)
})

test('planDelivery 拒绝非正/非整数/非有限字节数', () => {
  for (const bytes of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => planDelivery(bytes), RangeError, `bytes=${bytes}`)
  }
})

test('buildDeliveryElement：视频走 h(video)，超 30MB 走带 filename 的 h(file)', () => {
  const small = planDelivery(30_000_000)
  const video = buildDeliveryElement(small, 'C:\\renders\\small.mp4')
  assert.equal(isVideoPlan(small), true)
  assert.deepEqual({ type: video.type, attrs: video.attrs, children: video.children }, {
    type: 'video',
    attrs: { src: 'C:\\renders\\small.mp4' },
    children: [],
  })

  const large = planDelivery({ bytes: 30_000_001, filename: 'large.song.mp4' })
  const file = buildDeliveryElement(large, 'C:\\renders\\large.song.mp4')
  assert.equal(isFilePlan(large), true)
  assert.deepEqual({ type: file.type, attrs: file.attrs, children: file.children }, {
    type: 'file',
    attrs: { src: 'C:\\renders\\large.song.mp4', filename: 'large.song.mp4' },
    children: [],
  })
  assert.equal((file.attrs.filename as string).endsWith('.mp4'), true)

  assert.throws(() => buildDeliveryElement(planDelivery(200_000_001), 'too-big.mp4'), TranscodeRequiredError)
  assert.throws(() => buildDeliveryElement(small, '  '), TypeError)
})

test('deliverMedia 注入 sender：30,000,000 发视频，30,000,001 发显式 .mp4 文件', async () => {
  const sent: Array<{ element: h; action: string }> = []
  const sender: DeliverySender<string> = (element, plan) => {
    sent.push({ element, action: plan.action })
    return `message-${sent.length}`
  }

  const videoResult = await deliverMedia({
    src: 'C:\\out\\at-limit.mp4',
    bytes: 30_000_000,
    filename: 'at-limit.mp4',
    send: sender,
  })
  assert.equal(videoResult.sent, 'message-1')
  assert.equal(videoResult.plan.action, 'video')
  assert.equal(videoResult.element.type, 'video')
  assert.deepEqual(videoResult.element.attrs, { src: 'C:\\out\\at-limit.mp4' })
  assert.equal(videoResult.transcodes, 0)

  const fileResult = await deliverMedia({
    src: 'C:\\out\\over-limit.mp4',
    bytes: 30_000_001,
    filename: 'over-limit.mp4',
    send: sender,
  })
  assert.equal(fileResult.sent, 'message-2')
  assert.equal(fileResult.plan.action, 'file')
  assert.equal(fileResult.element.type, 'file')
  assert.equal(fileResult.element.attrs.src, 'C:\\out\\over-limit.mp4')
  assert.equal(fileResult.element.attrs.filename, 'over-limit.mp4')
  assert.deepEqual(sent.map((item) => item.action), ['video', 'file'])
})

test('deliverMedia：>200MB 先转码，按实际 bytes 重查后选择 file 或 video 元素', async () => {
  const requests: Array<{ src: string; bytes: number; attempt: number; action: string }> = []
  const sent: h[] = []
  const result = await deliverMedia({
    src: 'C:\\out\\original.mp4',
    bytes: 200_000_001,
    filename: 'song.mp4',
    transcode: async (request) => {
      requests.push({ src: request.src, bytes: request.bytes, attempt: request.attempt, action: request.plan.action })
      return { src: 'C:\\out\\compressed.mp4', bytes: 199_000_000, filename: 'compressed' }
    },
    send: (element) => { sent.push(element); return 42 },
  })

  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0], { src: 'C:\\out\\original.mp4', bytes: 200_000_001, attempt: 1, action: 'transcode' })
  assert.equal(result.transcodes, 1)
  assert.equal(result.sent, 42)
  assert.equal(result.plan.action, 'file')
  assert.equal(result.element.type, 'file')
  assert.equal(result.element.attrs.src, 'C:\\out\\compressed.mp4')
  assert.equal(result.element.attrs.filename, 'compressed.mp4')
  assert.equal(result.filename, 'compressed.mp4')
  assert.equal(result.bytes, 199_000_000)

  sent.length = 0
  const videoResult = await deliverMedia({
    src: 'original.mp4',
    bytes: 999_000_000,
    filename: 'original.mp4',
    transcode: async () => ({ src: 'small.mp4', bytes: 25_000_000 }),
    send: (element) => { sent.push(element); return true },
  })
  assert.equal(videoResult.transcodes, 1)
  assert.equal(videoResult.plan.action, 'video')
  assert.equal(videoResult.element.type, 'video')
  assert.equal(videoResult.filename, 'original.mp4')
  assert.deepEqual(sent.map((element) => element.type), ['video'])
})

test('deliverMedia：转码后仍超限会重试，超过最大次数抛 DeliveryHardLimitError', async () => {
  const requests: number[] = []
  let sent = 0
  await assert.rejects(
    deliverMedia({
      src: 'original.mp4',
      bytes: 500_000_000,
      filename: 'original.mp4',
      maxTranscodeAttempts: 2,
      transcode: async (request) => {
        requests.push(request.attempt)
        return { src: `retry-${request.attempt}.mp4`, bytes: 200_000_001 }
      },
      send: () => { sent += 1 },
    }),
    (caught: unknown) => {
      assert.ok(caught instanceof DeliveryHardLimitError)
      assert.equal(caught.attempts, 2)
      assert.equal(caught.plan.bytes, 200_000_001)
      assert.equal(caught.plan.limitBytes, 200_000_000)
      assert.equal(caught.src, 'retry-2.mp4')
      return true
    },
  )
  assert.deepEqual(requests, [1, 2])
  assert.equal(sent, 0)
})

test('deliverMedia：无转码器/零次转码/非法转码产物均明确失败且不发送', async () => {
  let sent = 0
  await assert.rejects(
    deliverMedia({ src: 'too-big.mp4', bytes: 200_000_001, send: () => { sent += 1 } }),
    (caught: unknown) => caught instanceof TranscodeRequiredError
      && caught.plan.action === 'transcode'
      && caught.src === 'too-big.mp4',
  )

  let called = 0
  await assert.rejects(
    deliverMedia({
      src: 'too-big.mp4',
      bytes: 200_000_001,
      maxTranscodeAttempts: 0,
      transcode: async () => {
        called += 1
        return { src: 'unused.mp4', bytes: 1 }
      },
      send: () => { sent += 1 },
    }),
    DeliveryHardLimitError,
  )
  assert.equal(called, 0)

  for (const badBytes of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(
      deliverMedia({
        src: 'too-big.mp4',
        bytes: 200_000_001,
        transcode: async () => ({ src: 'bad.mp4', bytes: badBytes }),
        send: () => { sent += 1 },
      }),
      TypeError,
    )
  }
  await assert.rejects(
    deliverMedia({
      src: 'too-big.mp4',
      bytes: 200_000_001,
      transcode: async () => ({ src: ' ', bytes: 1 }),
      send: () => { sent += 1 },
    }),
    TypeError,
  )
  assert.equal(sent, 0)
  await assert.rejects(
    deliverMedia({ src: 'x.mp4', bytes: 1, send: undefined as unknown as DeliverySender }),
    TypeError,
  )
  await assert.rejects(deliverMedia({ src: '', bytes: 1, send: () => undefined }), TypeError)
  await assert.rejects(
    deliverMedia({ src: 'x.mp4', bytes: 1, maxTranscodeAttempts: -1, send: () => undefined }),
    RangeError,
  )
})

test('sessionSender 把 session.send 包成可注入 sender，sendDelivery 为 deliverMedia 别名', async () => {
  assert.equal(sendDelivery, deliverMedia)
  const observed: h[] = []
  const session = {
    send(content: h) {
      observed.push(content)
      return ['msg-id']
    },
  }
  const result = await deliverMedia({
    src: 'local.mp4',
    bytes: 31_000_000,
    filename: 'local.mp4',
    send: sessionSender(session),
  })
  assert.equal(result.sent[0], 'msg-id')
  assert.equal(observed.length, 1)
  assert.equal(observed[0].type, 'file')

  const directSender = sessionSender(session)
  const element = h('video', { src: 'another.mp4' })
  const plan = planDelivery(1)
  assert.deepEqual(await directSender(element, plan as never), ['msg-id'])
  assert.equal(observed.length, 2)
})

test('calculateBitrateBudget：默认留 5% 体积余量、1% 容器开销并先扣音频', () => {
  const budget = calculateBitrateBudget({ durationSeconds: 3600 })
  assert.equal(budget.maxBytes, 200_000_000)
  assert.equal(budget.targetBytes, 190_000_000)
  assert.equal(budget.sizeHeadroomRatio, 0.05)
  assert.equal(budget.containerOverheadRatio, 0.01)
  assert.equal(budget.audioBitrateBps, 128_000)
  assert.equal(budget.audioBits, 460_800_000)
  assert.equal(budget.videoBitrateBps, 290_000)
  assert.equal(budget.totalBitrateBps, 418_000)
  assert.equal(budget.videoBits, 290_000 * 3600)
  assert.equal(budget.estimatedOutputBytes, 190_000_000)
  assert.ok(budget.estimatedOutputBytes <= budget.targetBytes)
  assert.ok(budget.targetBytes <= budget.maxBytes)
  assert.equal(budget.feasible, true)
  assert.equal(budget.reason, null)
  assert.equal(computeBitrateBudget, calculateBitrateBudget)
  assert.equal(planTranscodeBudget, resolveBitrateBudget)
})

test('calculateBitrateBudget：应用视频 cap、标记不可行并校验参数', () => {
  const capped = calculateBitrateBudget({ durationSeconds: 60, videoBitrateCapBps: 8_000_000 })
  assert.equal(capped.videoBitrateBps, 8_000_000)
  assert.equal(capped.videoBitrateCapBps, 8_000_000)
  assert.equal(capped.videoBitrateCapped, true)
  assert.equal(capped.feasible, true)
  assert.ok(capped.estimatedOutputBytes <= capped.targetBytes)

  const tooLong = calculateBitrateBudget({ durationSeconds: 100_000 })
  assert.equal(tooLong.videoBitrateBps, 0)
  assert.equal(tooLong.feasible, false)
  assert.equal(tooLong.reason, 'video-bitrate-below-minimum')

  const explicitMin = calculateBitrateBudget({ durationSeconds: 3600, minVideoBitrateBps: 300_000 })
  assert.equal(explicitMin.feasible, false)
  assert.equal(explicitMin.videoBitrateBps, 290_000)

  for (const durationSeconds of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => calculateBitrateBudget({ durationSeconds }), RangeError)
  }
  assert.throws(() => calculateBitrateBudget({ durationSeconds: 1, maxBytes: 0 }), RangeError)
  assert.throws(() => calculateBitrateBudget({ durationSeconds: 1, audioBitrateBps: -1 }), RangeError)
  assert.throws(() => calculateBitrateBudget({ durationSeconds: 1, minVideoBitrateBps: -1 }), RangeError)
  assert.throws(() => calculateBitrateBudget({ durationSeconds: 1, videoBitrateCapBps: 0 }), RangeError)
  assert.throws(() => calculateBitrateBudget({ durationSeconds: 1, sizeHeadroomRatio: 1 }), RangeError)
  assert.throws(() => calculateBitrateBudget({ durationSeconds: 1, containerOverheadRatio: -0.1 }), RangeError)
  assert.throws(() => calculateBitrateBudget({ durationSeconds: 1, maxBytes: 1 }), RangeError)
})

test('resolveBitrateBudget：高画质可行时选第一档，否则自动 fallback 到较低 profile', () => {
  const ample = resolveBitrateBudget({ durationSeconds: 600 })
  assert.equal(ample.ok, true)
  assert.equal(ample.profile?.id, '720p30')
  assert.equal(ample.fallbackUsed, false)
  assert.equal(ample.attempts.length, 1)
  assert.equal(ample.budget.videoBitrateCapped, false)

  const oneHour = resolveBitrateBudget({ durationSeconds: 3600 })
  assert.equal(oneHour.ok, true)
  assert.equal(oneHour.profile?.id, '480p24')
  assert.equal(oneHour.fallbackUsed, true)
  assert.equal(oneHour.attempts.length, 3)
  assert.deepEqual(oneHour.attempts.map((item) => item.feasible), [false, false, true])
  assert.equal(oneHour.budget.videoBitrateBps, 322_000)
  assert.equal(oneHour.budget.audioBitrateBps, 96_000)

  const impossible = resolveBitrateBudget({ durationSeconds: 14_400 })
  assert.equal(impossible.ok, false)
  assert.equal(impossible.profile, null)
  assert.equal(impossible.budget, null)
  assert.equal(impossible.fallbackUsed, true)
  assert.equal(impossible.attempts.length, DEFAULT_TRANSCODE_PROFILES.length)
  assert.equal(impossible.attempts.every((item) => !item.feasible), true)
  assert.throws(() => resolveBitrateBudget({ durationSeconds: 60, profiles: [] }), RangeError)
  assert.throws(() => resolveBitrateBudget({ durationSeconds: 0 }), RangeError)
})

test('ffmpeg 码率参数包含平均码率、峰值、缓冲区和音频码率；不可行预算拒绝构造', () => {
  const budget = calculateBitrateBudget({ durationSeconds: 3600 })
  assert.deepEqual(buildFfmpegBitrateArgs(budget), [
    '-b:v', '290000',
    '-maxrate:v', '304500',
    '-bufsize:v', '609000',
    '-b:a', '128000',
  ])
  const infeasible = calculateBitrateBudget({ durationSeconds: 100_000 })
  assert.throws(() => buildFfmpegBitrateArgs(infeasible), RangeError)
})

test('buildFfmpegTranscodeArgs：libx264+AAC+faststart，含 profile 缩放/fps 与两遍编码参数', () => {
  const resolved = resolveBitrateBudget({ durationSeconds: 3600 })
  assert.equal(resolved.ok, true)
  const profile = resolved.profile!
  const budget = resolved.budget!
  const scale = buildScaleFilter(profile)
  assert.equal(scale, "scale=w='min(iw,854)':h='min(ih,480)':force_original_aspect_ratio=decrease:force_divisible_by=2")

  const args = buildFfmpegTranscodeArgs({
    input: 'input.mp4',
    output: 'output.mp4',
    budget,
    profile,
  })
  assert.deepEqual(args.slice(0, 6), ['-hide_banner', '-y', '-i', 'input.mp4', '-map', '0:v:0'])
  assert.ok(args.includes('-map'))
  assert.equal(args[args.indexOf('-map', 5) + 1], '0:a?')
  assert.equal(args[args.indexOf('-vf') + 1], `${scale},fps=24`)
  assert.deepEqual(args.slice(args.indexOf('-c:v'), args.indexOf('-c:v') + 4), ['-c:v', 'libx264', '-preset', DEFAULT_FFMPEG_PRESET])
  assert.equal(args[args.indexOf('-pix_fmt') + 1], 'yuv420p')
  assert.equal(args[args.indexOf('-b:v') + 1], '322000')
  assert.equal(args[args.indexOf('-maxrate:v') + 1], '338100')
  assert.equal(args[args.indexOf('-bufsize:v') + 1], '676200')
  assert.equal(args[args.indexOf('-b:a') + 1], '96000')
  assert.deepEqual(args.slice(args.indexOf('-c:a'), args.indexOf('-c:a') + 2), ['-c:a', 'aac'])
  assert.equal(args[args.indexOf('-ar') + 1], '48000')
  assert.equal(args[args.indexOf('-ac') + 1], '2')
  assert.equal(args[args.indexOf('-movflags') + 1], '+faststart')
  assert.equal(args[args.length - 1], 'output.mp4')

  const pass1 = buildFfmpegTranscodeArgs({
    input: 'input.mp4',
    output: 'NUL',
    budget,
    profile,
    pass: 1,
    passLogFile: 'ffmpeg2pass',
    preset: 'medium',
  })
  assert.equal(pass1[pass1.indexOf('-preset') + 1], 'medium')
  assert.equal(pass1[pass1.indexOf('-pass') + 1], '1')
  assert.equal(pass1[pass1.indexOf('-passlogfile') + 1], 'ffmpeg2pass')
  assert.ok(pass1.includes('-an'))
  assert.equal(pass1.includes('-c:a'), false)
  assert.equal(pass1[pass1.length - 1], 'NUL')

  const pass2 = buildFfmpegTranscodeArgs({ input: 'input.mp4', output: 'output.mp4', budget, profile, pass: 2 })
  assert.equal(pass2[pass2.indexOf('-pass') + 1], '2')
  assert.equal(pass2.includes('-an'), false)
  assert.equal(pass2.includes('-c:a'), true)

  assert.throws(() => buildFfmpegTranscodeArgs({ input: '', output: 'x.mp4', budget }), RangeError)
  assert.throws(() => buildFfmpegTranscodeArgs({ input: 'a.mp4', output: '', budget }), RangeError)
  assert.throws(
    () => buildFfmpegTranscodeArgs({ input: 'a.mp4', output: 'b.mp4', budget, pass: 3 as never }),
    RangeError,
  )
})

test('retryBitrateBudget 按实际超限比例缩小预算；未超限原样返回；缩得过低标不可行', () => {
  const initial = calculateBitrateBudget({ durationSeconds: 600 })
  assert.equal(retryBitrateBudget(initial, 190_000_000), initial)
  assert.equal(retryBitrateBudget(initial, 199_000_000), initial)

  const retried = retryBitrateBudget(initial, 210_000_000)
  assert.ok(retried.targetBytes < initial.targetBytes)
  assert.ok(retried.maxBytes < initial.maxBytes)
  assert.ok(retried.videoBitrateBps < initial.videoBitrateBps)
  assert.ok(retried.estimatedOutputBytes <= retried.targetBytes)
  assert.equal(retried.feasible, true)
  assert.equal(deriveRetryBitrateBudget, retryBitrateBudget)

  const custom = retryBitrateBudget(initial, 210_000_000, { audioBitrateBps: 64_000, safetyFactor: 0.9 })
  assert.equal(custom.audioBitrateBps, 64_000)
  assert.ok(custom.targetBytes < retried.targetBytes)

  const starved = retryBitrateBudget(initial, 2_000_000_000)
  assert.equal(starved.feasible, false)
  assert.equal(starved.reason, 'video-bitrate-below-minimum')

  assert.throws(() => retryBitrateBudget(initial, 0), RangeError)
  assert.throws(() => retryBitrateBudget(initial, 210_000_000, { safetyFactor: 1.2 }), RangeError)
  assert.throws(() => retryBitrateBudget(initial, 210_000_000, { safetyFactor: 0 }), RangeError)
})

test('QQ 40093003 quota error: a >30MB file card is compressed and re-sent as a real video message', async () => {
  const sent: Array<{ type: string; src: string }> = []
  const requests: any[] = []
  const groupFileQuota = new AggregateError([new Error('QQ 消息发送失败 [40093003] 群文件超过上限')])
  const result = await deliverMedia({
    src: 'D:\\out\\original-38mb.mp4',
    bytes: 38_023_062,
    filename: 'song.mp4',
    transcode: async request => {
      requests.push({ ...request })
      return { src: 'D:\\out\\recovered-25mb.mp4', bytes: 25_000_000 }
    },
    send: (element, plan) => {
      sent.push({ type: element.type!, src: String(element.attrs.src) })
      if (plan.action === 'file') throw groupFileQuota
      return ['message-id']
    },
  })
  assert.equal(requests.length, 1)
  assert.equal(requests[0].reason, 'qq-group-file-limit')
  assert.equal(requests[0].maxBytes, QQ_VIDEO_SOFT_LIMIT_BYTES)
  assert.equal(requests[0].attempt, 1)
  assert.equal(requests[0].plan.action, 'file')
  assert.deepEqual(sent.map(item => item.type), ['file', 'video'])
  assert.equal(sent[1].src, 'D:\\out\\recovered-25mb.mp4')
  assert.equal(result.plan.action, 'video')
  assert.equal(result.element.type, 'video')
  assert.equal(result.transcodes, 1)
  assert.equal(result.bytes, 25_000_000)
})

test('unrelated send failures are not misclassified as quota errors and are not transcoded', async () => {
  let transcodeCalls = 0
  const original = new Error('QQ 消息发送失败 [850031] 上传文件超过大小限制')
  assert.equal(isQqGroupFileLimitError(original), false)
  await assert.rejects(deliverMedia({
    src: 'original-38mb.mp4',
    bytes: 38_023_062,
    filename: 'song.mp4',
    transcode: async () => { transcodeCalls += 1; return { src: 'small.mp4', bytes: 25_000_000 } },
    send: () => { throw original },
  }), error => error === original)
  assert.equal(transcodeCalls, 0)
})

test('quota recovery budget leaves enough headroom under the 30MB video soft limit', () => {
  const resolved = resolveBitrateBudget({ durationSeconds: 164.8, maxBytes: QQ_VIDEO_SOFT_LIMIT_BYTES, sizeHeadroomRatio: 0.16 })
  assert.equal(resolved.ok, true)
  if (resolved.ok) {
    assert.equal(resolved.budget.maxBytes, 30_000_000)
    assert.ok(resolved.budget.targetBytes <= 25_200_000)
    assert.ok(resolved.budget.estimatedOutputBytes <= resolved.budget.targetBytes)
    assert.ok(resolved.budget.estimatedOutputBytes < QQ_VIDEO_SOFT_LIMIT_BYTES)
  }
})

test('trial video args stop both video and audio at five seconds instead of muxing the full soundtrack', () => {
  const base = { audioPath: 'full-audio.wav', durationSec: 5, outputPath: 'trial.mp4', width: 1280, height: 720, fps: 30, ffmpegPath: 'ffmpeg' }
  const trial = buildFfmpegArgs({ ...base, trimToDuration: true }, 150, 'trial.tmp.mp4')
  assert.equal(trial[trial.indexOf('-t') + 1], '5')
  assert.equal(trial[trial.indexOf('-frames:v') + 1], '150')
  const full = buildFfmpegArgs({ ...base, durationSec: 100, trimToDuration: false }, 3000, 'full.tmp.mp4')
  assert.equal(full.includes('-t'), false, 'normal full-song encode arguments are unchanged')
})
