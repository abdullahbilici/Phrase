import test from 'node:test'
import assert from 'node:assert/strict'
import {
  scale,
  written,
  rhythm,
  restore,
  speed,
  stretch,
  transcribe,
} from './practice-source.ts'
import { target } from './practice.ts'
import { Tracker, analyse } from './practice-track.ts'
const lesson = {
  skill: 'Solo',
  piece: written('My exercise', 'A3 A3 B3 C#4+1:2'),
  bpm: 50,
}
test('Notes, duration and scale intervals survive storage', () => {
  const saved = restore(JSON.parse(JSON.stringify(lesson)), 'Copy')
  assert.equal(saved.piece.length, 5)
  assert.equal(saved.piece.notes.at(-1).m, 61)
  assert.equal(saved.piece.notes.at(-1).b, 1)
  assert.deepEqual(
    scale(60, false).notes.map((n) => n.b),
    [2, 2, 1, 2, 2, 2, 1],
  )
  assert.throws(() => written('Invalid', 'D3:0'))
  assert.throws(() => restore({}, 'Broken'))
})
for (const rate of [44100, 48000])
  test(
    '50 BPM source retains pitch at 100 and 120 BPM at ' + rate,
    async () => {
      const input = Float32Array.from({ length: rate * 2 }, (_, i) =>
        Math.sin((2 * Math.PI * 220 * i) / rate),
      )
      const copy = input.slice()
      for (const bpm of [100, 120]) {
        const [out] = await stretch({ rate, channels: [input] }, speed(50, bpm))
        assert.equal(out.length, Math.round((input.length * 50) / bpm))
        const crossings = out.filter((v, i) => v > 0 && out[i - 1] <= 0).length
        assert.ok(Math.abs((crossings * rate) / out.length - 220) < 2)
        const result = await transcribe({ rate, channels: [out] }, bpm, 'Test')
        assert.deepEqual(
          result.notes.map((n) => n.m),
          [57],
        )
      }
      assert.deepEqual(input, copy)
    },
  )
