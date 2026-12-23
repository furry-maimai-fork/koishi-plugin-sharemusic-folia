// @ts-nocheck -- verbatim runtime port of ShareMusic models/musicTheme.js (plain JS upstream).
// Only module resolution, asset paths, and FFmpeg lookup are adapted for this standalone package.
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const assetResources = join(__dirname, '..', '..', 'assets', 'sharemusic-card', 'resources')
const flowTemplate = readFileSync(join(assetResources, 'music', 'svg', 'background-flow.svg'), 'utf8')
const bridgeTemplate = readFileSync(join(assetResources, 'music', 'svg', 'background-bridge.svg'), 'utf8')
const ffmpegPath = (): string => process.env.FFMPEG_PATH || 'ffmpeg'

const themeCache = new Map()
const fallbackColor = [112, 145, 130]
const tabColor = [183, 201, 211]
const mix = (color, target, amount) => color.map((value, index) => Math.round(value * (1 - amount) + target[index] * amount))
const hex = color => '#' + color.map(value => value.toString(16).padStart(2, '0')).join('')

const srgbToLin = (value) => {
  const channel = value / 255
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

const luminance = (color) => srgbToLin(color[0]) * 0.2126 + srgbToLin(color[1]) * 0.7152 + srgbToLin(color[2]) * 0.0722

const contrastRatio = (foreground, background) => {
  const values = [luminance(foreground), luminance(background)].sort((left, right) => right - left)
  return (values[0] + 0.05) / (values[1] + 0.05)
}

const contrastColor = color => luminance(color) > 0.22 ? '#161a22' : '#f5f7fb'

const clampChroma = (color, maxSat = 0.78) => {
  const high = Math.max(...color)
  const low = Math.min(...color)
  if (!high || high === low) return color
  const sat = (high - low) / high
  if (sat <= maxSat) return color
  const mid = (high + low) / 2
  const factor = maxSat / sat
  return color.map(ch => Math.round(clamp(mid + (ch - mid) * factor, 0, 255)))
}

const readableAccent = (color, background, minRatio = 5.0) => {
  const isLightBg = luminance(background) > 0.24
  const high = Math.max(...color)
  const low = Math.min(...color)
  const sat = high ? (high - low) / high : 0
  const targetSat = clamp(sat, 0.48, 0.84)
  const vivid = (!high || high === low || Math.abs(targetSat - sat) < 0.01)
    ? color
    : color.map(ch => Math.round(clamp((high + low) / 2 + (ch - (high + low) / 2) * (targetSat / sat), 0, 255)))
  const anchor = isLightBg
    ? vivid.map(ch => Math.round(ch * 0.22))
    : vivid.map(ch => Math.round(190 + ch * 0.25))
  for (let amount = 0; amount <= 1; amount += 0.04) {
    const candidate = mix(vivid, anchor, amount)
    if (contrastRatio(candidate, background) >= minRatio) return candidate
  }
  const fallback = isLightBg ? [18, 24, 36] : [245, 247, 251]
  for (let amount = 0; amount <= 1; amount += 0.04) {
    const candidate = mix(anchor, fallback, amount)
    if (contrastRatio(candidate, background) >= minRatio) return candidate
  }
  return fallback
}

const opacityForSurface = (primary, secondary = primary) => {
  const brightness = Math.min(luminance(primary), luminance(secondary))
  let opacity = Math.round(Math.max(0.08, 0.24 - brightness * 0.4) * 100) / 100
  while (opacity < 0.52) {
    const values = [primary, secondary].map(color => luminance(mix(color, [0, 0, 0], opacity)))
    if (Math.min(...values) >= 0.175 || Math.max(...values) <= 0.183) break
    opacity += 0.02
  }
  return Math.round(opacity * 100) / 100
}

export const hue = (color) => {
  const high = Math.max(...color)
  const range = high - Math.min(...color)
  if (!range) return 0
  const sector = high === color[0]
    ? (color[1] - color[2]) / range
    : high === color[1] ? 2 + (color[2] - color[0]) / range : 4 + (color[0] - color[1]) / range
  return (sector * 60 + 360) % 360
}

const angleDist = (left, right) => {
  const diff = Math.abs(left - right)
  return Math.min(diff, 360 - diff)
}

const hueDistance = (left, right) => angleDist(hue(left), hue(right))

const oklchToLin = (L, C, H) => {
  const rad = H * Math.PI / 180
  const a = C * Math.cos(rad)
  const b = C * Math.sin(rad)
  const lRoot = L + 0.3963377774 * a + 0.2158037573 * b
  const mRoot = L - 0.1055613458 * a - 0.0638541728 * b
  const sRoot = L - 0.0894841775 * a - 1.2914855480 * b
  const l = lRoot * lRoot * lRoot
  const m = mRoot * mRoot * mRoot
  const s = sRoot * sRoot * sRoot
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  ]
}

const maxChroma = (L, H) => {
  if (L <= 0.001 || L >= 0.999) return 0
  let lo = 0
  let hi = 0.37
  for (let step = 0; step < 9; step++) {
    const mid = (lo + hi) * 0.5
    const [r, g, b] = oklchToLin(L, mid, H)
    if (r >= -1e-4 && r <= 1.0001 && g >= -1e-4 && g <= 1.0001 && b >= -1e-4 && b <= 1.0001) lo = mid
    else hi = mid
  }
  return lo
}

const rgbToOklch = ([r, g, b]) => {
  const lr = srgbToLin(r)
  const lg = srgbToLin(g)
  const lb = srgbToLin(b)
  const lRoot = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const mRoot = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const sRoot = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)
  const L = 0.2104542553 * lRoot + 0.7936177850 * mRoot - 0.0040720468 * sRoot
  const a = 1.9779984951 * lRoot - 2.4285922050 * mRoot + 0.4505937099 * sRoot
  const bVal = 0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.8086757660 * sRoot
  const C = Math.hypot(a, bVal)
  const H = C < 1e-5 ? 0 : (Math.atan2(bVal, a) * 180 / Math.PI + 360) % 360
  return [clamp(L, 0, 1), C, H]
}

