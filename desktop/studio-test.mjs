import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMedia } from './media.mjs'
import { reamp } from './reamp.mjs'
import {
  empty,
  clip,
  track,
  slice,
  capture,
  arrangeBacking,
  alignJam,
  duration,
  recording,
  mix,
  key,
  hydrate,
  renderTrack,
  clipWarning,
  samplePeak,
} from './studio-audio.ts'

test('Stereo pan, master, mute, solo and rate conversion', () => {
  const p = empty(),
    t = track('Backing', 'original')
  p.tracks.push(t)
  t.takes[0] = [clip('b', 0.25, 1)]
  t.level = 100
  t.pan = -50
  p.master = 50
  const pool = new Map([
    [
      key(t, 'b'),
      { channels: [Float32Array.of(1, 0), Float32Array.of(-1, 0)], rate: 2 },
    ],
  ])
  const render = () => mix(p, pool, 4).channels.map((ch) => [...ch])
  const zero = [0, 0, 0, 0, 0]
  assert.deepEqual(render(), [[0, 0.5, 0.25, 0, 0], zero])
  t.pan = 50
  assert.deepEqual(render(), [zero, [0, -0.5, -0.25, 0, 0]])
  t.mute = true
  assert.deepEqual(render(), [zero, zero])
  t.mute = false
  p.tracks[1].solo = true
  assert.deepEqual(render(), [zero, zero])
})
test('Trim and split preserve source offsets and fades. Punch retains prior take.', () => {
  const p = empty(),
    t = p.tracks[1],
    pool = new Map()
  capture(p, 'a', 0, 1)
  const c = t.takes[0][0]
  c.fadeIn = c.fadeOut = 0.5
  pool.set(key(t, 'a'), { rate: 8, channels: [new Float32Array(8).fill(1)] })
  pool.set(key(t, 'b'), { rate: 8, channels: [new Float32Array(2).fill(-1)] })
  const render = () => [...renderTrack(p, t, pool, 8, 0, 1).channels[0]]
  const before = render()
  assert.deepEqual(before, [0, 0.25, 0.5, 0.75, 0.75, 0.5, 0.25, 0])
  t.takes[0] = [slice(c, 0, 0.25), slice(c, 0.25, 1)]
  assert.deepEqual(render(), before)
  capture(p, 'b', 0.125, 0.25)
  assert.deepEqual(render(), [0, -1, -1, 0.75, 0.75, 0.5, 0.25, 0])
  p.take = 0
  assert.deepEqual(render(), before)
})
test('Native drive, printed WAV and dry reamp survive a Studio project round trip', async (ctx) => {
  const dir = await mkdtemp(join(tmpdir(), 'phrase-studio-'))
  ctx.after(() => rm(dir, { recursive: true, force: true }))
  const exe =
    process.env.PHRASE_STUDIO_ENGINE ??
    fileURLToPath(new URL('../build/phrase_live', import.meta.url))
  const root = join(dir, 'profile')
  const open = () =>
    createMedia(root, undefined, (options) => reamp(exe, dir, options))
  const media = open()
  const rate = 48000,
    samples = Float32Array.from(
      { length: 8193 },
      (_, i) => 0.2 * Math.sin(i * 0.0576),
    )
  const patch = {
    version: 1,
    nodes: [
      {
        id: 'drive',
        model: 'soft-overdrive',
        a: 'input',
        params: { drive: 24 },
      },
    ],
    output: 'drive',
  }
  const wet = await reamp(exe, dir, { rate, samples, patch })
  assert.notDeepEqual(wet, samples)
  const asset = await media.saveAsset({
    asset: { kind: 'recording', name: 'Source' },
    audio: {
      dry: { rate, channels: [samples] },
      wet: { rate, channels: [wet] },
    },
  })
  const p = empty(),
    [d, w] = p.tracks
  capture(p, asset.id, 0, samples.length / rate)
  const read = (track) => media.readAudio({ id: asset.id, track })
  const dry = await read('dry'),
    printed = await read('wet')
  const pool = new Map([
    [key(w, asset.id), printed],
    [key(d, asset.id), dry],
  ])
  const before = mix(p, pool)
  const files = () =>
    readdir(join(root, 'Media')).then((names) =>
      names.filter((n) => n.endsWith('.wav')).sort(),
    )
  const sources = await files()
  assert.equal(sources.length, 2)
  const original = await media.saveAsset({ asset: recording(p, 'Original') })
  assert.deepEqual(await files(), sources)
  d.rig = { name: 'Drive', patch }
  d.mute = false
  w.mute = true
  pool.set(key(d, asset.id), {
    rate,
    channels: [
      await reamp(exe, dir, { rate, samples: dry.channels[0], patch }),
    ],
  })
  const audio = mix(p, pool)
  assert.deepEqual(audio, before)
  p.bpm = 107
  const saved = await media.saveAsset({
    asset: recording(p, 'Mix'),
  })
  assert.equal(saved.bpm, 107)
  assert.notEqual(saved.id, original.id)
  assert.deepEqual(await files(), sources)
  const reopened = open()
  assert.deepEqual(await reopened.readAudio({ id: original.id }), before)
  assert.deepEqual(
    await reopened.readAudio({ id: asset.id, track: 'wet' }),
    printed,
  )
  const project = (await reopened.library({ action: 'list' })).find(
    (x) => x.id === saved.id,
  ).data.project
  assert.deepEqual(
    await reopened.readAudio({ id: saved.id }),
    mix(project, pool),
  )
  assert.deepEqual((await read('dry')).channels[0], samples)
  assert.deepEqual(await files(), sources)
})

