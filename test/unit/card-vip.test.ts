import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildCandidateListCardData, renderCandidateListCardHtml } from '../../src/card/list-card'
import { buildSongCardData, musicPlatformIcon, musicPlatformName, resolvePlatformSource } from '../../src/card/now-playing'
import { renderSongCardHtml } from '../../src/card/renderer'
import { parseNeteaseSong } from '../../src/music/sources/netease'

const cover = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('only NetEase remains as a music platform; legacy tags and labels normalize to it', () => {
  for (const value of ['qq', 'kugou', 'kuwo', 'migu', 'bodian', '5sing', 'bilibili', '', 'netease']) {
    assert.equal(resolvePlatformSource(value), 'netease')
    assert.equal(musicPlatformName(value), '网易云音乐')
    assert.equal(musicPlatformIcon(value), 'image/common/folia.svg')
  }
})

test('Netease search rows mark fee 1 and 8 songs as VIP and leave free or album-purchase rows unmarked', () => {
  const raw = (fee: unknown, privilegeFee?: unknown) => ({
    id: 100, name: 'VIP test', dt: 180000,
    ar: [{ id: 1, name: 'Artist' }], al: { id: 2, name: 'Album', picUrl: 'https://img.example/cover.jpg' },
    fee, ...(privilegeFee === undefined ? {} : { privilege: { fee: privilegeFee } }),
  })
  assert.equal(parseNeteaseSong(raw(1))?.vip, true)
  assert.equal(parseNeteaseSong(raw(8))?.vip, true)
  assert.equal(parseNeteaseSong(raw(0))?.vip, undefined)
  assert.equal(parseNeteaseSong(raw(4))?.vip, undefined)
  assert.equal(parseNeteaseSong(raw(undefined, 8))?.vip, true)
  assert.equal(parseNeteaseSong(raw('8'))?.vip, true)
})

test('VIP song card data and HTML include the cover VIP badge; regular songs do not', async () => {
  const base = { title: '晴天', artist: '周杰伦', album: '叶惠美', source: 'netease', cover, lyrics: ['故事的小黄花'] }
  const vip = await buildSongCardData({ ...base, vip: true })
  const regular = await buildSongCardData({ ...base, vip: false })
  assert.equal(vip.vip, true)
  assert.equal(regular.vip, false)
  const vipHtml = renderSongCardHtml(vip)
  const regularHtml = renderSongCardHtml(regular)
  assert.match(vipHtml, /<span class="vip-badge" aria-label="VIP">VIP<\/span>/)
  assert.ok(!regularHtml.includes('class="vip-badge"'))
})

test('candidate list marks only VIP entries with a cover badge in both hero and mini cover rows', async () => {
  const data = await buildCandidateListCardData({
    songs: [
      { title: 'VIP one', artist: 'A', vip: true, cover },
      { title: 'Free one', artist: 'B', vip: false, cover },
      { title: 'VIP two', artist: 'C', vip: true, cover },
    ],
  }, { backgroundId: 1 })
  assert.deepEqual(data.vip, [true, false, true])
  const html = renderCandidateListCardHtml(data)
  assert.equal((html.match(/<span class="vip-badge"/g) ?? []).length, 2)
  assert.ok(!html.includes('vip-badge vip-badge-other'))
})
