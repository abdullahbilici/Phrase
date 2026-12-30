import test from 'node:test'
import assert from 'node:assert/strict'
import { cutAudio, wavePath } from './loop-cut.ts'
const rate = 48000
const samples = Float32Array.from(
  { length: rate * 2 },
  (_, i) => i / (rate * 2),
)
const audio = { rate, channels: [samples, samples.map((x) => -x)] }
test('Loop boundaries use source frames and preserve each channel', () => {
  const result = cutAudio(audio, [0.001, 1.002])
  result.channels.forEach((ch, i) =>
    assert.deepEqual(ch, audio.channels[i].slice(48, 48096)),
  )
  result.channels[0][0] = 42
  assert.notEqual(audio.channels[0][48], 42)
  assert.throws(() => cutAudio(audio, [1, 1]))
  assert.throws(() => cutAudio({ ...audio, rate: 100 }, [0, 121]))
})
test('Seam preview puts selected end immediately before selected start', () => {
  const result = cutAudio(audio, [0.1, 1.9], true)
  assert.equal(result.channels[0].length, rate)
  assert.equal(result.channels[0][23999], samples[91199])
  assert.equal(result.channels[0][24000], samples[4800])
  assert.deepEqual(
    cutAudio(audio, [0.1, 0.3], true),
    cutAudio(audio, [0.1, 0.3]),
  )
})
test('Loop waveform includes transients in the second channel', () => {
  const empty = new Float32Array(rate)
  const stereo = { rate, channels: [empty, empty.slice()] }
  const before = wavePath(stereo)
  stereo.channels[1][rate - 1] = -1
  assert.notEqual(wavePath(stereo), before)
})