test('Jam repeat extends through a partial final pass and paused backing stays muted', () => {
  const t = track('Backing', 'original')
  t.takes[0].push(clip('song', 0, 2))
  arrangeBacking(t, 5.25, false, true)
  assert.equal(t.mute, true)
  assert.equal(t.takes[0].length, 1)
  arrangeBacking(t, 5.25, true, false)
  assert.equal(t.mute, false)
  assert.equal(t.takes[0].length, 1)
  arrangeBacking(t, 5.25, true, true)
  assert.deepEqual(
    t.takes[0].map((c) => [c.start, c.length, c.offset]),
    [
      [0, 2, 0],
      [2, 2, 0],
      [4, 1.25, 0],
    ],
  )
})

test('24 minutes of sectioned audio mix as 10 + 10 + 4 minutes with exact backing offsets', () => {
  const rate = 48000
  const backing = Float32Array.from({ length: 1000 }, (_, i) => i / 1000)
  for (const [sourceOffset, length] of [
    [0, 600],
    [600, 600],
    [1200, 240],
  ]) {
    const p = empty(),
      t = track('Jam backing', 'original')
    const start = (993 + sourceOffset) % 1000
    capture(p, 'part', 0, length)
    t.takes[0] = [clip('song', 0, 1000)]
    alignJam(p, t, {
      start,
      sourceOffset,
      backingPlaying: true,
      backingLoop: true,
    })
    assert.equal(duration(p), length)
    assert.equal(p.tracks[0].takes[0][0].start, 0)
    assert.equal(t.takes[0][0].offset, start)
    t.level = 100
    p.master = 100
    const wet = new Float32Array(length * rate)
    wet[8 * rate] = -0.125
    wet[wet.length - 1] = -0.25
    p.tracks[1].level = 100
    const pool = new Map([
      [key(t, 'song'), { rate: 1, channels: [backing] }],
      [key(p.tracks[1], 'part'), { rate, channels: [wet] }],
    ])
    const audio = mix(p, pool)
    assert.equal(audio.channels[0].length, rate * length)
    assert.equal(audio.channels[0][0], backing[start])
    assert.ok(
      Math.abs(
        audio.channels[0][rate * 8] - backing[(start + 8) % 1000] + 0.125,
      ) < 1e-6,
    )
    if (!sourceOffset) assert.equal(audio.channels[1][rate * 7], 0)
    assert.ok(
      Math.abs(
        audio.channels[1].at(-1) - backing[(start + length) % 1000] + 0.25,
      ) < 1e-5,
    )
    assert.ok(audio.channels[0].byteLength * 2 + 44 <= 512 * 1024 ** 2)
  }
})
test('Late starts trim a non-repeating backing. Ordinary takes retain the song timeline.', () => {
  for (const [start, sourceOffset, seconds] of [
    [3, 0, 30],
    [1590, undefined, 1600],
    [3, undefined, 30],
  ]) {
    const p = empty(),
      t = track('Backing', 'original')
    capture(p, 'part', 0, 20)
    t.takes[0] = [clip('song', 0, seconds)]
    alignJam(p, t, { start, sourceOffset, backingPlaying: true })
    const short = sourceOffset === undefined && seconds === 30
    assert.equal(p.tracks[0].takes[0][0].start, short ? 3 : 0)
    assert.equal(t.takes[0][0].offset, short ? 0 : start)
    assert.equal(
      t.takes[0][0].length,
      short ? 30 : Math.min(20, seconds - start),
    )
    assert.equal(duration(p), short ? 30 : 20)
  }
})

