import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { splitAudioForVoice } from '../../src/delivery/audio-split'

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0

test('splitAudioForVoice produces playable MP3 voice parts and cleans its temp directory', { skip: !ffmpegAvailable }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smf-audio-split-'))
  const source = path.join(root, 'sine.mp3')
  const generated = spawnSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=11',
    '-c:a', 'libmp3lame', '-b:a', '32k', source,
  ], { stdio: 'ignore' })
  assert.equal(generated.status, 0)
  const tempDir = path.join(root, 'temp')
  const input = fs.readFileSync(source)
  try {
    const parts = await splitAudioForVoice({ input, inputFormat: 'mp3', tempDir, segmentSeconds: 5 })
    assert.equal(parts.length, 3)
    for (const part of parts) {
      assert.ok(part.length > 100)
      const header = part.subarray(0, 4)
      assert.ok(header.subarray(0, 3).toString('latin1') === 'ID3' || (header[0] === 0xff && (header[1] & 0xe0) === 0xe0), 'each part must be an MP3 stream')
    }
    assert.deepEqual(fs.readdirSync(tempDir), [], 'temporary split files must be removed')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
