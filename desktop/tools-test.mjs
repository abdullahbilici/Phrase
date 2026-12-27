import test from 'node:test'
import assert from 'node:assert/strict'
import {
  detectString,
  degreeName,
  fingering,
  frequency,
  tuningTrace,
  tunings,
  chords,
} from './tools-music.ts'

for (const [t, { name, open }] of tunings.entries()) {
  test(name + ' has three complete, distinct root-position shapes per chord', () => {
    const tones = [
      [0, 3, 7],
      [0, 4, 7],
      [0, 4, 7, 10],
      [0, 3, 7, 10],
    ]
    for (let root = 0; root < 12; root++)
      for (const [c, chord] of chords.entries()) {
        const shapes = new Set()
        for (let s = 0; s < 3; s++) {
          const grip = fingering(t, root, c, s)
          const description = [root, chord, grip].join(' ')
          assert.equal(grip.length, 6)
          assert.ok(
            grip.every((f) => Number.isInteger(f) && f >= -1 && f <= 16),
            description,
          )
          const fretted = grip.filter((f) => f > 0)
          assert.ok(!fretted.length || Math.max(...fretted) - Math.min(...fretted) <= 4, description)
          const pitches = grip.flatMap((f, i) => (f < 0 ? [] : [open[i] + f]))
          assert.equal(Math.min(...pitches) % 12, root, description)
          assert.deepEqual(new Set(pitches.map((n) => (n - root) % 12)), new Set(tones[c]), description)
          shapes.add(grip.join())
        }
        assert.equal(shapes.size, 3)
      }
  })
}

test('standard open shapes', () => {
  assert.deepEqual(fingering(0, 9, 0, 1), [-1, 0, 2, 2, 1, 0])
  assert.deepEqual(fingering(0, 4, 1, 0), [0, 2, 2, 1, 0, 0])
  assert.deepEqual(fingering(0, 2, 2, 2), [-1, -1, 0, 2, 1, 2])
})

test('tuner uses reference frequency, frame time and gaps', () => {
  assert.equal(frequency(45, 432), 108)
  const point = (frame, hz = 110, confidence = 1) => ({ frame, hz, confidence })
  const trace = (points) => tuningTrace(points, 6000, 1000, 110)
  const result = trace([
    point(999),
    point(1000),
    point(1020),
    point(1030, null),
    point(1040),
    point(6000, 110 * 2 ** (-8 / 1200)),
  ])
  assert.equal(result.cents, -8)
  assert.equal(result.path.match(/[ML]/g).join(''), 'MMML')
  for (const last of [point(6000, null), point(6000, 110, 0.1), point(5700)])
    assert.equal(trace([last]).cents, null)
})

test('scale and chord tones follow the degree letter', () => {
  assert.equal(degreeName(4, 4), 'G♯')
  assert.equal(degreeName(1, 4), 'E♯')
  assert.equal(degreeName(49, 11, true), 'B♯3')
  assert.equal(degreeName(8, 3), 'C♭')
})

test('Auto detects the octave, tuning and reference of each open string', () => {
  for (const { open } of tunings)
    for (const reference of [432, 440, 444]) {
      open.forEach((m, i) => {
        const points = Array.from({ length: 10 }, (_, j) => ({
          frame: j * 480,
          hz: frequency(m + 0.32, reference),
          confidence: 0.9,
        }))
        assert.equal(detectString(points, 4800, 48000, open, reference).string, i)
      })
    }
})

test('Auto holds through noise and silence, then isolates the new string history', () => {
  const { open } = tunings[0]
  const points = []
  let frame = 0
  const feed = (m, count, confidence = 1) => {
    for (let i = 0; i < count; i++)
      points.push({ frame: (frame += 10), hz: m === null ? null : frequency(m, 440), confidence })
    return detectString(points, frame, 1000, open, 440)
  }
  assert.equal(feed(42.5, 20).string, null)
  assert.equal(feed(40, 15).string, 0)
  assert.equal(feed(45, 6).string, 0)
  assert.equal(feed(45, 30, 0.4).string, 0)
  assert.equal(feed(null, 100).string, 0)
  const switched = feed(45, 12)
  assert.equal(switched.string, 1)
  assert.equal(tuningTrace(points, frame, 1000, 110, switched.start).path.match(/[ML]/g).length, 12)
  const transient = feed(50, 3)
  assert.equal(transient.string, 1)
  assert.equal(tuningTrace(points, frame, 1000, 110, transient.start).cents, null)
  assert.equal(detectString(points, frame, 0, open, 440).string, null)
})

test('A chord or uncertain reading cannot select or tune a string', () => {
  for (const flags of [
    { uncertain: true },
    { candidates: [110, 220].map(hz => ({ hz, confidence: 0.95 })) },
  ]) {
    const points = Array.from({ length: 20 }, (_, i) => ({
      frame: 10 * i, hz: 110, confidence: 0.95, ...flags,
    }))
    assert.equal(detectString(points, 200, 1000, tunings[0].open, 440).string, null)
    assert.equal(tuningTrace(points, 200, 1000, 110).measured, null)
  }
})