test('Silence creates no targets', async () => {
  await assert.rejects(
    transcribe(
      { rate: 48000, channels: [new Float32Array(48000)] },
      50,
      'Silence',
    ),
  )
})
function play(t, m, count, onset = false) {
  for (let i = 0; i < count; i++)
    t.feed({
      frame: t.frame + 10,
      hz: m === null ? null : 440 * 2 ** ((m - 69) / 12),
      confidence: 0.98,
      onset: onset && !i,
      level: 0.1,
    })
}
test('Follow freezes in silence, ignores duplicate frames and waits for a missed repeated note', () => {
  const t = new Tracker(lesson, 60, true)
  t.start(0, 1000)
  play(t, 57, 55, true)
  const before = t.beat
  play(t, null, 100)
  assert.equal(t.beat, before)
  play(t, 57, 80)
  assert.equal(t.index, 0)
  play(t, 59, 1)
  t.feed({ frame: t.frame, hz: 247, confidence: 1, onset: false, level: 0.5 })
  assert.equal(t.index, 0)
  play(t, 59, 3)
  assert.equal(t.index, 0)
  assert.equal(t.results[1].samples.length, 0)
  play(t, 57, 70, true)
  play(t, 59, 4)
  assert.equal(t.index, 2)
  t.seek(0.1)
  assert.equal(t.index, 0)
  assert.ok(t.results.every((r) => !r.samples.length))
})
test('Follow waits through mistakes and a four-note run-up without skipping ahead', () => {
  const piece = written('Run-up', 'C4 D4 E4 F4 G4 A4 B4 C5')
  const t = new Tracker({ ...lesson, piece }, 60, true)
  t.start(0, 1000)
  for (const pitch of [60, 62, 64, 65]) play(t, pitch, 100, true)
  const before = t.beat
  for (const pitch of [69, 71, 72, 60, 62, 64, 65]) {
    play(t, pitch, 55, true)
    assert.equal(t.beat, before)
  }
  play(t, 67, 55, true)
  play(t, 69, 5, true)
  assert.equal(t.index, 5)
  assert.ok(t.results[4].samples.length > 0)
})
test('A run-up that contains the waiting pitch does not advance prematurely', () => {
  const piece = written('Run-up', 'C4 D4 E4 F4 E4 A4')
  const t = new Tracker({ ...lesson, piece }, 60, true)
  t.start(0, 1000)
  for (const pitch of [60, 62, 64, 65]) play(t, pitch, 100, true)
  const before = t.beat
  for (const pitch of [68, 60, 62, 64, 65]) {
    play(t, pitch, 55, true)
    assert.equal(t.beat, before)
  }
  play(t, 64, 55, true)
  assert.equal(t.index, 4)
})
test('Seeking inside a note does not count as playing it', () => {
  const t = new Tracker(lesson, 60, true)
  t.seek(1.8)
  t.start(0, 1000)
  play(t, 59, 50, true)
  assert.equal(t.index, 1)
  play(t, 57, 25, true)
  play(t, 59, 10, true)
  assert.equal(t.index, 2)
})
test('A real attack admits an early repeat', () => {
  const t = new Tracker(lesson, 60, true)
  t.start(0, 1000)
  play(t, 57, 65, true)
  play(t, 57, 5, true)
  assert.equal(t.index, 1)
})
test('Timing clock advances without input, matches once and removes common latency', () => {
  const t = new Tracker(
    { ...lesson, piece: rhythm(1), skill: 'Timing' },
    60,
    false,
  )
  t.start(0, 1000, 4)
  assert.equal(t.beat, -4)
  for (const frame of [4050, 4100, 5070, 6030])
    t.feed({ frame, hz: null, confidence: 0, onset: true, level: 0.2 })
  assert.deepEqual(
    t.offsets(0, 4).map((v) => (v === null ? null : Math.round(v))),
    [0, 20, -20, null],
  )
  t.clock(12000)
  assert.equal(t.beat, 8)
})
test('Bend hold needs contiguous observations, a measured peak and return', () => {
  const samples = [60, 60, 60, 60, 61, 62, 62, null, 62, 62, 60].map(
    (m, i) => ({ m, at: i / 100 }),
  )
  assert.equal(analyse(samples, 60, 2).returned, false)
  const complete = analyse(
    samples.map((s) => ({ ...s, m: s.m ?? 62 })),
    60,
    2,
  )
  assert.equal(complete.returned, true)
  assert.equal(complete.peak, 2)
})
test('Scale bends accept another octave and wait for the base before a bend', () => {
  const t = new Tracker(
    { piece: scale(60, false), skill: 'Bend', bpm: 60 },
    60,
    true,
  )
  t.start(0, 1000)
  play(t, 50, 8)
  assert.equal(t.beat, 0)
  play(t, 48, 30)
  play(t, 50, 50)
  play(t, 48, 20)
  const a = analyse(t.results[0].samples, 60, 2)
  assert.equal(a.start, 60)
  assert.equal(a.peak, 2)
  assert.equal(a.returned, true)
})
test('Extracted targets retain rests and distinguish stable pitches', async () => {
  const rate = 48000
  const raw = Float32Array.from({ length: rate }, (_, i) => {
    const t = i / rate
    return t < 0.1 || (t > 0.4 && t < 0.6)
      ? 0
      : Math.sin(2 * Math.PI * (t < 0.4 ? 220 : 330) * t)
  })
  const piece = await transcribe({ rate, channels: [raw] }, 60, 'Recorded')
  assert.deepEqual(
    piece.notes.map((n) => n.m),
    [57, 64],
  )
  assert.ok(piece.notes[1].t - piece.notes[0].t - piece.notes[0].d > 0.1)
  assert.equal(
    restore({ piece, skill: 'Solo', bpm: 60 }, 'Saved').piece.length,
    1,
  )
})
test('A second onset 145 ms before an eighth note leaves that note empty', () => {
  const t = new Tracker(
    { piece: rhythm(2), skill: 'Timing', bpm: 120 },
    120,
    false,
  )
  t.start(0, 1000, 0.3)
  for (const frame of [300, 405, 800]) {
    t.feed({ frame, hz: null, level: 0.2, confidence: 0, onset: true })
  }
  assert.deepEqual(
    t.results.slice(0, 3).map((r) => r.attack),
    [0, null, 0],
  )
})