const oklchToRgb = (L, C, H, gamutRatio = 1) => {
  const cl = clamp(L, 0, 1)
  const h = ((H % 360) + 360) % 360
  const cc = Math.min(Math.max(0, C), maxChroma(cl, h) * gamutRatio)
  return oklchToLin(cl, cc, h).map(ch => {
    const val = ch <= 0.0031308 ? 12.92 * ch : 1.055 * (ch ** (1 / 2.4)) - 0.055
    return Math.round(clamp(val * 255, 0, 255))
  })
}

export const paletteFromPixels = (pixels, ...backgrounds) => {
  const background = backgrounds[0]
  if (background) {
    const buckets = new Map()
    const visibleColor = [0, 0, 0]
    let visibleCount = 0
    for (let offset = 0; offset + 3 < pixels.length; offset += 4) {
      if (pixels[offset + 3] < 128) continue
      const color = [...pixels.subarray(offset, offset + 3)]
      color.forEach((channel, index) => { visibleColor[index] += channel })
      visibleCount++
      const high = Math.max(...color)
      const low = Math.min(...color)
      const key = color.map(channel => channel >> 5).join(',')
      const bucket = buckets.get(key) || { color: [0, 0, 0], count: 0, weight: 0 }
      bucket.count++
      bucket.weight += 1 + (high - low) / 255 * 0.35
      color.forEach((channel, index) => { bucket.color[index] += channel })
      buckets.set(key, bucket)
    }
    const ranked = [...buckets.values()].sort((left, right) => right.weight - left.weight)
      .map(bucket => ({ ...bucket, color: bucket.color.map(channel => Math.round(channel / bucket.count)) }))
    const dominant = ranked[0]?.color || (visibleCount ? visibleColor.map(channel => Math.round(channel / visibleCount)) : fallbackColor)
    if (!ranked.length) return [dominant, dominant]
    const backgroundLuminances = backgrounds.map(luminance)
    const contrast = color => Math.min(...backgrounds.map(value => contrastRatio(color, value)))
    if (ranked.length === 1 && contrast(dominant) < 4.5) {
      const neutral = [[0, 0, 0], [255, 255, 255]].sort((left, right) => contrast(right) - contrast(left))[0]
      return [neutral, neutral]
    }
    const foregroundIsDark = contrastColor(background) !== '#f5f7fb'
    const sameTone = ranked.filter(({ color }) => foregroundIsDark
      ? luminance(color) < Math.min(...backgroundLuminances)
      : luminance(color) > Math.max(...backgroundLuminances))
    const pool = sameTone.length ? sameTone : ranked
    const readable = pool.filter(({ color }) => contrast(color) >= 5)
    const byContrast = [...pool].sort((left, right) => contrast(right.color) - contrast(left.color))
    const candidates = readable.length ? readable : byContrast.filter(({ color }) => contrast(color) >= contrast(byContrast[0].color) * 0.95)
    const primary = candidates.find(({ color }) => hueDistance(color, dominant) < 28 && Math.max(...color) - Math.min(...color) >= 24)?.color || candidates[0].color
    const secondary = candidates.find(({ color }) => hueDistance(color, primary) >= 28 && Math.max(...color) - Math.min(...color) >= 24)?.color ||
      candidates.find(({ color }) => color.reduce((sum, channel, index) => sum + Math.abs(channel - primary[index]), 0) > 32)?.color || primary
    return [primary, secondary]
  }

  const totalPixels = Math.floor(pixels.length / 4)
  const useSpatialWeight = totalPixels >= 64
  const width = 48
  const height = Math.max(1, Math.floor(totalPixels / width))
  const buckets = new Map()
  const visibleColor = [0, 0, 0]
  let visibleCount = 0
  let cleanChromWeight = 0
  let totalChromWeight = 0
  let totalRawWeight = 0

  for (let offset = 0; offset + 3 < pixels.length; offset += 4) {
    if (pixels[offset + 3] < 128) continue
    const color = [pixels[offset], pixels[offset + 1], pixels[offset + 2]]
    visibleColor[0] += color[0]
    visibleColor[1] += color[1]
    visibleColor[2] += color[2]
    visibleCount++
    const [L, C, H] = rgbToOklch(color)
    if (L < 0.18 || (L > 0.968 && C < 0.014)) continue
    const relC = clamp(C / Math.max(0.035, maxChroma(L, H)), 0, 1)
    const pixelIndex = offset >> 2
    const yRatio = useSpatialWeight ? Math.floor(pixelIndex / width) / Math.max(1, height - 1) : 0.3
    const spatial = useSpatialWeight ? (yRatio <= 0.52 ? 1.22 : yRatio <= 0.78 ? 1.0 : 0.84) : 1.0
    const isNeutral = C < 0.018
    const isMud = !isNeutral && C < 0.095 && L < 0.62 && H >= 42 && H <= 132
    const baseWeight = (0.55 + relC * 0.75 + Math.min(C, 0.18) * 2.2) * (L >= 0.30 && L <= 0.92 ? 1.15 : 0.78) * spatial
    totalRawWeight += baseWeight
    if (!isNeutral) {
      totalChromWeight += baseWeight
      if (!isMud) cleanChromWeight += baseWeight
    }
    const key = isNeutral
      ? `N:${Math.min(7, Math.floor(L * 8))}`
      : `C:${Math.floor(H / 15)}:${Math.min(5, Math.floor(L * 6))}:${C >= 0.09 ? 1 : 0}`
    const bucket = buckets.get(key) || { color: [0, 0, 0], count: 0, weight: 0, isNeutral, isMud }
    bucket.count++
    bucket.weight += baseWeight
    bucket.color[0] += color[0] * baseWeight
    bucket.color[1] += color[1] * baseWeight
    bucket.color[2] += color[2] * baseWeight
    buckets.set(key, bucket)
  }

  const suppressMud = totalChromWeight > 0 && (cleanChromWeight / totalChromWeight) >= 0.22
  const suppressNeutral = totalRawWeight > 0 && (totalChromWeight / totalRawWeight) >= 0.14
  const entries = [...buckets.values()].map(bucket => {
    const avg = bucket.color.map(sum => Math.round(sum / bucket.weight))
    const [L, C, H] = rgbToOklch(avg)
    const relC = clamp(C / Math.max(0.035, maxChroma(L, H)), 0, 1)
    let weight = bucket.weight
    if (suppressMud && bucket.isMud) weight *= 0.28
    if (suppressNeutral && bucket.isNeutral) weight *= 0.30
    return { color: avg, weight, L, C, H, relC, isNeutral: bucket.isNeutral }
  }).sort((left, right) => right.weight - left.weight)

  const fallback = visibleCount ? visibleColor.map(channel => Math.round(channel / visibleCount)) : fallbackColor
  if (!entries.length) return [fallback, fallback]

  const mergeFamily = (seed, radius) => {
    const group = entries.filter(item => !item.isNeutral && angleDist(item.H, seed.H) < radius)
    if (!group.length) return seed.color
    const sumW = group.reduce((sum, item) => sum + item.weight, 0)
    return [0, 1, 2].map(ch => Math.round(group.reduce((sum, item) => sum + item.color[ch] * item.weight, 0) / sumW))
  }

  const dom = entries[0]
  const primary = !dom.isNeutral ? mergeFamily(dom, 22) : dom.color
  const [pL, pC, pH] = rgbToOklch(primary)
  const totalWeight = entries.reduce((sum, item) => sum + item.weight, 0)
  let secSeed = null
  let bestSecScore = 0
  for (const item of entries) {
    if (item.isNeutral || angleDist(item.H, pH) < 30 || (item.C < 0.024 && item.relC < 0.36)) continue
    const famW = entries
      .filter(candidate => !candidate.isNeutral && angleDist(candidate.H, item.H) < 20)
      .reduce((sum, candidate) => sum + candidate.weight, 0)
    const reqW = visibleCount <= 8 ? 0 : totalWeight * ((item.C >= 0.048 || item.relC >= 0.5) ? 0.014 : 0.052)
    if (famW < reqW) continue
    const score = famW * (1 + Math.min(item.C, 0.16) * 4.5) * (angleDist(item.H, pH) >= 48 ? 1.18 : 1)
    if (score > bestSecScore) {
      bestSecScore = score
      secSeed = item
    }
  }
  const minFallbackW = visibleCount <= 8 ? 0 : totalWeight * 0.055
  const secondary = secSeed
    ? mergeFamily(secSeed, 20)
    : entries.find(item => item.weight >= minFallbackW && (Math.abs(item.L - pL) >= 0.14 || Math.abs(item.C - pC) >= 0.045))?.color || primary
  return [primary, secondary]
}

