import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from 'koishi'
import { Session } from '@satorijs/core'
import { afterImmediateConfirmation, capturePassiveReply, clonePassiveReply, passiveReplyUsable, revivePassiveReply } from '../../src/delivery/passive'
import { StateStore } from '../../src/core/store'

const NOW = 1_797_969_000_000

function incoming(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    platform: 'qq', selfId: 'bot-openid', channelId: 'group-openid', guildId: 'group-openid', userId: 'member-openid',
    messageId: 'ROBOT1.0_INCOMING_MSG_ID', timestamp: NOW - 500, isDirect: false, seq: 0,
    qq: { t: 'GROUP_AT_MESSAGE_CREATE', id: 'RAW_EVENT_ID', d: { id: 'ROBOT1.0_INCOMING_MSG_ID', author: { member_openid: 'member-openid' } } },
    ...overrides,
  }
}

test('capturePassiveReply stores only serializable QQ msg_id reply fields and reserves confirmation seq', () => {
  const raw = incoming()
  const captured = capturePassiveReply(raw, NOW)!
  assert.deepEqual(captured, {
    platform: 'qq', selfId: 'bot-openid', channelId: 'group-openid', guildId: 'group-openid', userId: 'member-openid',
    isDirect: false, messageId: 'ROBOT1.0_INCOMING_MSG_ID', timestamp: NOW - 500, qq: { t: 'GROUP_AT_MESSAGE_CREATE', id: 'RAW_EVENT_ID' }, seq: 0,
  })
  assert.equal(JSON.stringify(captured).includes('member_openid'), false, 'raw nested event payload is not persisted')
  const reserved = afterImmediateConfirmation(raw, captured)!
  assert.equal(reserved.seq, 1)
  assert.equal(captured.seq, 0, 'reservation returns a copy and does not mutate the original capture')
  // Adapter increments session.seq for each actual send. New video reply then gets seq=2.
  const adapterUsed = clonePassiveReply(reserved)
  adapterUsed.seq += 1
  assert.equal(adapterUsed.seq, 2)
})

test('passive reply snapshots require a recent allowed QQ event, reject active/proactive fallbacks', () => {
  assert.equal(passiveReplyUsable(capturePassiveReply(incoming(), NOW), NOW + 1000), true)
  assert.equal(passiveReplyUsable(capturePassiveReply(incoming({ timestamp: NOW - 3_600_000 }), NOW), NOW), false, 'outside 60-minute window')
  assert.equal(capturePassiveReply(incoming({ platform: 'discord' }), NOW), null)
  assert.equal(capturePassiveReply(incoming({ messageId: undefined }), NOW), null)
  assert.equal(capturePassiveReply(incoming({ qq: { t: 'GROUP_BOT_PERMISSION_CHANGE' } }), NOW), null)
  assert.equal(passiveReplyUsable({ ...capturePassiveReply(incoming(), NOW), timestamp: NOW - 3_600_001 }, NOW), false)
  assert.equal(passiveReplyUsable({ ...capturePassiveReply(incoming(), NOW), timestamp: NOW + 600_000 }, NOW), false)
})

test('StateStore.updateJobPayload persists updated passive msg_seq without losing render payload', () => {
  const store = new StateStore({ dbPath: ':memory:' })
  const flow = store.createFlow({ id: 'flow-passive', scopeKey: 'scope', userKey: 'user', platform: 'qq', channelId: 'group', userId: 'member', stage: 'preview', payload: { song: { title: 'x' } }, now: NOW, ttlMs: 60_000 })
  const { job } = store.submitJob({ flowId: flow.id, expectedVersion: 1, scopeKey: flow.scopeKey, now: NOW, dailyLimit: 3, timezone: 'Asia/Shanghai', perUserPending: 2, queueCapacity: 3, maxAttempts: 2, payloadPatch: { styleMode: 'tilt' } })
  const snapshot = afterImmediateConfirmation(incoming(), capturePassiveReply(incoming(), NOW))!
  store.updateJobPayload(job.id, { passiveReply: snapshot }, NOW + 1)
  snapshot.seq = 4
  const saved = store.updateJobPayload(job.id, { passiveReply: clonePassiveReply(snapshot) }, NOW + 2)
  assert.equal((saved.payload.passiveReply as any).seq, 4)
  assert.deepEqual(saved.payload.song, { title: 'x' })
  assert.equal(saved.payload.styleMode, 'tilt')
  store.close()
})

test('revivePassiveReply rebuilds a real Session with event.channel/guild and transform for qq-crack MessageEncoder', () => {
  const ctx = new Context()
  const bot: any = { ctx, selfId: 'bot-openid', platform: 'qq' }
  bot.session = (event: any = {}) => new Session(bot, event)
  const snapshot = afterImmediateConfirmation(incoming(), capturePassiveReply(incoming(), NOW))!
  const revived = revivePassiveReply(bot, snapshot)
  assert.equal(revived instanceof Session, true)
  assert.equal(typeof revived.transform, 'function', 'base MessageEncoder calls options.session.transform')
  assert.equal(revived.event.channel.id, 'group-openid', 'base MessageEncoder spreads options.session.event.channel')
  assert.equal(revived.event.guild.id, 'group-openid')
  assert.equal(revived.channelId, 'group-openid')
  assert.equal(revived.messageId, 'ROBOT1.0_INCOMING_MSG_ID')
  assert.equal(revived.timestamp, NOW - 500)
  assert.deepEqual(revived.qq, { t: 'GROUP_AT_MESSAGE_CREATE', id: 'RAW_EVENT_ID' })
  assert.equal(revived.seq, 1)
  revived.seq += 1
  assert.equal(snapshot.seq, 1, 'adapter mutates only the revived carrier; caller persists its final seq')
})
