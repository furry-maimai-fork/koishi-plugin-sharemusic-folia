import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_CHROMIUM_ARGS, WEBGPU_CHROMIUM_ARGS } from '../../src/render/folia-browser'
import { renderKeyFor } from '../../src/render/render-key'
import type { Config } from '../../src/config'

test('software backend forces CPU SwiftShader; webgpu backend enables GPU/WebGPU flags with software fallback allowed', () => {
  assert.ok(DEFAULT_CHROMIUM_ARGS.includes('--disable-gpu'))
  assert.ok(DEFAULT_CHROMIUM_ARGS.includes('--use-angle=swiftshader'))
  assert.ok(!WEBGPU_CHROMIUM_ARGS.includes('--disable-gpu'))
  assert.ok(!WEBGPU_CHROMIUM_ARGS.includes('--use-angle=swiftshader'))
  assert.ok(WEBGPU_CHROMIUM_ARGS.includes('--enable-unsafe-webgpu'))
  assert.ok(WEBGPU_CHROMIUM_ARGS.includes('--enable-features=WebGPU'))
  assert.ok(WEBGPU_CHROMIUM_ARGS.includes('--ignore-gpu-blocklist'))
  assert.ok(WEBGPU_CHROMIUM_ARGS.includes('--enable-unsafe-swiftshader'), 'a truly CPU-only host can still fall back')
})

test('RenderKey includes the requested backend so hardware/software artifacts are not mixed silently', () => {
  const base = { render: { width: 1280, height: 720, fps: 30, preset: 'veryfast', crf: 24, audioBitrateKbps: 128, background: 'theme', backend: 'software' } } as Config
  const payload = { song: { source: 'netease', id: '1', title: 't', artists: [] }, lyrics: { lines: [] }, styleMode: 'tilt', themeSnapshot: { theme: {} }, modFingerprint: {} }
  assert.notEqual(renderKeyFor(payload, base), renderKeyFor(payload, { ...base, render: { ...base.render, backend: 'webgpu' } }))
})