export const edgePaletteFromPixels = (pixels, width = 48) => {
  const buckets = Array.from({ length: 5 }, () => ({ color: [0, 0, 0], count: 0 }))
  const height = Math.max(1, Math.floor(pixels.length / (width * 4)))
  const portraitHorizon = height > width * 1.18 ? Math.min(1, 440 / (680 * (height / width))) : 1
  const startRow = height > width * 1.18 ? Math.floor(height * portraitHorizon * 0.68) : Math.floor(height * 0.65)
  const endRow = height > width * 1.18 ? Math.min(height, Math.ceil(height * Math.min(1, portraitHorizon * 1.08))) : height
  for (let offset = startRow * width * 4; offset + 3 < Math.min(pixels.length, endRow * width * 4); offset += 4) {
    if (pixels[offset + 3] < 128) continue
    const column = (offset / 4) % width
    const bucket = buckets[Math.min(4, Math.floor(column * 5 / width))]
    bucket.count++
    bucket.color.forEach((_, index) => { bucket.color[index] += pixels[offset + index] })
  }
  return buckets.map(bucket => bucket.count ? bucket.color.map(channel => Math.round(channel / bucket.count)) : fallbackColor)
}

export const catalogThemeFromPixels = (pixels) => {
  const source = pixels?.length ? pixels : Buffer.from([...fallbackColor, 255])
  const maximum = [0, 0, 0]
  for (let offset = 0; offset + 3 < source.length; offset += 4) {
    if (source[offset + 3] < 128) continue
    maximum.forEach((channel, index) => { maximum[index] = Math.max(channel, source[offset + index]) })
  }
  const palette = paletteFromPixels(source, [0, 0, 0], [78, 78, 78])
  const readable = palette.map(color => {
    for (let amount = 0; amount <= 1; amount += 0.02) {
      const candidate = mix(color, [255, 255, 255], amount)
      if (contrastRatio(candidate, [78, 78, 78]) >= 5.4) return candidate
    }
    return [255, 255, 255]
  })
  const surface = (minimum, fill, reflection) => {
    for (let step = Math.round(minimum * 100); step <= 94; step += 2) {
      const opacity = step / 100
      const lightest = mix(mix(maximum, fill, opacity), [255, 255, 255], reflection)
      if (readable.every(color => contrastRatio(color, lightest) >= 5.2)) return `rgb(${fill.join(' ')} / ${opacity})`
    }
    return `rgb(${fill.join(' ')} / .94)`
  }
  return {
    title: hex(readable[0]),
    detail: hex(readable[1]),
    text: '#f5f5f7',
    header: surface(0.74, [15, 18, 23], 0.04),
    tab: surface(0.3, [0, 0, 0], 0.04),
    card: surface(0.24, [0, 0, 0], 0.02)
  }
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

const perceivedLuminance = (color) => {
  return (0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]) / 255
}