function stereoFixture(hz, seconds = 1, rate = 96000) {
  const p = empty(),
    t = p.tracks[1]
  t.level = p.master = 100
  const left = Float32Array.from(
    { length: Math.round(rate * seconds) },
    (_, i) => 0.1 * Math.sin((2 * Math.PI * hz * i) / rate),
  )
  const source = { rate, channels: [left, left.map((x) => -x)] }
  const pool = new Map([[key(t, 'src'), source]])
  t.takes[0] = [clip('src', 0, left.length / rate)]
  return { p, t, pool, source }
}
test('96 to 48 kHz preserves 18 kHz and rejects the 30 kHz alias by at least 80 dB', () => {
  for (const hz of [18000, 30000]) {
    const { p, pool } = stereoFixture(hz)
    const [l, r] = mix(p, pool).channels
    assert.equal(l.length, 48000)
    let power = 0
    for (let i = 64; i < l.length - 64; i++) {
      power += l[i] * l[i]
      assert.ok(l[i] === -r[i])
    }
    const db = 20 * Math.log10(Math.sqrt((2 * power) / (l.length - 128)) / 0.1)
    assert.ok(hz === 18000 ? Math.abs(db) <= 0.2 : db < -80, String(db))
  }
})
test('Noninteger resampling preserves offsets, gain, fades, splits and the eight-second boundary', () => {
  const { p, t, pool } = stereoFixture(1234, 8.25, 88200)
  const c = t.takes[0][0]
  c.fadeOut = 0.25
  const whole = renderTrack(p, t, pool, 48000, 0, 8.25)
  t.takes[0] = [slice(c, 0, 7.9995), slice(c, 7.9995, 8.25)]
  const output = mix(p, pool)
  assert.equal(output.channels[0].length, 396000)
  for (let i = 0; i < 396000; i++) {
    assert.ok(Math.abs(output.channels[0][i] - whole.channels[0][i]) < 1e-6)
    assert.ok(output.channels[0][i] === -output.channels[1][i])
  }
  const part = renderTrack(p, t, pool, 48000, 7.999, 8.001)
  assert.deepEqual(part.channels[0], whole.channels[0].slice(383952, 384048))
})
test('Trim does not mix samples outside the source range or shift a transient', () => {
  const { p, t, pool, source } = stereoFixture(0)
  const l = source.channels[0]
  l[23999] = l[72000] = 1
  t.takes[0] = [slice(t.takes[0][0], 0.25, 0.75)]
  const read = () => renderTrack(p, t, pool, 48000, 0.25, 0.75).channels[0]
  assert.equal(samplePeak(read()), 0)
  l[48000] = 1
  const impulse = read()
  assert.equal(impulse.indexOf(samplePeak(impulse)), 12000)
})
test('Mix reports the peak before clamping and never normalises the remaining audio', () => {
  const { p, t, pool, source } = stereoFixture(0, 1, 48000)
  source.channels[0][0] = 0.125
  source.channels[1][1] = -1.2
  let peak
  const output = mix(p, pool, 48000, (v) => (peak = v))
  assert.match(clipWarning(peak), /\+1.6 dBFS/)
  assert.equal(output.channels[0][0], 0.125)
  assert.equal(output.channels[1][1], -1)
  assert.equal(source.channels[1][1], Math.fround(-1.2))
  t.level = 50
  assert.equal(
    mix(p, pool, 48000, (v) => (peak = v)).channels[1][1],
    Math.fround(-0.6),
  )
  assert.equal(clipWarning(peak), '')
})

test('Hydration reuses one dry source for edits, split clips and multiple rigs', async () => {
  const source = { rate: 48000, channels: [new Float32Array(48000).fill(0.25)] }
  const p = empty(),
    t = p.tracks[0],
    pool = new Map()
  t.takes = [
    [clip('shared', 0, 0.5), clip('shared', 0.5, 0.5)],
    [clip('other', 0, 1)],
  ]
  const reads = [],
    renders = []
  const read = async (id, kind) => {
    reads.push([id, kind])
    return source
  }
  const render = async (patch, samples, rate) => {
    assert.equal(samples, source.channels[0])
    assert.equal(rate, source.rate)
    renders.push(patch)
    return samples.map((x) => x * patch.factor)
  }
  for (const factor of [2, 3, 2]) {
    t.rig = { name: 'Variant', patch: { factor } }
    await hydrate(pool, t, read, render, 0)
    assert.equal(pool.get(key(t, 'shared')).channels[0][0], 0.25 * factor)
  }
  assert.deepEqual(reads, [['shared', 'dry']])
  assert.deepEqual(renders, [{ factor: 2 }, { factor: 3 }])
  assert.equal(source.channels[0][0], 0.25)
  t.takes[0][0].length = 2
  await assert.rejects(hydrate(pool, t, read, render, 0), /bounds/)
})
