import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseYrc } from '../../src/music/yrc'

test('YRC word-level parser preserves real Chinese and English per-word millisecond timings', () => {
  const lines = parseYrc([
    '{"t":0,"c":[{"tx":"作词: "},{"tx":"阿肆"}]}',
    '[310,3950](310,490,0)扛(800,430,0)住(1230,300,0)了 (1530,520,0)柴(2050,420,0)米(2470,430,0)油(2900,480,0)盐',
    '[13310,5670](13310,300,0)I (13610,210,0)just (13820,300,0)need (14120,780,0)someone',
  ].join('\n'))
  assert.equal(lines.length, 2)
  assert.equal(lines[0].fullText, '扛住了 柴米油盐')
  assert.equal(lines[0].words[1].text, '住')
  assert.equal(Math.round((lines[0].words[1].endTime - lines[0].words[1].startTime) * 1000), 430)
  assert.equal(lines[0].words[2].text, '了 ')
  assert.equal(lines[1].fullText, 'I just need someone')
  assert.equal(Math.round((lines[1].words[3].endTime - lines[1].words[3].startTime) * 1000), 780)
})