const sampleRegionMetrics = (pixels, width = 48, height = 48, yStartRatio = 0.08, yEndRatio = 0.92) => {
  const samples = []
  for (let row = 0; row < 3; row++) {
    const yRatio = yStartRatio + (yEndRatio - yStartRatio) * ((row + 0.5) / 3)
    const y = clamp(Math.round(yRatio * (height - 1)), 0, height - 1)
    for (let col = 0; col < 5; col++) {
      const xRatio = 0.1 + 0.8 * (col / 4)
      const x = clamp(Math.round(xRatio * (width - 1)), 0, width - 1)
      const offset = (y * width + x) * 4
      if (offset + 3 >= pixels.length || pixels[offset + 3] < 128) continue
      const rgb = [pixels[offset], pixels[offset + 1], pixels[offset + 2]]
      const chroma = (Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2])) / 255
      samples.push({ rgb, lum: perceivedLuminance(rgb), chroma })
    }
  }
  if (!samples.length) return null
  samples.sort((a, b) => a.lum - b.lum)
  const trimmed = samples.length > 6 ? samples.slice(2, -2) : samples
  const avgRgb = [0, 1, 2].map(ch => Math.round(trimmed.reduce((sum, item) => sum + item.rgb[ch], 0) / trimmed.length))
  const avgLum = trimmed.reduce((sum, item) => sum + item.lum, 0) / trimmed.length
  const avgChroma = trimmed.reduce((sum, item) => sum + item.chroma, 0) / trimmed.length
  const minSample = samples.length > 4 ? samples[1] : trimmed[0]
  const maxSample = samples.length > 4 ? samples[samples.length - 2] : trimmed[trimmed.length - 1]
  return {
    avgRgb,
    avgLum,
    avgChroma,
    texture: clamp(trimmed[trimmed.length - 1].lum - trimmed[0].lum, 0, 1),
    darkestRgb: minSample.rgb,
    brightestRgb: maxSample.rgb
  }
}

const isLightCanvas = (rawPrimary, rawSecondary, bodyMetrics) => {
  const rawLum = perceivedLuminance(rawPrimary) * 0.45 + perceivedLuminance(mix(rawPrimary, rawSecondary, 0.5)) * 0.55
  return (bodyMetrics ? bodyMetrics.avgLum * 0.6 + rawLum * 0.4 : rawLum) >= 0.5
}

const computeGlassMaterial = (metrics, isLight, canvasColors) => {
  const avgLum = metrics?.avgLum ?? (isLight ? 0.78 : 0.22)
  const texture = metrics?.texture ?? 0.18
  const chroma = metrics?.avgChroma ?? 0.22
  const proximity = isLight
    ? clamp(1 - (avgLum - 0.5) / 0.5, 0, 1)
    : clamp(avgLum / 0.5, 0, 1)
  const density = clamp(0.55 * proximity + 0.7 * texture + 0.3 * chroma, 0, 1)
  const satKeep = Math.max(0.45, 1 - 0.75 * chroma)
  const brightness = isLight ? 1.035 : 0.86
  const satPct = isLight ? Math.round(128 + 26 * satKeep) : Math.round(150 + 45 * satKeep)

  let frameAlpha = isLight ? (0.11 + 0.05 * density) : (0.10 + 0.08 * density)
  let cardAlpha = isLight ? (0.15 + 0.06 * density) : (0.14 + 0.10 * density)
  let elevatedAlpha = isLight ? (0.20 + 0.07 * density) : (0.18 + 0.12 * density)
  let tabAlpha = isLight ? (0.25 + 0.07 * density) : (0.22 + 0.12 * density)

  const tintRgb = isLight ? [255, 255, 255] : [20, 20, 24]
  const inkRgb = isLight ? [16, 18, 24] : [248, 250, 255]
  const testBackdrops = [
    ...(metrics ? [metrics.avgRgb, mix(metrics.avgRgb, isLight ? metrics.darkestRgb : metrics.brightestRgb, 0.55)] : [isLight ? [168, 178, 192] : [64, 72, 86]]),
    ...canvasColors
  ]

  const composite = (baseRgb, alpha) => mix(baseRgb.map(ch => clamp(Math.round(ch * brightness), 0, 255)), tintRgb, alpha)
  const maxCardAlpha = isLight ? 0.30 : 0.42
  const maxElevAlpha = isLight ? 0.34 : 0.48
  while (cardAlpha < maxCardAlpha) {
    const minCardContrast = Math.min(...testBackdrops.map(rgb => contrastRatio(inkRgb, composite(rgb, cardAlpha))))
    if (minCardContrast >= 5.2) break
    cardAlpha = Math.min(maxCardAlpha, cardAlpha + 0.02)
    frameAlpha = Math.min(isLight ? 0.20 : 0.28, frameAlpha + 0.008)
  }
  while (elevatedAlpha < maxElevAlpha) {
    const minElevContrast = Math.min(...testBackdrops.map(rgb => contrastRatio(inkRgb, composite(rgb, elevatedAlpha))))
    if (minElevContrast >= 5.6) break
    elevatedAlpha = Math.min(maxElevAlpha, elevatedAlpha + 0.02)
  }
  tabAlpha = Math.min(isLight ? 0.44 : 0.50, Math.max(tabAlpha, elevatedAlpha + 0.04))

  const worstCanvasBg = canvasColors.reduce((worst, color) => (
    isLight ? (luminance(color) < luminance(worst) ? color : worst) : (luminance(color) > luminance(worst) ? color : worst)
  ), canvasColors[0])
  const avgBase = metrics?.avgRgb ?? worstCanvasBg
  const worstBase = metrics ? (isLight ? metrics.darkestRgb : metrics.brightestRgb) : worstCanvasBg
  const mixedCardBg = composite(mix(avgBase, worstBase, 0.35), cardAlpha)
  const canvasCardBg = composite(worstCanvasBg, cardAlpha)
  const effectiveCardBg = isLight
    ? (luminance(canvasCardBg) < luminance(mixedCardBg) ? canvasCardBg : mixedCardBg)
    : (luminance(canvasCardBg) > luminance(mixedCardBg) ? canvasCardBg : mixedCardBg)
  const worstInkBackdrop = isLight
    ? (luminance(worstCanvasBg) < luminance(effectiveCardBg) ? worstCanvasBg : effectiveCardBg)
    : (luminance(worstCanvasBg) > luminance(effectiveCardBg) ? worstCanvasBg : effectiveCardBg)

  return {
    density: Math.round(density * 100) / 100,
    satPct,
    brightness,
    frameAlpha: Math.round(frameAlpha * 1000) / 1000,
    cardAlpha: Math.round(cardAlpha * 1000) / 1000,
    elevatedAlpha: Math.round(elevatedAlpha * 1000) / 1000,
    tabAlpha: Math.round(Math.min(0.62, tabAlpha) * 1000) / 1000,
    recessedAlpha: Math.round((isLight ? Math.min(0.42, cardAlpha * 0.82) : Math.min(0.42, cardAlpha * 0.86)) * 1000) / 1000,
    effectiveCardBg,
    worstInkBackdrop
  }
}

