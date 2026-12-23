/** Normalizes provider durations (milliseconds, seconds, `mm:ss`, `hh:mm:ss`, `4分29秒`) to integer milliseconds. */

const COLON_DURATION = /^(?:(\d{1,3}):)?(\d{1,3}):(\d{1,2}(?:\.\d+)?)$/
const SHORT_COLON_DURATION = /^(\d{1,3}):(\d{1,2}(?:\.\d+)?)$/
const CHINESE_DURATION = /^(?:(\d+(?:\.\d+)?)\s*(?:分(?:钟|鐘)?))?\s*(?:(\d+(?:\.\d+)?)\s*(?:秒(?:钟|鐘)?))?$/
const UNIT_DURATION = /^(\d+(?:\.\d+)?)\s*(ms|毫秒|s|sec|secs|秒)$/i
const PLAIN_NUMBER = /^[+-]?\d+(?:\.\d+)?$/

function fromNumber(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  // Folia treats small numbers as seconds and values above 1000 as milliseconds.
  const ms = value > 1000 ? value : value * 1000
  return Math.round(ms)
}

export function normalizeDurationMs(value: unknown): number {
  if (typeof value === 'number') return fromNumber(value)
  if (typeof value !== 'string') return 0

  const text = value.trim()
  if (!text) return 0

  if (PLAIN_NUMBER.test(text)) return fromNumber(Number(text))

  let match = UNIT_DURATION.exec(text)
  if (match) {
    const amount = Number(match[1])
    if (!Number.isFinite(amount) || amount <= 0) return 0
    const isMilliseconds = /^(ms|毫秒)$/i.test(match[2])
    return Math.round(isMilliseconds ? amount : amount * 1000)
  }

  match = COLON_DURATION.exec(text)
  if (match) {
    const hours = Number(match[1] ?? 0)
    const minutes = Number(match[2])
    const seconds = Number(match[3])
    return Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000)
  }

  match = SHORT_COLON_DURATION.exec(text)
  if (match) {
    const minutes = Number(match[1])
    const seconds = Number(match[2])
    return Math.round((minutes * 60 + seconds) * 1000)
  }

  match = CHINESE_DURATION.exec(text)
  if (match && (match[1] !== undefined || match[2] !== undefined)) {
    const minutes = Number(match[1] ?? 0)
    const seconds = Number(match[2] ?? 0)
    return Math.round((minutes * 60 + seconds) * 1000)
  }

  return 0
}
