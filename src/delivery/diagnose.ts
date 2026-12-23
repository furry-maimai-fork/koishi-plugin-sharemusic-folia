/** Human-readable delivery error diagnostics, including empty-message AggregateError wrappers. */

const SECRET_QUERY = /([?&](?:access_token|token|sig|sign|signature|key|ticket|ticket_key|session_key|authorization|cookie|code|state|redirect_uri)=)[^&#\s"']+/gi

function redact(text: string): string {
  return text.replace(SECRET_QUERY, '$1…').replace(/(Bot\s+|Bearer\s+|QQBot\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1…')
}

function safeString(value: unknown): string {
  try { return typeof value === 'string' ? redact(value) : redact(JSON.stringify(value)) } catch { return String(value) }
}

/**
 * Koishi's MessageEncoder throws `new AggregateError(adapterErrors)` with an empty `.message`.
 * Flatten those errors and retain code/status/response info so logs are actionable instead of ending in a colon.
 */
export function describeDeliveryError(error: unknown, depth = 0, seen = new WeakSet<object>()): string {
  if (error == null) return String(error)
  if (typeof error === 'string') return redact(error).slice(0, 2000) || '(empty string)'
  if (typeof error !== 'object') return safeString(error).slice(0, 2000)
  if (seen.has(error) || depth > 4) return '[circular error]'
  seen.add(error)
  const record = error as {
    name?: unknown
    message?: unknown
    code?: unknown
    status?: unknown
    statusCode?: unknown
    errno?: unknown
    errors?: unknown[]
    cause?: unknown
    response?: { status?: unknown; data?: unknown }
  }
  const name = typeof record.name === 'string' && record.name ? record.name : 'Error'
  const message = typeof record.message === 'string' && record.message ? redact(record.message) : '(empty message)'
  const details: string[] = []
  for (const [key, value] of [['code', record.code], ['status', record.status ?? record.statusCode], ['errno', record.errno]] as const) {
    if (value !== undefined && value !== null && String(value)) details.push(`${key}=${String(value)}`)
  }
  const responseStatus = record.response?.status
  const responseMessage = record.response?.data && typeof record.response.data === 'object'
    ? (record.response.data as { message?: unknown; msg?: unknown; trace_id?: unknown }).message
      ?? (record.response.data as { msg?: unknown }).msg
      ?? (record.response.data as { trace_id?: unknown }).trace_id
    : undefined
  if (responseStatus !== undefined) details.push(`http=${String(responseStatus)}`)
  if (responseMessage !== undefined) details.push(`upstream=${redact(String(responseMessage))}`)
  const suffix = details.length ? ` [${details.join(', ')}]` : ''
  const nested = Array.isArray(record.errors) && record.errors.length
    ? ` { ${record.errors.map(item => describeDeliveryError(item, depth + 1, seen)).join(' | ')} }`
    : ''
  const cause = record.cause !== undefined && depth < 3
    ? ` <- ${describeDeliveryError(record.cause, depth + 1, seen)}`
    : ''
  return `${name}: ${message}${suffix}${nested}${cause}`.slice(0, 4000)
}

/**
 * QQ OpenAPI biz code 40093003: the group's file area is full/over quota.
 * A >30MB MP4 is sent as a file card and lands in that quota even though it is within the upload size hard limit.
 * Flatten the empty-message AggregateError wrapper first so nested adapter errors are recognized.
 */
export function isQqGroupFileLimitError(error: unknown): boolean {
  const text = describeDeliveryError(error)
  return /(?:^|\D)40093003(?:\D|$)|群文件超过上限|群文件.{0,12}(?:超出|超过).{0,8}上限/.test(text)
}