export const themeFromPalette = ([primary, secondary] = [fallbackColor, fallbackColor], edge = primary, [title, artist] = [[18, 32, 27], [27, 29, 41]], [cardTitle, cardArtist] = [[246, 245, 240], [246, 245, 240]], selectedOpacity, { edges = Array(5).fill(edge), tabPalette = [title, artist], regionMetrics = null } = {}) => {
  const rawPrimary = clampChroma(primary, 0.82)
  const rawSecondary = clampChroma(secondary, 0.78)
  const bodyMetrics = regionMetrics?.body || null
  const isLight = isLightCanvas(rawPrimary, rawSecondary, bodyMetrics)
  const [L1, C1, H1] = rgbToOklch(rawPrimary)
  const [L2, C2, H2] = rgbToOklch(rawSecondary)
  const allowGreen = (C1 >= 0.042 && H1 >= 96 && H1 <= 172) || (C2 >= 0.042 && H2 >= 96 && H2 <= 172)
  const sanitizeHue = (rawH, targetL) => {
    const h = ((rawH % 360) + 360) % 360
    if (!allowGreen && h > 82 && h < 152) {
      return h < 118 ? 78 - (118 - h) * 0.14 : 156 + (h - 118) * 0.16
    }
    if (allowGreen && h > 84 && h < 126 && targetL < 0.86) {
      return 132 + (h - 84) * 0.28
    }
    return h
  }
  // Never invent unseen hues: derive spatial zones directly from smoothed wallpaper horizon slices, preserving real chroma
  const edgeSlice = Array.isArray(edges) && edges.length >= 5 ? edges : Array(5).fill(edge)
  const hasDistinctEdges = edgeSlice.some(c => c[0] !== primary[0] || c[1] !== primary[1] || c[2] !== primary[2])
  const smoothLeft = mix(edgeSlice[0], edgeSlice[1], 0.45)
  const smoothMid = mix(mix(edgeSlice[1], edgeSlice[3], 0.5), edgeSlice[2], 0.55)
  const smoothRight = mix(edgeSlice[4], edgeSlice[3], 0.45)
  const sliceInfo = (rgb, fallbackH, maxC, targetL) => {
    const [, c, h] = rgbToOklch(rgb)
    if (c < 0.02) return { h: fallbackH, c: Math.min(maxC, c * 0.8 + 0.008) }
    return { h: sanitizeHue(h, targetL), c: Math.min(maxC, c * 1.05) }
  }
  const bridgeHue = (ha, hb, targetL) => {
    const shortDiff = ((hb - ha + 540) % 360) - 180
    const shortMid = (ha + shortDiff * 0.5 + 360) % 360
    if (Math.abs(shortDiff) > 95 || (!allowGreen && shortMid >= 82 && shortMid <= 152)) return ha
    return sanitizeHue(shortMid, targetL)
  }

  let flowPrimary
  let flowSecondary
  let flowSecondaryTail
  let flowBloom
  let flowUpperRight
  let flowAccent
  let flowMid
  let flowBreath
  let backgroundEnd
  let isMonochrome = false

  if (C1 < 0.012 && C2 < 0.012) {
    isMonochrome = true
    const monoLum = rawPrimary[0] / 255
    const monoVal = Math.round((isLight ? clamp(monoLum, 0.74, 0.89) : clamp(monoLum * 0.88, 0.12, 0.34)) * 255)
    flowPrimary = [monoVal, monoVal, monoVal]
    flowSecondary = flowPrimary
    flowSecondaryTail = flowPrimary
    flowBloom = flowPrimary
    flowUpperRight = flowPrimary
    flowAccent = flowPrimary
    flowMid = flowPrimary
    flowBreath = flowPrimary
    backgroundEnd = flowPrimary
  } else if (isLight) {
    const pL = clamp(0.858 + (L1 - 0.72) * 0.14, 0.844, 0.904)
    const ph = sanitizeHue(C1 < 0.014 ? H2 : H1, pL)
    const pC = clamp((C1 < 0.014 ? C2 * 0.85 : C1) * 0.62 + 0.016, 0.036, 0.078)
    flowPrimary = oklchToRgb(pL, pC, ph, 0.84)

    const rawSpan = angleDist(H1, H2)
    const sL = clamp(0.874 + (L2 - 0.72) * 0.12, 0.858, 0.912)
    const sh = sanitizeHue((C2 < 0.014 || rawSpan < 26) ? ph : H2, sL)
    const sC = clamp((C2 < 0.014 || rawSpan < 26) ? pC * 0.92 : C2 * 0.6 + 0.016, 0.036, 0.074)
    flowSecondary = oklchToRgb(sL, sC, sh, 0.84)

    const span = angleDist(ph, sh)
    const midS = hasDistinctEdges ? sliceInfo(smoothMid, bridgeHue(ph, sh, 0.924), 0.044, 0.924) : { h: bridgeHue(ph, sh, 0.924), c: 0.034 }
    const rightS = hasDistinctEdges ? sliceInfo(smoothRight, midS.h, sC, 0.88) : { h: sh, c: sC }
    const leftS = hasDistinctEdges ? sliceInfo(smoothLeft, midS.h, pC, 0.892) : { h: ph, c: pC * 0.86 }
    const endH = hasDistinctEdges ? rightS.h : sh
    const endC = hasDistinctEdges ? clamp(rightS.c, 0.022, 0.068) : clamp(sC * 0.88, 0.034, 0.072)

    const bL = clamp(pL - 0.012, 0.834, 0.886)
    flowBloom = oklchToRgb(bL, clamp(pC * 1.08 + 0.006, 0.042, 0.084), ph, 0.86)
    flowUpperRight = oklchToRgb(0.946, clamp(rightS.c * 0.45, 0.012, 0.03), rightS.h, 0.78)

    flowAccent = oklchToRgb(0.892, clamp(leftS.c * 0.9, 0.022, 0.064), leftS.h, 0.82)

    const mL = 0.924
    const mC = clamp(Math.min((pC + sC) * (span > 95 ? 0.26 : 0.32), midS.c), 0.016, 0.042)
    flowMid = oklchToRgb(mL, mC, midS.h, 0.8)
    flowBreath = oklchToRgb(0.972, clamp(midS.c * 0.3, 0.008, 0.014), midS.h, 0.76)

    backgroundEnd = oklchToRgb(0.88, endC, endH, 0.84)
    flowSecondaryTail = oklchToRgb(sL, clamp(endC * 1.04, 0.024, 0.07), endH, 0.84)
  } else {
    const pL = clamp(0.245 + (L1 - 0.3) * 0.16, 0.232, 0.282)
    const ph = sanitizeHue(C1 < 0.014 ? H2 : H1, pL)
    const pC = clamp((C1 < 0.014 ? C2 * 0.85 : C1) * 0.76 + 0.022, 0.052, 0.098)
    flowPrimary = oklchToRgb(pL, pC, ph, 0.88)

    const rawSpan = angleDist(H1, H2)
    const sL = clamp(0.325 + (L2 - 0.35) * 0.12, 0.305, 0.35)
    const sh = sanitizeHue((C2 < 0.014 || rawSpan < 26) ? ph : H2, sL)
    const sC = clamp((C2 < 0.014 || rawSpan < 26) ? pC * 0.94 : C2 * 0.8 + 0.024, 0.056, 0.118)
    flowSecondary = oklchToRgb(sL, sC, sh, 0.88)

    const span = angleDist(ph, sh)
    const midS = hasDistinctEdges ? sliceInfo(smoothMid, bridgeHue(ph, sh, 0.215), 0.074, 0.215) : { h: bridgeHue(ph, sh, 0.215), c: 0.068 }
    const rightS = hasDistinctEdges ? sliceInfo(smoothRight, midS.h, 0.072, 0.275) : { h: sh, c: sC * 0.75 }
    const leftS = hasDistinctEdges ? sliceInfo(smoothLeft, ph, pC, 0.272) : { h: ph, c: pC }
    const endH = hasDistinctEdges ? rightS.h : sh
    const endC = hasDistinctEdges ? clamp(rightS.c * 0.9, 0.028, 0.072) : clamp(sC * 0.68, 0.048, 0.088)

    flowBloom = oklchToRgb(0.32, clamp(pC * 1.18 + 0.008, 0.068, 0.116), ph, 0.88)
    flowUpperRight = oklchToRgb(0.282, clamp(rightS.c * 0.82, 0.028, 0.072), rightS.h, 0.86)

    flowAccent = oklchToRgb(0.272, clamp(leftS.c * 1.0, 0.04, 0.094), leftS.h, 0.86)

    const mL = 0.215
    const mC = clamp(Math.min((pC + sC) * (span > 95 ? 0.34 : 0.42), midS.c), 0.032, 0.074)
    flowMid = oklchToRgb(mL, mC, midS.h, 0.84)
    flowBreath = oklchToRgb(0.345, clamp(midS.c * 0.82, 0.032, 0.068), midS.h, 0.84)

    backgroundEnd = oklchToRgb(0.228, endC, endH, 0.86)
    flowSecondaryTail = oklchToRgb(0.305, clamp(endC * 1.08, 0.032, 0.08), endH, 0.88)
  }

  const surface = backgroundEnd
  const glass = computeGlassMaterial(bodyMetrics, isLight, [flowPrimary, flowBloom, flowUpperRight, flowMid, flowBreath, flowAccent, flowSecondary, flowSecondaryTail, backgroundEnd])
  const text = isLight ? '#161a22' : '#f5f7fb'
  const cardOpacity = selectedOpacity ?? opacityForSurface(flowPrimary, flowSecondary)
  const cardText = contrastColor(mix(surface, [0, 0, 0], cardOpacity))
  const accentSource = (Math.max(...flowPrimary) - Math.min(...flowPrimary)) >= 20 ? flowPrimary : title
  const detailSource = (Math.max(...flowSecondary) - Math.min(...flowSecondary)) >= 20 && hueDistance(flowSecondary, accentSource) >= 18
    ? flowSecondary
    : (Math.max(...artist) - Math.min(...artist)) >= 20 ? artist : flowSecondary
  const accentLightRef = isLight ? glass.worstInkBackdrop : [242, 246, 252]
  const accentDarkRef = !isLight ? glass.worstInkBackdrop : [20, 25, 36]
  const accentLight = hex(readableAccent(accentSource, accentLightRef, 5.4))
  const detailLight = hex(readableAccent(detailSource, accentLightRef, 4.8))
  const accentDark = hex(readableAccent(accentSource, accentDarkRef, 6.2))
  const detailDark = hex(readableAccent(detailSource, accentDarkRef, 5.2))
  const lyricInkLight = hex(readableAccent(mix(accentSource, [18, 22, 30], 0.52), accentLightRef, 6.4))
  const lyricAltLight = hex(readableAccent(mix(detailSource, [34, 42, 56], 0.44), accentLightRef, 5.2))
  const lyricInkDark = hex(readableAccent(mix(accentSource, [242, 246, 255], 0.56), accentDarkRef, 6.8))
  const lyricAltDark = hex(readableAccent(mix(detailSource, [218, 228, 246], 0.48), accentDarkRef, 5.4))
  const stateRef = isLight ? accentLightRef : accentDarkRef
  const footerBg = backgroundEnd
  const footerLum = perceivedLuminance(footerBg)
  const footerIsLight = isLight ? footerLum >= 0.46 : footerLum >= 0.62
  const midProximity = clamp(1 - Math.abs(footerLum - 0.5) / 0.25, 0, 1)
  const footerScrimAlpha = Number((0.46 + 0.22 * midProximity).toFixed(2))
  const footerText = footerIsLight ? '#141418' : '#f4f5f8'
  const footerAccent = footerIsLight ? '#484852' : '#d2d4dc'
  const footerDetail = footerIsLight ? '#5a5a64' : '#c0c3cc'
  const flowOpacity = !isMonochrome ? 1 : 0
  const pools = [
    { cx: 180, cy: 240, rx: 560, ry: 440, color: flowBloom, peak: isLight ? 0.84 : 0.88 },
    { cx: 740, cy: 500, rx: 580, ry: 420, color: flowUpperRight, peak: isLight ? 0.68 : 0.56 },
    { cx: 480, cy: 1380, rx: 860, ry: 480, color: flowSecondaryTail, peak: isLight ? 0.78 : 0.82 },
    { cx: 200, cy: 1120, rx: 640, ry: 460, color: flowAccent, peak: isLight ? 0.64 : 0.68 },
    { cx: 450, cy: 740, rx: 560, ry: 380, color: flowBreath, peak: isLight ? 0.58 : 0.22 }
  ]
  const baseGrad = `<linearGradient id="field-base" x1="0.08" y1="0" x2="0.92" y2="1"><stop offset="0" stop-color="${hex(flowPrimary)}"/><stop offset="0.34" stop-color="${hex(flowMid)}"/><stop offset="0.68" stop-color="${hex(flowMid)}"/><stop offset="1" stop-color="${hex(backgroundEnd)}"/></linearGradient>`
  const flow = flowTemplate
    .replace('{{gradients}}', baseGrad + pools.map((pool, index) => {
      const c = hex(pool.color)
      const s1 = Number((pool.peak * 0.76).toFixed(3))
      const s2 = Number((pool.peak * 0.38).toFixed(3))
      const s3 = Number((pool.peak * 0.11).toFixed(3))
      return `<radialGradient id="field-${index}" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="${c}" stop-opacity="${pool.peak}"/><stop offset="0.28" stop-color="${c}" stop-opacity="${s1}"/><stop offset="0.56" stop-color="${c}" stop-opacity="${s2}"/><stop offset="0.82" stop-color="${c}" stop-opacity="${s3}"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>`
    }).join(''))
    .replace('{{background}}', hex(flowPrimary))
    .replace('{{opacity}}', flowOpacity)
    .replace('{{fields}}', '<rect x="-120" y="-120" width="1140" height="1840" fill="url(#field-base)"/>' + pools.map((pool, index) => `<ellipse cx="${pool.cx}" cy="${pool.cy}" rx="${pool.rx}" ry="${pool.ry}" fill="url(#field-${index})"/>`).join(''))
  const bridge = bridgeTemplate.replace('{{stops}}', edges.map((color, index) => `<stop offset="${index / (edges.length - 1)}" stop-color="${hex(color)}"/>`).join(''))
  return {
    catalog: catalogThemeFromPixels(Buffer.from([...flowPrimary, 255, ...flowSecondary, 255])),
    bridge: hex(mix(edge, flowPrimary, 0.22)),
    background: hex(flowPrimary),
    backgroundSecondary: hex(flowMid),
    backgroundEnd: hex(backgroundEnd),
    backgroundFlow: `data:image/svg+xml,${encodeURIComponent(flow)}`,
    backgroundBridge: `data:image/svg+xml,${encodeURIComponent(bridge)}`,
    tabText: contrastColor(mix(surface, tabColor, 0.86)),
    tabAccent: hex(tabPalette[0]),
    tabDetail: hex(tabPalette[1]),
    surface: hex(surface),
    accent: isLight ? accentLight : accentDark,
    detail: isLight ? detailLight : detailDark,
    lyricInk: isLight ? lyricInkLight : lyricInkDark,
    lyricAlt: isLight ? lyricAltLight : lyricAltDark,
    accentLight,
    detailLight,
    accentDark,
    detailDark,
    cardAccent: hex(cardTitle),
    cardDetail: hex(cardArtist),
    cardAccentOutline: contrastColor(cardTitle),
    cardDetailOutline: contrastColor(cardArtist),
    cardOpacity,
    cardText,
    tone: isLight ? 'light' : 'dark',
    cardStateOk: cardText !== '#f5f7fb' ? '#175438' : '#c4f5dc',
    cardStateWarning: cardText !== '#f5f7fb' ? '#624010' : '#f2d292',
    cardStateError: cardText !== '#f5f7fb' ? '#7c2030' : '#ffb4ac',
    text,
    muted: text,
    footerText,
    footerAccent,
    footerDetail,
    footerTone: footerIsLight ? 'light' : 'dark',
    footerScrimAlpha,
    glass: {
      density: glass.density,
      satPct: glass.satPct,
      brightness: glass.brightness,
      frameAlpha: glass.frameAlpha,
      cardAlpha: glass.cardAlpha,
      elevatedAlpha: glass.elevatedAlpha,
      tabAlpha: glass.tabAlpha,
      recessedAlpha: glass.recessedAlpha
    },
    accentOutline: contrastColor(title),
    detailOutline: contrastColor(artist),
    stateOk: hex(readableAccent(isLight ? [18, 128, 76] : [126, 240, 180], stateRef, 4.8)),
    stateWarning: hex(readableAccent(isLight ? [168, 102, 8] : [255, 210, 125], stateRef, 4.8)),
    stateError: hex(readableAccent(isLight ? [190, 38, 62] : [255, 168, 176], stateRef, 4.8))
  }
}

