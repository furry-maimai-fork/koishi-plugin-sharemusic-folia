import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMusicClient, TrialOnlyError } from '../../src/music'
import { systemClock } from '../../src/music/http'
import type { SongInput } from '../../src/music/types'

const song: SongInput = { source: 'netease', id: '3382709068', title: 'Approve Please, Genie!', durationMs: 164800 }
const trialRow = {
  id: 3382709068, url: 'http://m8.music.126.net/trial-clip.mp3?sign=x', br: 128000, size: 697199, type: 'MP3', fee: 1, code: 200, expi: 1200,
  freeTrialInfo: { start: 0, end: 43, fragmentType: 1017 }, level: 'standard', time: 43546,
}
const fullRow = { ...trialRow, url: 'http://m8.music.126.net/full-song.mp3?sign=x', size: 2637784, freeTrialInfo: null, time: 164800 }

function clientReturning(row: unknown) {
  let calls = 0
  const client = createMusicClient({
    fetch: (async (rawUrl: string) => {
      calls += 1
      assert.match(rawUrl, /\/song\/url\/v1\?/)
      return new Response(JSON.stringify({ code: 200, data: [row] }), { status: 200 })
    }) as any,
    clock: systemClock,
    neteaseBaseUrl: 'http://localhost:3000',
  })
  return { client, get calls() { return calls } }
}

test('a VIP-only track returning only a 43s audition is rejected as TrialOnlyError instead of baked/delivered as full', async () => {
  const fake = clientReturning(trialRow)
  await assert.rejects(() => fake.client.resolveAudio(song), (error: unknown) => {
    assert.ok(error instanceof TrialOnlyError)
    assert.ok(error instanceof Error)
    assert.equal(error.code, 'audio-unavailable')
    assert.equal(error.trialMs, 43546)
    assert.equal(error.durationMs, 164800)
    assert.equal(error.trialSeconds, 43.5)
    assert.match(error.message, /43\.5 秒/)
    assert.match(error.message, /164\.8|165 秒/)
    return true
  })
  assert.equal(fake.calls, 1, 'a trial response is never retried or silently treated as full')
})

test('truncated response without freeTrialInfo is rejected by reported time; full-length response is accepted', async () => {
  const truncated = clientReturning({ ...trialRow, freeTrialInfo: null })
  await assert.rejects(() => truncated.client.resolveAudio(song), (error: unknown) => error instanceof TrialOnlyError)
  const full = clientReturning(fullRow)
  const audio = await full.client.resolveAudio(song)
  assert.match(audio.url, /full-song\.mp3/)
  assert.equal(audio.sizeBytes, 2637784)
  assert.equal(audio.quality, 'standard')
})
