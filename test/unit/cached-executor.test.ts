import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { Config } from '../../src/config'
import type { JobRecord } from '../../src/core/types'
import type { ExecutionContext, JobExecutor } from '../../src/core/scheduler'
import { ContentAddressedExecutor } from '../../src/render/cached-executor'
import { renderKeyFor } from '../../src/render/render-key'

const config = {
  render: { width: 1280, height: 720, fps: 30, preset: 'veryfast', crf: 24, audioBitrateKbps: 128, background: 'theme' },
} as Config

function job(id: string, payload: Record<string, unknown>): JobRecord {
  return { id, payload } as JobRecord
}
function ctx(j: JobRecord): ExecutionContext {
  const controller = new AbortController()
  return { job: j, owner: 'test', signal: controller.signal, report() {} }
}
const payload = {
  song: { source: 'netease', id: '1', title: 'Song', artists: [{ name: 'Artist' }] },
  lyrics: { lines: [{ fullText: 'Hello', startTime: 1, endTime: 2 }] },
  styleMode: 'tilt', themeSnapshot: { theme: { dark: { accentColor: '#ff0000' } } }, modFingerprint: {},
}

test('content-addressed RenderKey changes when any render input changes', () => {
  const base = renderKeyFor(payload, config)
  assert.match(base, /^[a-f0-9]{64}$/)
  assert.equal(renderKeyFor(structuredClone(payload), config), base)
  assert.notEqual(renderKeyFor({ ...payload, styleMode: 'classic' }, config), base)
  assert.notEqual(renderKeyFor({ ...payload, lyrics: { lines: [] } }, config), base)
  assert.notEqual(renderKeyFor({ ...payload, modFingerprint: { letterpress: '1.0:a' } }, config), base)
  assert.notEqual(renderKeyFor(payload, { ...config, render: { ...config.render, fps: 24 } }), base)
  assert.notEqual(renderKeyFor({ ...payload, themeSnapshot: { theme: { dark: { accentColor: '#00ff00' } } } }, config), base)
})

test('complete artifact is reused and the inner CPU executor is not called twice', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-cache-'))
  const paths = { artifactsDir: root } as any
  let calls = 0
  const inner: JobExecutor = {
    async run(c) {
      calls += 1
      const out = path.join(root, `${c.job.id}.mp4`)
      fs.writeFileSync(out, Buffer.alloc(4096, 7))
      return { resultPath: out, payloadPatch: { sizeBytes: 4096 } }
    },
  }
  const cached = new ContentAddressedExecutor(inner, config, paths)
  const first = await cached.run(ctx(job('job1', payload)))
  assert.equal(calls, 1)
  assert.equal(first.payloadPatch?.cacheHit, false)
  const cacheFile = cached.cachePath(first.payloadPatch?.renderKey as string)
  assert.ok(fs.existsSync(cacheFile))
  const second = await cached.run(ctx(job('job2', structuredClone(payload))))
  assert.equal(calls, 1, 'cache hit must skip the inner render worker entirely')
  assert.equal(second.payloadPatch?.cacheHit, true)
  assert.equal(second.resultPath, cacheFile)
  assert.equal(fs.statSync(second.resultPath!).size, 4096)
  // A different theme is a different artifact and must render again.
  const third = await cached.run(ctx(job('job3', { ...structuredClone(payload), themeSnapshot: { theme: { dark: { accentColor: '#123456' } } } })))
  assert.equal(calls, 2)
  assert.equal(third.payloadPatch?.cacheHit, false)
  fs.rmSync(root, { recursive: true, force: true })
})

test('five-second trial bypasses the full-song cache and cannot overwrite it with a short clip', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-trial-cache-'))
  const paths = { artifactsDir: root } as any
  let calls = 0
  const inner: JobExecutor = {
    async run(c) {
      calls += 1
      const out = path.join(root, `${c.job.id}.mp4`)
      fs.writeFileSync(out, Buffer.alloc(c.job.payload.trialSeconds ? 2048 : 4096, c.job.payload.trialSeconds ? 5 : 7))
      return { resultPath: out, payloadPatch: { durationSec: c.job.payload.trialSeconds ? 5 : 100 } }
    },
  }
  const cached = new ContentAddressedExecutor(inner, config, paths)
  const full = await cached.run(ctx(job('full', payload)))
  const cacheFile = cached.cachePath(full.payloadPatch?.renderKey as string)
  assert.equal(fs.statSync(cacheFile).size, 4096)
  const trial = await cached.run(ctx(job('trial', { ...structuredClone(payload), trialSeconds: 5 })))
  assert.equal(calls, 2, 'trial never returns the cached full song')
  assert.equal(trial.payloadPatch?.cacheHit, undefined)
  assert.equal(fs.statSync(cacheFile).size, 4096, 'full-song cache remains untouched')
  const again = await cached.run(ctx(job('full2', structuredClone(payload))))
  assert.equal(calls, 2)
  assert.equal(again.payloadPatch?.cacheHit, true)
  assert.equal(fs.statSync(again.resultPath).size, 4096)
  fs.rmSync(root, { recursive: true, force: true })
})
