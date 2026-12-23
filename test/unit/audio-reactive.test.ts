import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REACTIVE_BINS, REACTIVE_SAMPLE_RATE, analyzePcmReactive } from '../../src/render/audio-reactive'

function tone(frequency: number, amplitude: number, seconds: number): Float32Array {
  const samples = Math.ceil(seconds * REACTIVE_SAMPLE_RATE)
  const pcm = new Float32Array(samples)
  for (let i = 0; i < samples; i += 1) pcm[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / REACTIVE_SAMPLE_RATE)
  return pcm
}

test('offline analyser produces real non-zero 1024-bin spectrum and boosted bands for an audible tone', () => {
  const frames = analyzePcmReactive(tone(1000, 0.3, 1), { fps: 30, frameCount: 20 })
  assert.equal(frames.frameCount, 20)
  assert.equal(frames.bands.length, 20 * 6)
  const silence = frames.frame(0)
  assert.equal(silence.power, 0)
  assert.equal(Buffer.from(silence.spectrum, 'base64').length, REACTIVE_BINS)
  const audible = frames.frame(12)
  const bins = Buffer.from(audible.spectrum, 'base64')
  assert.equal(bins.length, 1024)
  assert.ok(bins.reduce((sum, value) => sum + value, 0) > 1000, 'FFT bytes are not empty')
  let peak = 0
  for (let i = 1; i < bins.length; i += 1) if (bins[i] > bins[peak]) peak = i
  const frequency = (peak * REACTIVE_SAMPLE_RATE) / 2048
  assert.ok(frequency > 900 && frequency < 1100, `1kHz tone peak landed at ${frequency.toFixed(1)}Hz`)
  assert.ok(audible.bass < audible.vocal, '1kHz energy belongs to vocal/mid bands, not bass')
  assert.ok(audible.mid > 0 && audible.vocal > 0, '1kHz tone energizes mid/vocal bands')
  assert.equal(audible.power, 0, 'power is derived from bass+lowMid, so a pure 1kHz tone leaves it at zero')
  assert.equal(frames.frame(9999).spectrum, frames.frame(19).spectrum, 'frame lookup is clamped to timeline')
})

test('silent PCM maps to zero spectrum/bands and invalid fps is rejected', () => {
  const frames = analyzePcmReactive(new Float32Array(REACTIVE_SAMPLE_RATE), { fps: 30, frameCount: 10 })
  for (let i = 0; i < 10; i += 1) {
    const frame = frames.frame(i)
    assert.equal(frame.power, 0)
    assert.equal(frame.mid, 0)
    assert.equal(Buffer.from(frame.spectrum, 'base64').reduce((a, b) => a + b, 0), 0)
  }
  assert.throws(() => analyzePcmReactive(new Float32Array(10), { fps: 0, frameCount: 1 }), /fps/)
  assert.throws(() => analyzePcmReactive(new Float32Array(10), { fps: 30, frameCount: 1, fftSize: 1000 }), /power of two/)
})
