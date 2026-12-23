import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeDeliveryError, isQqGroupFileLimitError } from '../../src/delivery/diagnose'

test('empty-message AggregateError exposes nested QQ adapter error codes instead of blank logs', () => {
  const adapterError = Object.assign(new Error('QQ 消息发送失败 [22009] 主动消息失败'), {
    code: 22009,
    response: { status: 400, data: { message: 'bad request trace=abc' } },
  })
  const aggregate = new AggregateError([adapterError])
  assert.equal(aggregate.message, '')
  const text = describeDeliveryError(aggregate)
  assert.match(text, /AggregateError: \(empty message\)/)
  assert.match(text, /code=22009/)
  assert.match(text, /http=400/)
  assert.match(text, /QQ 消息发送失败 \[22009\]/)
  assert.match(text, /upstream=bad request trace=abc/)
})

test('delivery diagnostics redact signed query parameters and bot tokens, and survive circular causes', () => {
  const error: any = new Error('PUT https://example.com/file?sign=secret-sign&ticket=secret-ticket failed using QQBot secret-token-1234567890')
  error.cause = error
  const text = describeDeliveryError(error)
  assert.match(text, /sign=…/)
  assert.match(text, /ticket=…/)
  assert.ok(!text.includes('secret-sign'))
  assert.ok(!text.includes('secret-token-1234567890'))
  assert.match(text, /QQBot …/)
  assert.match(text, /circular error/)
  assert.match(describeDeliveryError(undefined), /undefined/)
})

test('nested QQ 40093003 group-file quota rejection is recognized through an empty AggregateError', () => {
  const error = new AggregateError([new Error('QQ 消息发送失败 [40093003] 群文件超过上限')])
  assert.equal(error.message, '')
  assert.equal(isQqGroupFileLimitError(error), true)
  assert.equal(isQqGroupFileLimitError({ cause: { code: 40093003, message: '群文件超过上限' } }), true)
  assert.equal(isQqGroupFileLimitError(new Error('QQ 消息发送失败 [22009] 主动消息失败')), false)
})
