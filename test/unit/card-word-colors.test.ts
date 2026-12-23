import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderColoredLyricLines } from '../../src/card/now-playing'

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