for (const skill of ['Solo', 'Bend']) {
  test(
    skill + ' waits for a stable bend target, then requires an actual return',
    () => {
      const piece = written('Exercise', 'A3+2:4')
      const t = new Tracker({ skill, piece, bpm: 120 }, 120, true)
      t.start(0, 1000)
      play(t, 57, 280)
      assert.equal(t.done, false)
      assert.equal(t.waiting, true)
      assert.equal(t.bendDestination, 59)
      const before = t.beat
      play(t, 58, 250)
      assert.ok(t.beat >= before)
      assert.equal(t.done, false)
      play(t, 59, 2)
      play(t, 57, 200)
      assert.equal(t.done, false)
      assert.equal(t.bendDestination, 59)
      play(t, 59, 250)
      assert.equal(t.done, false)
      assert.equal(t.bendDestination, 57)
      play(t, null, 30)
      assert.equal(t.done, false)
      play(t, 57, 80)
      assert.equal(t.done, true)
    },
  )
}
function curvedTracker(curve, bend, art) {
  const piece = written('Technique', 'A3')
  Object.assign(piece.notes[0], { curve, b: bend, art })
  const t = new Tracker({ skill: 'Solo', piece, bpm: 120 }, 120, true)
  t.start(0, 1000)
  return t
}
test('A pre-bend that releases and rises again must reach each turning point in order', () => {
  const t = curvedTracker(
    [
      [0, 2],
      [0.2, 2],
      [0.5, 0],
      [0.6, 0],
      [1, 2],
    ],
    2,
  )
  play(t, 59, 100)
  assert.equal(t.done, false)
  assert.equal(t.bendDestination, 57)
  play(t, 57, 100)
  assert.equal(t.done, false)
  assert.equal(t.bendDestination, 59)
  play(t, 59, 60)
  assert.equal(t.done, true)
})
test('A bend ending at the top requires no artificial return', () => {
  const t = curvedTracker(
    [
      [0, 0],
      [0.4, 0],
      [1, 2],
    ],
    2,
  )
  play(t, 57, 120)
  assert.equal(t.done, false)
  play(t, 59, 55)
  assert.equal(t.done, true)
})
test('Approach slides are independent of bend gates', () => {
  for (const delta of [-2, 2]) {
    const t = curvedTracker(
      [
        [0, delta],
        [0.2, 0],
      ],
      0,
      'Slide',
    )
    for (let i = 0; i < 10; i++) play(t, 57 + delta * (1 - i / 10), 1)
    play(t, 57, 50)
    assert.equal(t.done, true)
  }
})
test('An early attack on a later note cannot bypass an unfinished Solo bend', () => {
  const piece = written('Exercise', 'A3+2:4 C4')
  const t = new Tracker({ skill: 'Solo', piece, bpm: 120 }, 120, true)
  t.start(0, 1000)
  play(t, 57, 60)
  play(t, 59, 110)
  play(t, 60, 40, true)
  assert.equal(t.index, 0)
  assert.equal(t.bendDestination, 57)
  play(t, 57, 70)
  play(t, 60, 20, true)
  assert.equal(t.index, 1)
})

// Exercise long runs and cumulative time rounding with generated test events.
const pulseTrain = written(
  'Alternating pulses',
  Array.from({ length: 128 }, (_, i) => (i % 2 ? 'A3:0.25' : 'D4:0.5')).join(
    ' ',
  ),
)
for (const piece of [pulseTrain, scale(60, false)]) {
  for (const bpm of [50, 75, 100, 120]) {
    test(
      'Follow confirms every note and completes ' +
        piece.title +
        ' at ' +
        bpm +
        ' BPM',
      () => {
        const t = new Tracker({ piece, bpm, skill: 'Solo' }, bpm, true)
        t.start(0, 48000)
        const frames = (beats) => Math.round((beats * 6000) / bpm)
        let frame = 0
        for (const n of piece.notes) {
          const count = frames(n.t + n.d) - frames(n.t)
          for (let i = 0; i < count; i++) {
            const midi = target(n, i / count)
            t.feed({
              frame: (frame += 480),
              hz: 440 * 2 ** ((midi - 69) / 12),
              confidence: 1,
              level: 0.2,
              onset: i === 0,
            })
          }
          assert.ok(t.index >= n.i, 'Stalled before note ' + n.i)
          assert.ok(
            t.results[n.i].samples.some((s) => s.m !== null),
            'Skipped note ' + n.i,
          )
        }
        assert.equal(t.done, true)
        assert.equal(t.beat, piece.length)
      },
    )
  }
}

