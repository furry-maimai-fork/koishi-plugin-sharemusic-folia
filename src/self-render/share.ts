/** Disk-backed one-song links for the public browser self-renderer. */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Song } from '../music/types'

export interface SelfRenderShare {
  version: 1
  createdAt: number
  expiresAt: number
  song: Song
  lyrics: unknown[]
  styles: Array<{ mode: string; label: string }>
  coverDataUrl?: string
  /** Cloud DualTheme (including wordColors) for the original Lite keyword highlight pipeline. */
  theme?: { light: Record<string, unknown>; dark: Record<string, unknown> }
}

export interface SelfRenderShareInput {
  song: Song
  lyrics: unknown[]
  styles: Array<{ mode: string; label: string }>
  cover?: Buffer
  theme?: { light: Record<string, unknown>; dark: Record<string, unknown> }
}

export class SelfRenderShareStore {
  constructor(
    private readonly dir: string,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {
    fs.mkdirSync(dir, { recursive: true })
  }

  private fileOf(token: string): string | undefined {
    if (!/^[a-f0-9]{32,96}$/.test(token)) return undefined
    return path.join(this.dir, `${token}.json`)
  }

  save(input: SelfRenderShareInput): { token: string; share: SelfRenderShare } {
    const token = randomBytes(24).toString('hex')
    const now = this.now()
    const cover = input.cover
    const coverDataUrl = cover && cover.length <= 6 * 1024 * 1024 && cover[0] === 0xff && cover[1] === 0xd8
      ? `data:image/jpeg;base64,${cover.toString('base64')}`
      : cover && cover.length <= 6 * 1024 * 1024 && cover[0] === 0x89 && cover[1] === 0x50
        ? `data:image/png;base64,${cover.toString('base64')}`
        : undefined
    const share: SelfRenderShare = {
      version: 1,
      createdAt: now,
      expiresAt: now + this.ttlMs,
      song: input.song,
      lyrics: input.lyrics,
      styles: input.styles,
      coverDataUrl,
      ...(input.theme ? { theme: input.theme } : {}),
    }
    const target = path.join(this.dir, `${token}.json`)
    const pending = `${target}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`
    fs.writeFileSync(pending, JSON.stringify(share), 'utf-8')
    fs.renameSync(pending, target)
    this.prune()
    return { token, share }
  }

  read(token: string): SelfRenderShare | undefined {
    const file = this.fileOf(token)
    if (!file) return undefined
    try {
      const share = JSON.parse(fs.readFileSync(file, 'utf-8')) as SelfRenderShare
      if (!share || share.version !== 1 || share.expiresAt <= this.now()) {
        try { fs.unlinkSync(file) } catch { /* already gone */ }
        return undefined
      }
      return share
    } catch {
      return undefined
    }
  }

  /** Best-effort removal of expired link files; links are unguessable and only contain public song metadata. */
  prune(): void {
    try {
      for (const name of fs.readdirSync(this.dir)) {
        if (!name.endsWith('.json')) continue
        const file = path.join(this.dir, name)
        try {
          const share = JSON.parse(fs.readFileSync(file, 'utf-8')) as SelfRenderShare
          if (share.expiresAt <= this.now()) fs.unlinkSync(file)
        } catch { /* leave foreign/incomplete files alone */ }
      }
    } catch { /* best effort */ }
  }
}
