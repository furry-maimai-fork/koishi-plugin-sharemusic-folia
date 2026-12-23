import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildCardWordTimings, segmentLyricWords, segmentTextWords } from '../../src/card/word-segmentation'

test('upstream-style Intl word segmentation splits Chinese words and English words', () => {
  assert.deepEqual(segmentTextWords('夜色落在窗台').filter(s => s.isWordLike).map(s => s.segment), ['夜色', '落在', '窗台'])
  assert.deepEqual(segmentTextWords('Night settles on the sill').filter(s => s.isWordLike).map(s => s.segment), ['Night', 'settles', 'on', 'the', 'sill'])
})

test('segmentation honors upstream saved boundaries and maps real word timestamps to milliseconds', () => {
  const fullText = '夜色落在窗台'
  const words = Array.from(fullText).map((text, i) => ({ text, startTime: i * 0.1, endTime: (i + 1) * 0.1 }))
  assert.deepEqual(buildCardWordTimings(fullText, words), [
    { text: '夜色', durationMs: 200 }, { text: '落在', durationMs: 200 }, { text: '窗台', durationMs: 200 },
  ])
  assert.deepEqual(segmentLyricWords({ fullText, wordSegments: ['夜', '色落在', '窗台'] }).map(s => s.segment), ['夜', '色落在', '窗台'])
  assert.deepEqual(buildCardWordTimings('Let it go', [
    { text: 'Let', startTime: 1, endTime: 1.32 }, { text: 'it', startTime: 1.4, endTime: 1.5 }, { text: 'go', startTime: 1.55, endTime: 1.9 },
  ]), [{ text: 'Let', durationMs: 320 }, { text: 'it', durationMs: 100 }, { text: 'go', durationMs: 350 }])
})
