import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StateStore } from '../../src/core/store'
import { KoishiStatePersistence, STATE_ROW_ID, STATE_TABLE } from '../../src/core/koishi-persistence'

function fakeDatabase() {
  const rows = new Map<string, any>()
  return {
    rows,
    model: { extend() {} },
    async get(table: string, query: any) { assert.equal(table, STATE_TABLE); return rows.has(query.id) ? [rows.get(query.id)] : [] },
    async upsert(table: string, items: any[]) { assert.equal(table, STATE_TABLE); for (const item of items) rows.set(item.id, item) },
  }
}

test('state mutations persist into Koishi ctx.database and reload into a fresh store', async () => {
  const db = fakeDatabase()
  const ctx: any = { database: db, model: db.model }
  const store = new StateStore({ dbPath: ':memory:' })
  const persistence = new KoishiStatePersistence(ctx, store, { info() {}, warn() {} })
  assert.equal(await persistence.load(), 'fresh')
  persistence.attach()
  const now = Date.UTC(2026, 11, 24)
  const flow = store.createFlow({ id: 'persisted-flow', scopeKey: 'qq:bot:g:u', userKey: 'u', platform: 'qq', channelId: 'g', userId: 'u', stage: 'preview', payload: { title: 'lyrics' }, now, ttlMs: 600000 })
  store.updateJobPayload // exposed API exists (sanity)
  await persistence.flush()
  assert.equal(db.rows.has(STATE_ROW_ID), true)
  assert.match(db.rows.get(STATE_ROW_ID).data, /persisted-flow/)

  const restored = new StateStore({ dbPath: ':memory:' })
  const reloaded = new KoishiStatePersistence(ctx, restored, { info() {}, warn() {} })
  assert.equal(await reloaded.load(), 'koishi')
  assert.equal(restored.getFlow(flow.id)?.payload.title, 'lyrics')
  restored.close(); store.close()
})
