import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSongCardData, renderColoredLyricLines } from '../../src/card/now-playing'

test('cloud keyword colors mark only matched lyric ranges and escape both text and unsafe colors', () => {
  const html = renderColoredLyricLines(
    ['晚风吹过旧时的歌 <script>', '无关的一行'],
    [{ word: '晚风', color: '#66ddff' }, { word: '旧时', color: 'rgb(255, 120, 180)' }, { word: '风', color: 'red;background:url(javascript:x)' }],
  )
  assert.match(html['晚风吹过旧时的歌 <script>'], /<span class="lyric-keyword-color" style="color:#66ddff[^>]*>晚风<\/span>/)
  assert.match(html['晚风吹过旧时的歌 <script>'], /<span class="lyric-keyword-color" style="color:rgb\(255, 120, 180\)[^>]*>旧时<\/span>/)
  assert.ok(!html['晚风吹过旧时的歌 <script>'].includes('<script>'))
  assert.ok(!html['晚风吹过旧时的歌 <script>'].includes('javascript:'))
  assert.equal(html['无关的一行'], '无关的一行')
})

test('timed lyric card rows expose start/end timestamps and a colored translation, if present', async () => {
  const data = await buildSongCardData({
    title: 'Timed', artist: 'Artist', duration: 30, source: 'netease',
    lyrics: ['夜色落在窗台', '没有翻译的一句'],
    timedLyrics: [
      { text: '夜色落在窗台', startTime: 12.85, endTime: 17.33, translation: 'Night settles on the sill' },
      { text: '没有翻译的一句', startTime: 17.33, endTime: 21.5 },
    ],
    wordColors: [{ word: '夜色', color: '#66ddff' }, { word: 'Night', color: '#ffcc33' }],
    wordByWord: true, themeHit: true, themeName: '云夜',
  })
  const first = data.lyricRows['夜色落在窗台']
  assert.equal(first.startTime, '00:12.85')
  assert.equal(first.endTime, '00:17.33')
  assert.match(first.mainHtml, /color:#66ddff/)
  assert.match(first.translationHtml!, /color:#ffcc33/)
  assert.equal(data.lyricRows['没有翻译的一句'].translationHtml, null)
  assert.equal(data.lyricRows['没有翻译的一句'].startTime, '00:17.33')
  assert.equal(data.lyricTimingLabel, '逐字歌词')
  assert.equal(data.themeStatusLabel, '主题命中 · 云夜')
  assert.equal(data.themeHit, true)
})
