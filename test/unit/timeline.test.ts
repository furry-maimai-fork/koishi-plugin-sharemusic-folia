import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseTrialWindow, parseTimelineRange, timelineCommand } from '../../src/core/selection'

test('timeline command is directly editable and parses mm:ss-mm:ss including a :60 boundary', () => {
  assert.equal(timelineCommand('flow', 3), 'smrange flow 3 00:00-00:60')
  assert.deepEqual(parseTimelineRange('00:00-00:60'), { startSec: 0, endSec: 60, durationSec: 60 })
  assert.deepEqual(parseTimelineRange('01:05 - 02:30'), { startSec: 65, endSec: 150, durationSec: 85 })
  assert.equal(parseTimelineRange('00:30-00:20'), null)
  assert.equal(parseTimelineRange('garbage'), null)
  assert.equal(parseTimelineRange('00:61-01:30'), null)
})

test('free trial picks a real lyric-change window instead of a silent intro', () => {
  const lines = [
    { fullText: '......', startTime: 0, endTime: 8 },
    { fullText: '夜色落在窗台', startTime: 10, endTime: 15 },
    { fullText: '风吹过旧时的歌', startTime: 15, endTime: 22 },
    { fullText: '向远方慢慢走去', startTime: 30, endTime: 36 },
  ]
  const choice = chooseTrialWindow(lines, 100, 5)
  assert.ok(choice.startSec > 0, 'not from the beginning')
  assert.ok(choice.changeAtSec > choice.startSec && choice.changeAtSec < choice.startSec + 5, 'line boundary is inside the clip')
  assert.ok(choice.startSec + 5 <= 100)
  assert.ok([15, 30].includes(choice.changeAtSec))
})
