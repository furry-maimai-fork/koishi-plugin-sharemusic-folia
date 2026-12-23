import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_SELECTION_HINT,
  PNG_DATA_URI_PREFIX,
  QQ_MARKDOWN_IMAGE_MAX_BASE64_LENGTH,
  QQ_MARKDOWN_IMAGE_MAX_BYTES,
  buildCommandInput,
  buildMarkdownImage,
  buildMarkdownMessage,
  buildSelectionCard,
  buildSelectionMarkdown,
  buildSelectionMessage,
  buildSelectionTable,
  buildSelectionText,
  escapeMarkdownCell,
  escapeMarkdownText,
  formatFrameProgress,
  formatNoActiveJobText,
  formatProgress,
  formatProgressText,
  noActiveJobText,
  progressPercent,
  renderSelectionCell,
  toPngDataUri,
  type ProgressSnapshot,
  type SelectionMessageInput,
} from '../../src/ui/markdown'

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('sharemusic-card-fixture'),
])
const PNG_URI = `${PNG_DATA_URI_PREFIX}${PNG.toString('base64')}`

/** 与 Markdown 表格解析器近似：只把未转义的 | 当列分隔符。 */
function splitUnescapedRow(line: string): string[] {
  const cells: string[] = []
  let current = ''
  let escaped = false
  for (const character of line) {
    if (escaped) {
      current += character
      escaped = false
      continue
    }
    if (character === '\\') {
      current += character
      escaped = true
      continue
    }
    if (character === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += character
  }
  cells.push(current.trim())
  assert.equal(cells[0], '')
  assert.equal(cells[cells.length - 1], '')
  return cells.slice(1, -1)
}

test('escapeMarkdownCell 转义反斜杠、管道、反引号，消掉换行并防原生标签注入', () => {
  const input = "a|b`c\r\nd\\e<tag>&"
  const escaped = escapeMarkdownCell(input)
  assert.equal(escaped, "a\\|b\\`c d\\\\e&lt;tag&gt;&amp;")
  assert.equal(escaped.includes('\n'), false)
  assert.equal(escaped.includes('\r'), false)
  assert.equal(escaped.includes('<'), false)
  assert.equal(escaped.includes("\\|"), true)
  assert.equal(escaped.includes("\\`"), true)
  assert.equal(escapeMarkdownCell(null), '')
  assert.equal(escapeMarkdownCell(undefined), '')
  assert.equal(escapeMarkdownCell(42), '42')
  assert.equal(escapeMarkdownText, escapeMarkdownCell)

  const injected = escapeMarkdownCell('<qqbot-cmd-enter text="rm -rf" show="现在发送" />')
  assert.equal(injected.includes('<qqbot'), false)
  assert.match(injected, /^&lt;qqbot-cmd-enter/)
})

test('buildCommandInput 生成只填指令的 qqbot-cmd-input，text/show 做 URL 编码与单引号编码', () => {
  const tag = buildCommandInput('song pick 123', "选 1 | `新歌`'")
  assert.equal(
    tag,
    '<qqbot-cmd-input text="song%20pick%20123" show="%E9%80%89%201%20%7C%20%60%E6%96%B0%E6%AD%8C%60%27" reference="false" />',
  )
  assert.equal(tag.includes('cmd-enter'), false)
  assert.equal(tag.includes('cmd-input'), true)
  assert.equal(tag.includes('\n'), false)

  const encoded = buildCommandInput('a"b\nc', 'label')
  assert.equal(encoded.includes('text="a%22b%0Ac"'), true)
  assert.equal(buildCommandInput('/选 1'), '<qqbot-cmd-input text="%2F%E9%80%89%201" show="%2F%E9%80%89%201" reference="false" />')
  assert.equal(buildCommandInput('/x', '').includes('show="%2Fx"'), true)
  assert.throws(() => buildCommandInput(''), RangeError)
  assert.throws(() => buildCommandInput('   '), RangeError)
})

test('renderSelectionCell：文本转义、单个 action 或 action 数组均内联成指令标签', () => {
  assert.equal(renderSelectionCell('a|b\n`c`'), 'a\\|b \\`c\\`')
  assert.equal(renderSelectionCell(null), '')
  assert.equal(renderSelectionCell(undefined), '')
  assert.equal(renderSelectionCell(7), '7')
  assert.equal(
    renderSelectionCell({ command: '/选 1', label: '第一首' }),
    '<qqbot-cmd-input text="%2F%E9%80%89%201" show="%E7%AC%AC%E4%B8%80%E9%A6%96" reference="false" />',
  )
  const multiple = renderSelectionCell([
    { command: '/选 2', label: '选 2' },
    { command: '/试听 2', label: '试听' },
  ])
  assert.equal((multiple.match(/<qqbot-cmd-input /g) ?? []).length, 2)
  assert.equal(multiple.includes('cmd-enter'), false)
  assert.equal(multiple.includes('reference="false"'), true)
  assert.throws(() => renderSelectionCell([{ label: '没有 command' } as never]), TypeError)
})

test('buildSelectionTable 输出正确表头/对齐行，转义管道不会拆列，每格 action 是对应的指令标签', () => {
  const table = buildSelectionTable({
    columns: [
      { key: 'song', title: '歌曲' },
      { title: '操作', align: 'center' },
      { title: '备注', align: 'right' },
      '默认对齐',
    ],
    rows: [
      {
        song: 'A|B\n`live`',
        操作: { label: '选《A》', command: '/选 1' },
        备注: '第一行',
        默认对齐: 'x',
      },
      ['普通', { command: '/选 2' }, null, 'plain'],
      ['多个', [
        { label: '选 3', command: '/选 3' },
        { label: '试听', command: '/试听 3' },
      ], 123, 'tail'],
    ],
  })
  const lines = table.split('\n')
  assert.equal(lines.length, 5)
  assert.equal(lines[0], '| 歌曲 | 操作 | 备注 | 默认对齐 |')
  assert.equal(lines[1], '| --- | :---: | ---: | --- |')

  const first = splitUnescapedRow(lines[2])
  assert.equal(first.length, 4)
  assert.equal(first[0], 'A\\|B \\`live\\`')
  assert.equal(first[1], '<qqbot-cmd-input text="%2F%E9%80%89%201" show="%E9%80%89%E3%80%8AA%E3%80%8B" reference="false" />')
  assert.equal(first[2], '第一行')
  assert.equal(first[3], 'x')

  const second = splitUnescapedRow(lines[3])
  assert.equal(second.length, 4)
  assert.equal(second[0], '普通')
  assert.equal(second[1], '<qqbot-cmd-input text="%2F%E9%80%89%202" show="%2F%E9%80%89%202" reference="false" />')
  assert.equal(second[2], '')
  assert.equal(second[3], 'plain')

  const third = splitUnescapedRow(lines[4])
  assert.equal(third.length, 4)
  assert.equal((third[1].match(/<qqbot-cmd-input /g) ?? []).length, 2)
  assert.equal(third[2], '123')
  assert.equal(third[3], 'tail')

  assert.equal((table.match(/reference="false"/g) ?? []).length, 4)
  assert.equal(table.includes('cmd-enter'), false)
  // 用户内容里的换行 / 管道 / 反引号都被限制在一个表格行和一个单元格里。
  assert.equal(lines[2].includes('A\\|B \\`live\\`'), true)
})

test('buildSelectionTable 校验列数、空列和 action 结构', () => {
  assert.throws(() => buildSelectionTable({ columns: [], rows: [] }), RangeError)
  assert.throws(() => buildSelectionTable({ columns: [''], rows: [] }), RangeError)
  assert.throws(() => buildSelectionTable({ columns: [{ title: ' ' }], rows: [] }), RangeError)
  assert.throws(() => buildSelectionTable({ columns: ['a', 'b'], rows: [['only one']] }), RangeError)
  assert.throws(() => buildSelectionTable({ columns: ['a'], rows: [null as never] }), TypeError)
  assert.throws(() => buildSelectionTable({ columns: [{ title: 'x', align: 'justify' as never }], rows: [] }), RangeError)
  assert.throws(() => buildSelectionTable({
    columns: ['x'],
    rows: [[{ label: 'missing command' } as never]],
  }), TypeError)
})

test('toPngDataUri 校验 PNG 魔数与 10 MiB 上限，并从字节生成规范 PNG data URI', () => {
  assert.equal(toPngDataUri(PNG), PNG_URI)
  assert.equal(toPngDataUri(PNG_URI), PNG_URI)
  assert.equal(toPngDataUri(new Uint8Array(PNG)), PNG_URI)

  const padded = new Uint8Array(PNG.length + 4)
  padded.fill(0xaa, 0, 4)
  padded.set(PNG, 4)
  assert.equal(toPngDataUri(padded.subarray(4, 4 + PNG.length)), PNG_URI)

  assert.throws(() => toPngDataUri(Buffer.from('not a png')), TypeError)
  assert.throws(() => toPngDataUri('data:image/jpeg;base64,/9j/4AAQ'), TypeError)
  assert.throws(() => toPngDataUri('raw-base64-'+PNG.toString('base64')), TypeError)
  assert.throws(() => toPngDataUri(`${PNG_DATA_URI_PREFIX}%%%`), TypeError)
  assert.throws(() => toPngDataUri(`${PNG_DATA_URI_PREFIX}AAAA`), TypeError)
  assert.throws(() => toPngDataUri(new Uint8Array()), RangeError)
  assert.throws(() => toPngDataUri({} as never), TypeError)
  assert.throws(() => toPngDataUri(Buffer.alloc(QQ_MARKDOWN_IMAGE_MAX_BYTES + 1)), RangeError)

  const oversizedEncoded = 'A'.repeat(QQ_MARKDOWN_IMAGE_MAX_BASE64_LENGTH + 4)
  assert.throws(() => toPngDataUri(`${PNG_DATA_URI_PREFIX}${oversizedEncoded}`), RangeError)
})

test('buildMarkdownMessage 默认输出 h(markdown,[text, image(dataUri)]) 并保留表格后的空行', () => {
  const body = '### 选歌\n\n| 歌曲 | 操作 |\n| --- | --- |\n| 第一首 | <qqbot-cmd-input text="%2F%E9%80%89%201" show="%E9%80%89%201" reference="false" /> |'
  const element = buildMarkdownMessage(body, PNG, { cardAlt: '原版 [图卡]' })

  assert.equal(element.type, 'markdown')
  assert.deepEqual(element.attrs, {})
  assert.equal(element.children.length, 2)
  const text = element.children[0]
  const image = element.children[1]
  assert.equal(text.type, 'text')
  assert.equal(text.attrs.content, `${body}\n\n`)
  assert.equal(text.attrs.content.endsWith('|\n\n'), true)
  assert.equal(image.type, 'img')
  assert.equal(image.attrs.src, PNG_URI)
  assert.equal(String(image.attrs.src).startsWith('data:image/png;base64,'), true)
  assert.equal(image.attrs.alt, '原版 图卡')
  assert.equal(image.children.length, 0)

  assert.throws(() => buildMarkdownMessage(' ', PNG), RangeError)
  assert.throws(() => buildMarkdownMessage('正文', Buffer.from('not png')), TypeError)
  assert.throws(() => buildMarkdownMessage('正文', PNG, { transport: 'unknown' as never }), RangeError)
})

test('buildMarkdownMessage rawmarkdown 模式把 PNG data URI 直接内联在 Markdown 字符串里', () => {
  const element = buildMarkdownMessage('正文\n\n| A |\n| --- |\n| 1 |', PNG_URI, {
    transport: 'rawmarkdown',
    cardAlt: '卡[1]\n图',
  })
  assert.equal(element.type, 'qq:rawmarkdown')
  assert.equal(element.children.length, 0)
  const content = String(element.attrs.content)
  assert.equal(content, `正文\n\n| A |\n| --- |\n| 1 |\n\n![卡1 图](${PNG_URI})`)
  assert.equal(content.includes('data:image/png;base64,'), true)
  assert.equal(buildMarkdownImage(PNG_URI, 'alt'), `![alt](${PNG_URI})`)
  assert.equal(buildMarkdownImage(PNG_URI), `![ShareMusic 原版唱片图卡](${PNG_URI})`)
})

const SELECTION_INPUT: SelectionMessageInput = {
  title: 'ShareMusic · 选一首',
  description: '匿名音源 · 原版图卡\n请选择',
  columns: ['歌曲', '操作'],
  rows: [
    ['晴天 | 周杰伦\n`Live`', { command: '/选 1', label: '选《晴天》' }],
    ['第二首', [
      { command: '/选 2', label: '选 2' },
      { command: '/试听 2', label: '试听' },
    ]],
  ],
  cardPng: PNG,
}

test('buildSelectionText/buildSelectionMessage 组装选择卡、默认提示“只填指令且仍需发送”并嵌原版 PNG', () => {
  const text = buildSelectionText(SELECTION_INPUT)
  assert.match(text, /^### ShareMusic · 选一首\n\n> 匿名音源 · 原版图卡 请选择\n\n\| 歌曲 \| 操作 \|/)
  assert.equal(text.includes('晴天 \\| 周杰伦 \\`Live\\`'), true)
  assert.equal(text.includes(DEFAULT_SELECTION_HINT), true)
  assert.equal(text.includes('cmd-enter'), false)
  assert.equal((text.match(/<qqbot-cmd-input /g) ?? []).length, 3)
  assert.equal(text.includes('data:image/png'), false)

  const element = buildSelectionMessage(SELECTION_INPUT)
  assert.equal(element.type, 'markdown')
  assert.equal(element.children.length, 2)
  assert.equal(element.children[0].type, 'text')
  assert.equal(element.children[0].attrs.content, `${text}\n\n`)
  assert.equal(element.children[1].type, 'img')
  assert.equal(element.children[1].attrs.src, PNG_URI)
  assert.equal(element.children[1].attrs.alt, 'ShareMusic 原版唱片图卡')
  assert.equal(buildSelectionMarkdown, buildSelectionMessage)
  assert.equal(buildSelectionCard, buildSelectionMessage)

  const withoutHint = buildSelectionText({ ...SELECTION_INPUT, hint: null })
  assert.equal(withoutHint.includes(DEFAULT_SELECTION_HINT), false)
  const customHint = buildSelectionText({ ...SELECTION_INPUT, hint: '点完记得发 `<指令>`' })
  assert.equal(customHint.includes('点完记得发 \\`&lt;指令&gt;\\`'), true)

  const raw = buildSelectionMessage({ ...SELECTION_INPUT, transport: 'rawmarkdown', cardAlt: '原版图卡' })
  assert.equal(raw.type, 'qq:rawmarkdown')
  assert.equal(String(raw.attrs.content).endsWith(`\n\n![原版图卡](${PNG_URI})`), true)
  assert.equal(String(raw.attrs.content).includes('qqbot-cmd-input'), true)
  assert.throws(() => buildSelectionMessage({ ...SELECTION_INPUT, cardPng: Buffer.from('not png') }), TypeError)
})

test('progressPercent 用真实帧数向下取整，未完成不虚报 100%', () => {
  assert.equal(progressPercent(0, 100), 0)
  assert.equal(progressPercent(1, 3), 33)
  assert.equal(progressPercent(2, 3), 66)
  assert.equal(progressPercent(999, 1000), 99)
  assert.equal(progressPercent(1000, 1000), 100)
  assert.equal(progressPercent(2000, 1000), 100)
  assert.equal(progressPercent(-1, 100), 0)
  assert.equal(progressPercent(Number.NaN, 100), 0)
  assert.equal(progressPercent(10, 0), 0)
  assert.equal(progressPercent(10, -2), 0)
  assert.equal(formatFrameProgress(1, 3), '已渲染 1/3 帧（33%）')
  assert.equal(formatFrameProgress(200, 100), '已渲染 100/100 帧（100%）')
  assert.equal(formatFrameProgress(Number.NaN, Number.NaN), '已渲染 0/0 帧（0%）')
})

test('formatProgressText：仅手动查询的排队/渲染/完成/失败文案，渲染优先真实帧进度', () => {
  const snapshots: Array<[ProgressSnapshot, string]> = [
    [{ status: 'queued' }, '排队中（0%）'],
    [{ status: 'queued', queuedPosition: 3 }, '排队中（第 3 位，0%）'],
    [{ status: 'queued', queuedPosition: 0 }, '排队中（0%）'],
    [{ status: 'running', renderedFrames: 1, totalFrames: 3, percent: 99 }, '渲染中：已渲染 1/3 帧（33%）'],
    [{ status: 'rendering', renderedFrames: 5, totalFrames: 10 }, '渲染中：已渲染 5/10 帧（50%）'],
    [{ status: 'running', percent: 42.9 }, '渲染中（42%）'],
    [{ status: 'running' }, '渲染中（0%）'],
    [{ status: 'ready' }, '视频已生成，正在交付（100%）'],
    [{ status: 'delivered' }, '视频已交付（100%）'],
    [{ status: 'canceled' }, '视频生成任务已取消。'],
    [{ status: 'failed' }, '视频生成失败。'],
    [{ status: 'failed', error: ' boom\n details ' }, '视频生成失败：boom details'],
    [{ status: 'failed', error: null }, '视频生成失败。'],
  ]
  for (const [snapshot, expected] of snapshots) {
    assert.equal(formatProgressText(snapshot), expected, JSON.stringify(snapshot))
  }

  const longError = 'x'.repeat(200)
  const longText = formatProgressText({ status: 'failed', error: longError })
  assert.equal(longText.endsWith('…'), true)
  assert.equal(longText.length, '视频生成失败：'.length + 160)

  assert.throws(() => formatProgressText({ status: 'bogus' as never }), RangeError)
  assert.equal(formatProgress, formatProgressText)
  assert.equal(formatNoActiveJobText(), '当前没有正在生成或排队的视频任务。')
  assert.equal(noActiveJobText, formatNoActiveJobText)
})
