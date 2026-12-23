import type { CoverInput } from './types'

export type EmbeddedCoverMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/avif' | 'image/heic'

export interface PreparedCover {
  kind: 'embedded' | 'placeholder'
  buffer?: Buffer
  dataUrl: string
  mimeType?: EmbeddedCoverMime
}

/** Raised when callers explicitly provide cover data that is not a supported local image. */
export class CardCoverError extends TypeError {
  constructor(message: string) {
    super(message)
    this.name = 'CardCoverError'
  }
}

const ascii = (buffer: Buffer, start: number, length: number): string => buffer.toString('latin1', start, start + length)

/** Sniff the formats accepted by upstream ShareMusic coverImage(). Extension names are not trusted. */
export function sniffImageMime(buffer: Uint8Array): EmbeddedCoverMime | undefined {
  const bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  if (bytes.length < 12) return undefined
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG' && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  const head6 = ascii(bytes, 0, 6)
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif'
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp'
  if (ascii(bytes, 4, 4) === 'ftyp') {
    const boxSize = Math.min(bytes.length, Math.max(16, bytes.readUInt32BE(0)))
    const brands = ascii(bytes, 8, Math.max(0, boxSize - 8))
    if (/(?:avif|avis)/.test(brands)) return 'image/avif'
    if (/(?:heic|heix|hevc|hevx|heim|heis|hevm|hevs)/.test(brands)) return 'image/heic'
    if (brands.startsWith('mif1')) return 'image/avif'
  }
  return undefined
}

const toBuffer = (bytes: Uint8Array): Buffer =>
  Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)

function decodeDataUrl(value: string): { buffer: Buffer; declaredMime: string } {
  const match = /^data:(image\/[a-z0-9.+-]+)((?:;[^;,]+)*);base64,([\s\S]+)$/i.exec(value)
  if (!match) {
    throw new CardCoverError('cover data URL must be a base64-encoded image data URL')
  }
  const raw = match[3].replace(/\s+/g, '')
  if (!raw || raw.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(raw)) {
    throw new CardCoverError('cover data URL contains invalid base64')
  }
  return { buffer: Buffer.from(raw, 'base64'), declaredMime: match[1].toLowerCase() }
}

/**
 * Resolve caller-supplied cover bytes/data URL into the local data URL the upstream
 * template accepts. No remote fetch or disk write happens here. Omission yields the
 * original upic_00 placeholder (and ShareMusic's default gray-green theme).
 */
export function prepareCover(input: CoverInput): PreparedCover {
  if (input === undefined || input === null || input === '') {
    return { kind: 'placeholder', dataUrl: '' }
  }

  let buffer: Buffer
  if (typeof input === 'string') {
    const value = input.trim()
    if (!value) return { kind: 'placeholder', dataUrl: '' }
    if (/^data:/i.test(value)) {
      buffer = decodeDataUrl(value).buffer
    } else {
      throw new CardCoverError('cover strings must be base64 image data URLs; pass image bytes as Buffer/Uint8Array')
    }
  } else if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    buffer = toBuffer(input)
  } else {
    throw new CardCoverError('cover must be a Buffer, Uint8Array, base64 image data URL, or omitted')
  }

  if (!buffer.length) throw new CardCoverError('cover buffer is empty')
  if (buffer.length > 6 * 1024 * 1024) throw new CardCoverError('cover exceeds the upstream 6 MB limit')

  const mimeType = sniffImageMime(buffer)
  if (!mimeType) {
    throw new CardCoverError('cover is not a supported PNG, JPEG, WebP, GIF, AVIF or HEIC image')
  }
  return {
    kind: 'embedded',
    buffer,
    mimeType,
    dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
  }
}
