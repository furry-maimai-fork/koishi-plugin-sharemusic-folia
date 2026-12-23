import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { h } from 'koishi'
import { test } from 'node:test'
import { inlineLocalMediaForQqAdapter } from '../../src/delivery/adapter-source'

test('Windows-style local video path becomes a data URL and keeps the .mp4 filename for adapter-qq-crack', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-inline-'))
  try {
    const file = path.join(dir, 'job_test.mp4')
    const bytes = Buffer.from([0, 1, 2, 127, 128, 254, 255])
    fs.writeFileSync(file, bytes)
    const original = h('video', { src: file })
    const converted = inlineLocalMediaForQqAdapter(original, 'friendly.mp4')
    assert.equal(converted.type, 'video')
    assert.match(converted.attrs.src, /^data:video\/mp4;base64,/)
    assert.equal(converted.attrs.filename, 'friendly.mp4')
    assert.deepEqual(Buffer.from(converted.attrs.src.split(',')[1], 'base64'), bytes)
    assert.equal(original.attrs.src, file, 'does not mutate original element')

    const viaFileUrl = inlineLocalMediaForQqAdapter(h('video', { src: pathToFileURL(file).href }))
    assert.match(viaFileUrl.attrs.src, /^data:video\/mp4;base64,/)
    assert.equal(viaFileUrl.attrs.filename, 'job_test.mp4')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('file fallback is inlined with explicit filename; data and HTTP sources pass through', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-inline-file-'))
  try {
    const file = path.join(dir, 'large.mp4')
    fs.writeFileSync(file, Buffer.alloc(64, 7))
    const fallback = inlineLocalMediaForQqAdapter(h('file', { src: file, filename: 'song.mp4' }), 'ignored.mp4')
    assert.equal(fallback.type, 'file')
    assert.equal(fallback.attrs.filename, 'song.mp4')
    assert.match(fallback.attrs.src, /^data:application\/octet-stream;base64,/)
    const dataElement = h('video', { src: 'data:video/mp4;base64,AAAA', filename: 'x.mp4' })
    assert.equal(inlineLocalMediaForQqAdapter(dataElement), dataElement)
    const urlElement = h('video', { src: 'https://example.test/a.mp4' })
    assert.equal(inlineLocalMediaForQqAdapter(urlElement), urlElement)
    assert.throws(() => inlineLocalMediaForQqAdapter(h('file', { src: path.join(dir, 'missing.mp4') })), /交付前读取本地成片失败/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
