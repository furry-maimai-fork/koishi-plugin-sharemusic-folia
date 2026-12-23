/** NetEase word-level YRC (`[lineStartMs,lineDurMs](wordStartMs,wordDurMs,flag)text...`). */

export interface YrcWord { text: string; startTime: number; endTime: number }
export interface YrcLine { fullText: string; startTime: number; endTime: number; words: YrcWord[] }

export function parseYrc(text: string): YrcLine[] {
  const out: YrcLine[] = []
  for (const rawLine of String(text || '').replace(/\r/g, '').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('{') || line.startsWith('[') && line.endsWith('}')) continue
    const head = /^\[(\d+),(\d+)\]/.exec(line)
    if (!head) continue
    const startMs = Number(head[1]), durationMs = Number(head[2])
    const rest = line.slice(head[0].length)
    const marks = Array.from(rest.matchAll(/\((\d+),(\d+),(-?\d+)\)/g))
    if (!marks.length) continue
    const words: YrcWord[] = []
    for (let i = 0; i < marks.length; i += 1) {
      const mark = marks[i]
      const textStart = (mark.index ?? 0) + mark[0].length
      const textEnd = i + 1 < marks.length ? (marks[i + 1].index ?? rest.length) : rest.length
      const content = rest.slice(textStart, textEnd)
      const wordStartMs = Number(mark[1])
      const wordDurationMs = Number(mark[2])
      if (!content) continue
      words.push({ text: content, startTime: wordStartMs / 1000, endTime: (wordStartMs + Math.max(0, wordDurationMs)) / 1000 })
    }
    // YRC commonly keeps a trailing space in its last word. Remove trailing whitespace without
    // disturbing interior spaces that carry the real English word layout.
    while (words.length && !words[words.length - 1].text.trim()) words.pop()
    if (words.length) {
      const last = words[words.length - 1]
      last.text = last.text.replace(/\s+$/u, '')
      if (!last.text) words.pop()
    }
    const fullText = words.map(word => word.text).join('')
    if (!fullText.trim()) continue
    out.push({ fullText, startTime: startMs / 1000, endTime: (startMs + Math.max(1, durationMs)) / 1000, words: words.map(word => ({ ...word, endTime: Math.max(word.endTime, word.startTime + 0.001) })) })
  }
  return out.sort((a, b) => a.startTime - b.startTime)
}