const decodeImage = (buffer) => {
  return new Promise((resolve, reject) => {
    const child = execFile(ffmpegPath(), [
      '-v', 'error', '-protocol_whitelist', 'pipe', '-i', 'pipe:0',
      '-vf', 'scale=48:max(16\\,min(120\\,trunc(48*ih/iw)))', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'
    ], { encoding: 'buffer', timeout: 2500, maxBuffer: 32 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(buffer)
  })
}

const extractTheme = async (imagePath) => {
  try {
    const pixels = await decodeImage(Buffer.isBuffer(imagePath) ? imagePath : await readFile(imagePath))
    const palette = paletteFromPixels(pixels)
    const height = Math.max(1, Math.floor(pixels.length / (48 * 4)))
    const bodyMetrics = sampleRegionMetrics(pixels, 48, height, 0.14, 0.86)
    const regionMetrics = { body: bodyMetrics }
    const rawP = clampChroma(palette[0], 0.82)
    const rawS = clampChroma(palette[1], 0.78)
    const lightCanvas = isLightCanvas(rawP, rawS, bodyMetrics)
    const [, pC, pH] = rgbToOklch(rawP)
    const rawEdges = edgePaletteFromPixels(pixels)
    const edges = rawEdges.map(color => {
      const [eL, eC, eH] = rgbToOklch(color)
      if (pC < 0.012 && eC < 0.014) return color
      const targetL = lightCanvas ? clamp(0.855 + (eL - 0.65) * 0.2, 0.825, 0.922) : clamp(0.22 + (eL - 0.3) * 0.24, 0.18, 0.31)
      const targetH = eC < 0.022 ? pH : eH
      const targetC = eC < 0.022 ? clamp(eC * 0.5, 0.008, 0.018) : clamp(eC * 0.58 + 0.006, 0.018, lightCanvas ? 0.064 : 0.078)
      return oklchToRgb(targetL, targetC, targetH, 0.78)
    })
    const edge = edges[0].map((_, index) => Math.round(edges.reduce((sum, color) => sum + color[index], 0) / edges.length))
    const flowPalette = palette
    const backgroundEnd = mix(flowPalette[0], flowPalette[1], 0.5)
    const flowColors = [flowPalette[0], backgroundEnd, flowPalette[1]]
    const backgroundColors = [...flowColors, ...edges]
    const initialOpacity = opacityForSurface(...flowPalette)
    const fontPalette = paletteFromPixels(pixels, ...backgroundColors)
    const tabBackgrounds = backgroundColors.flatMap(color => {
      const surface = mix(color, tabColor, 0.86)
      return [surface, mix(surface, [39, 52, 64], 0.1)]
    })
    const tabPalette = paletteFromPixels(pixels, ...tabBackgrounds)
      .map(color => tabBackgrounds.every(background => contrastRatio(color, background) >= 5) ? color : [0, 0, 0])
    const opacities = [...new Set([initialOpacity, ...Array.from({ length: 16 }, (_, index) => (index + 1) * 0.04)])]
      .sort((left, right) => Math.abs(left - initialOpacity) - Math.abs(right - initialOpacity))
    let cardOpacity = initialOpacity
    let cardPalette
    let bestContrast = 0
    const cardSurfaces = backgroundColors.flatMap(color => [color, mix(color, [0, 0, 0], 0.2)])
    for (const opacity of opacities) {
      const backgrounds = cardSurfaces.map(color => mix(color, [0, 0, 0], opacity))
      const candidates = paletteFromPixels(pixels, ...backgrounds)
      const cardText = luminance(mix(backgroundEnd, [0, 0, 0], opacity)) > 0.22 ? [22, 26, 34] : [245, 247, 251]
      const contrast = Math.min(...[...candidates, cardText].flatMap(color => backgrounds.map(background => contrastRatio(color, background))))
      if (contrast > bestContrast) {
        cardOpacity = opacity
        cardPalette = candidates
        bestContrast = contrast
      }
      if (contrast >= 5.4) break
    }
    return { ...themeFromPalette(palette, edge, fontPalette, cardPalette, cardOpacity, { edges, tabPalette, regionMetrics }), catalog: catalogThemeFromPixels(pixels) }
  } catch {
    return themeFromPalette()
  }
}

export const musicTheme = async (imagePath) => {
  if (!imagePath) return themeFromPalette()
  if (Buffer.isBuffer(imagePath)) return extractTheme(imagePath)
  const cached = themeCache.get(imagePath)
  if (cached && cached.expires > Date.now()) return cached.theme
  const theme = extractTheme(imagePath)
  themeCache.delete(imagePath)
  if (themeCache.size >= 64) themeCache.delete(themeCache.keys().next().value)
  themeCache.set(imagePath, { theme, expires: Date.now() + 60 * 60 * 1000 })
  return theme
}

