import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isAdminSession, sessionAuthority } from '../../src/index'

test('smadmin authorization follows persisted Koishi authority (screenshot admin authority=5) as well as owner overrides', () => {
  const ctx = { config: { owner: ['configured-owner'] } } as any
  const dbAdmin = { userId: 'qq-user', user: { authority: 5 } }
  const flatAdmin = { userId: 'qq-user-2', authority: 5 }
  const normal = { userId: 'normal-user', user: { authority: 1 } }
  assert.equal(sessionAuthority(dbAdmin), 5)
  assert.equal(sessionAuthority(flatAdmin), 5)
  assert.equal(sessionAuthority(normal), 1)
  assert.equal(sessionAuthority({}), 0)
  assert.equal(isAdminSession(ctx, dbAdmin, 5), true)
  assert.equal(isAdminSession(ctx, flatAdmin, 5), true)
  assert.equal(isAdminSession(ctx, normal, 5), false)
  assert.equal(isAdminSession(ctx, { userId: 'configured-owner', user: { authority: 1 } }, 5), true, 'owner list remains accepted')
  assert.equal(isAdminSession(ctx, { userId: 'other', authority: 4 }, 5), false)
  assert.equal(isAdminSession(ctx, { userId: 'other', authority: 4 }, 4), true, 'threshold is configurable')
})
