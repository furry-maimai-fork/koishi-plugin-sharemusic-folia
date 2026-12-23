import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { App } from 'koishi'
import * as plugin from '../../src/index'

test('plugin registers commands and starts/disposes in a real Koishi App', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-koishi-'))
  const app = new App({ baseDir: base })
  const rows = new Map<string, any>()
  const database = {
    async get(_table: string, query: any) { return rows.has(query.id) ? [rows.get(query.id)] : [] },
    async upsert(_table: string, items: any[]) { for (const item of items) rows.set(item.id, item) },
  }
  app.provide('database', database as any)
  app.plugin(plugin as any, {
    dataDir: path.join(base, 'data'),
    mods: { autoWatch: false },
    queue: { pollMs: 150, leaseMs: 5000 },
    render: { maxConcurrent: 1 },
  } as any)
  await app.start()
  await new Promise(resolve => setTimeout(resolve, 250))
  const names = ((app as any).$commander?._commandList ?? []).map((command: any) => command.name)
  for (const name of ['sharemusic', 'smpick', 'smconfirm', 'smtrial', 'smplay', 'smback', 'smstyle', 'smadmin', 'smprogress']) assert.ok(names.includes(name), `missing command ${name}`)
  assert.equal(fs.existsSync(path.join(base, 'data', 'sqlite', 'state.sqlite')), false, 'state is no longer stored in plugin SQLite')
  assert.equal(rows.has('main'), true, 'Koishi database service received state writes')
  assert.ok(fs.existsSync(path.join(base, 'data', 'mods')))
  await app.stop()
  try {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // Windows may hold a short-lived SQLite/log handle after stop; temp directory is outside the repo.
  }
})