// Bundle only the view's pure summary function in memory. Electron's shell
// and its state initialise window APIs and must never run in these tests.
async function loadFeedback() {
  const { build } = await import('esbuild')
  const result = await build({
    stdin: {
      contents: "export { feedback } from './practice-view.tsx'",
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    platform: 'node',
    jsx: 'automatic',
    write: false,
    format: 'esm',
    plugins: [
      {
        name: 'exclude-desktop-side-effects',
        setup(b) {
          b.onResolve(
            { filter: /^\.\/(library|panel|state|v2)\.tsx?$/ },
            ({ path }) => ({ path, external: true, sideEffects: false }),
          )
        },
      },
    ],
  })
  return (
    await import(
      'data:text/javascript;base64,' +
        Buffer.from(result.outputFiles[0].contents).toString('base64')
    )
  ).feedback
}
test('Exercise feedback uses real observations and explains insufficient evidence', async () => {
  const feedback = await loadFeedback()
  const solo = new Tracker(
    { ...lesson, piece: written('Test', 'A3') },
    60,
    false,
  )
  solo.start(0, 1000)
  play(solo, null, 20)
  play(solo, 57, 2)
  assert.match(feedback(solo), /No stable pitch/)
  play(solo, 57.2, 50)
  assert.match(feedback(solo), /20 cents/)
  const bend = new Tracker(
    { skill: 'Bend', piece: scale(60, false), bpm: 60 },
    60,
    true,
  )
  bend.start(0, 1000)
  play(bend, 60, 40)
  assert.match(feedback(bend), /No steady hold/)
  play(bend, 62, 51)
  assert.match(feedback(bend), /0\.50 s\. No return/)
  play(bend, 60, 10)
  assert.match(feedback(bend), /Return detected/)
  const timing = new Tracker(
    { skill: 'Timing', piece: rhythm(1), bpm: 60 },
    60,
    false,
  )
  timing.start(0, 1000, 1)
  assert.match(feedback(timing), /No attacks/)
  const hit = (frame) =>
    timing.feed({ frame, hz: null, level: 0.2, confidence: 0, onset: true })
  hit(1000)
  hit(2040)
  assert.match(feedback(timing), /at least three/)
  hit(2960)
  assert.match(feedback(timing), /40 ms across 3 measured attacks/)
})

import { pitchWindow, plotLabels } from './practice-plot.ts'
test('A wide leap moves the pitch view continuously before reaching the cursor', () => {
  const { notes } = written('Leap', 'C3:8 C5:8')
  const view = (b) => pitchWindow(notes, b, 8)
  assert.ok(view(5).mid > view(0).mid)
  for (let b = 0; b <= 16; b += 0.01) {
    const a = view(b),
      next = view(b + 0.01)
    assert.ok(Math.abs(a.mid - next.mid) < 0.1)
    assert.ok(Math.abs(a.range - next.range) < 0.2)
  }
})
test('Fast chromatic notes get separate readable labels', () => {
  const { notes } = written('Fast', 'G4:0.25 G#4:0.25 A4:0.25 G#4:0.25')
  const labels = plotLabels(
    notes,
    (t) => t * 90,
    (m) => 150 - (m - 67) * 12,
    300,
  )
  assert.equal(labels.length, 4)
  labels.forEach((a, i) => {
    for (const b of labels.slice(i + 1))
      assert.ok(Math.abs(a.x - b.x) >= 36 || Math.abs(a.y - b.y) >= 18)
  })
})

test('Follow holds at six during a restart even when the next two targets match the return', () => {
  const piece = written('Return', 'E2 A2 D3 A3 E4 A4 A2 D3 B3')
  for (const restart of [true, false]) {
    const t = new Tracker({ ...lesson, piece }, 120, true)
    t.seek(6)
    t.start(0, 1000)
    if (restart) play(t, 40, 50, true)
    play(t, 45, 50, true)
    play(t, 50, 50, true)
    if (restart) {
      assert.equal(t.beat, 6)
      assert.equal(t.results[6].samples.length, 0)
      play(t, 57, 50, true)
      play(t, 64, 50, true)
      play(t, 69, 50, true)
      assert.equal(t.beat, 6)
      play(t, 45, 50, true)
      play(t, 50, 50, true)
    }
    assert.equal(t.beat, 8)
  }
})
test('A chord containing the expected tone or an uncertain tone never earns pitch credit', () => {
  const t = new Tracker(lesson, 60, true)
  t.start(0, 1000)
  for (let i = 0; i < 100; i++)
    t.feed({
      frame: t.frame + 10,
      hz: 220,
      confidence: 1,
      level: 0.1,
      onset: false,
      uncertain: i < 50,
      candidates:
        i < 50 ? [] : [220, 330].map((hz) => ({ hz, confidence: 0.9 })),
    })
  assert.equal(t.beat, 0)
  assert.deepEqual(t.results[0].samples, [])
})

test('Transcription rejects phantom fundamentals but preserves an actual fundamental', async () => {
  for (const rate of [44100, 48000, 96000]) {
    const pcm = (freqs) => ({
      rate,
      channels: [
        Float32Array.from({ length: rate / 2 }, (_, i) =>
          freqs.reduce(
            (v, f) => v + 0.1 * Math.sin((2 * Math.PI * i * f) / rate),
            0,
          ),
        ),
      ],
    })
    for (const pair of [
      [220, 330],
      [328, 393],
    ])
      await assert.rejects(
        transcribe(pcm(pair), 60, 'Pair'),
        /No stable single notes/,
      )
    const result = await transcribe(pcm([110, 220, 330]), 60, 'Mono')
    assert.deepEqual(
      result.notes.map((n) => n.m),
      [45],
    )
  }
})
