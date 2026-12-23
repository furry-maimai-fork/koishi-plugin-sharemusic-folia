/** Persistence adapter: the state engine runs in memory; durable state lives in Koishi's configured database service. */

import fs from 'node:fs'
import type { Context } from 'koishi'
import { StateStore } from './store'

export const STATE_TABLE = 'sharemusic_folia_state'
export const STATE_ROW_ID = 'main'

export class KoishiStatePersistence {
  private dirty = false
  private saving = false
  private idle: Promise<void> = Promise.resolve()
  private readonly db: any

  constructor(private readonly ctx: Context, private readonly store: StateStore, private readonly logger: Pick<Console, 'warn' | 'info'> = console) {
    this.db = (ctx as any).database
    if (!this.db) throw new Error('DATABASE_SERVICE_REQUIRED')
    ;(ctx as any).model.extend(STATE_TABLE, {
      id: 'string', data: 'text', updatedAt: 'timestamp',
    }, { primary: 'id' })
  }

  /** Load Koishi database state; one-time migrate legacy plugin SQLite file when no row exists yet. */
  async load(legacyDatabasePath?: string): Promise<'koishi' | 'migrated-legacy' | 'fresh'> {
    const rows = await this.db.get(STATE_TABLE, { id: STATE_ROW_ID })
    if (rows?.length && typeof rows[0].data === 'string' && rows[0].data) {
      this.store.restoreState(JSON.parse(rows[0].data))
      return 'koishi'
    }
    if (legacyDatabasePath && fs.existsSync(legacyDatabasePath)) {
      const legacy = new StateStore({ dbPath: legacyDatabasePath })
      try {
        const snapshot = legacy.exportState()
        this.store.restoreState(snapshot)
        await this.write(JSON.stringify(snapshot))
        return 'migrated-legacy'
      } finally { legacy.close() }
    }
    return 'fresh'
  }

  /** Every StateStore transaction schedules a coalesced upsert into ctx.database. */
  attach(): void {
    const original = (this.store as any).tx.bind(this.store)
    ;(this.store as any).tx = (fn: () => any) => {
      const result = original(fn)
      this.schedule()
      return result
    }
  }

  private snapshot(): string { return JSON.stringify(this.store.exportState()) }

  private async write(data: string): Promise<void> {
    await this.db.upsert(STATE_TABLE, [{ id: STATE_ROW_ID, data, updatedAt: new Date() }])
  }

  schedule(): void {
    this.dirty = true
    if (this.saving) return
    this.saving = true
    this.idle = (async () => {
      try {
        while (this.dirty) {
          this.dirty = false
          try { await this.write(this.snapshot()) } catch (error) {
            this.dirty = true
            this.logger.warn('[sharemusic-folia] ctx.database 保存失败，稍后重试：%s', error instanceof Error ? error.message : String(error))
            await new Promise(resolve => setTimeout(resolve, 1000))
          }
        }
      } finally { this.saving = false }
    })()
  }

  async flush(): Promise<void> { this.schedule(); await this.idle }
}
