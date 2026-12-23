import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HttpTransport, systemClock } from '../../src/music/http'
import { MusicError } from '../../src/music/errors'

const timeoutError = () => Object.assign(new TypeError('fetch failed'), {
  cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
})
const okJson = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) })

test('transient fetch failures are retried with backoff and then succeed', async () => {
  let calls = 0
  const http = new HttpTransport({
    fetch: (async () => {
      calls += 1
      if (calls < 3) throw timeoutError()
      return okJson({ ok: true })
    }) as any,
    clock: systemClock,
    timeoutMs: 1000,
    maxRetries: 2,
    retryDelayMs: 1,
  })
  assert.deepEqual(await http.getJson('https://example.test/cloudsearch?keywords=private'), { ok: true })
  assert.equal(calls, 3)
})

test('persistent network failure reports the undici cause code and sanitized URL after retries exhausted', async () => {
  let calls = 0
  const root = timeoutError()
  const http = new HttpTransport({
    fetch: (async () => { calls += 1; throw root }) as any,
    clock: systemClock,
    timeoutMs: 1000,
    maxRetries: 1,
    retryDelayMs: 0,
  })
  await assert.rejects(() => http.getJson('https://example.test/song/url/v1?token=secret-key'), (error: unknown) => {
    assert.ok(error instanceof MusicError)
    assert.equal(error.code, 'network')
    assert.equal(error.cause, root)
    assert.match(error.message, /UND_ERR_CONNECT_TIMEOUT/)
    assert.match(error.message, /https:\/\/example\.test\/song\/url\/v1/)
    assert.ok(!error.message.includes('secret-key'))
    assert.ok(!error.message.includes('?'))
    return true
  })
  assert.equal(calls, 2)
})

test('low-level callers default to one attempt; aborting cancels retry work immediately', async () => {
  let defaults = 0
  const noRetry = new HttpTransport({ fetch: (async () => { defaults += 1; throw timeoutError() }) as any, clock: systemClock, timeoutMs: 1000 })
  await assert.rejects(() => noRetry.getJson('https://example.test/x'), (error: unknown) => error instanceof MusicError && error.code === 'network')
  assert.equal(defaults, 1)

  let abortedCalls = 0
  const controller = new AbortController()
  const aborted = new HttpTransport({
    fetch: (async () => { abortedCalls += 1; controller.abort(); throw timeoutError() }) as any,
    clock: systemClock,
    timeoutMs: 1000,
    maxRetries: 4,
    retryDelayMs: 5000,
  })
  await assert.rejects(() => aborted.getJson('https://example.test/x', { signal: controller.signal }), (error: unknown) => error instanceof MusicError && error.code === 'aborted')
  assert.equal(abortedCalls, 1)
})
