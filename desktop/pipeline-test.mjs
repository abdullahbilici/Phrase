import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from './practice-source.ts'
import { analyse, Tracker } from './practice-track.ts'

let dir, binary
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'phrase-pipeline-'))
  binary = join(dir, 'pipeline')
  const source = fileURLToPath(
    new URL('../tests/practice-pipeline.cpp', import.meta.url),
  )
  execFileSync(process.env.CXX || 'c++', [
    '-std=c++20',
    '-O2',
    source,
    '-o',
    binary,
  ])
})
after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

function run(
  skill,
  events,
  segments,
  { rate = 48000, lead = 0, follow = true } = {},
) {
  const piece = build(skill, events)
  const input = segments
    .map(([ms, start = -1, end = start]) => [ms, start, end].join(' '))
    .join('\n')
  function play(batch) {
    const tracker = new Tracker({ piece, skill, bpm: 120 }, 120, follow)
    tracker.start(0, rate, lead)
    const output = execFileSync(binary, {
      input: rate + ' ' + batch + '\n' + input,
      encoding: 'utf8',
    })
    const points = []
    let through = 0
    for (const line of output.trim().split('\n')) {
      const [delivery, frame, hz, level, confidence, onset] = line
        .split(' ')
        .map(Number)
      if (through && delivery !== through) tracker.clock(through)
      through = delivery
      const point = {
        frame,
        hz: hz || null,
        level,
        confidence,
        onset: Boolean(onset),
      }
      points.push(point)
      tracker.feed(point)
    }
    tracker.clock(through)
    assert.equal(
      points.length,
      segments.reduce((n, [ms]) => n + ms / 10, 0) - 1,
    )
    return { tracker, points }
  }
  const direct = play(10)
  const delayed = play(350)
  assert.deepEqual(delayed.points, direct.points)
  for (const key of ['index', 'beat', 'waiting', 'done', 'results'])
    assert.deepEqual(
      delayed.tracker[key],
      direct.tracker[key],
      key + ' changed with batching',
    )
  return direct.tracker
}

const repeated = [
  [69, 0, 1],
  [69, 1, 1],
]
test('silence earns no credit and a sustained tone cannot trigger a repeated note', () => {
  const quiet = run('Solo', repeated, [[1200]])
  assert.equal(quiet.beat, 0)
  assert.equal(quiet.results[0].samples.length, 0)
  const held = run('Solo', repeated, [[100], [1200, 69], [500]])
  assert.equal(held.index, 0)
  assert.equal(held.waiting, true)
  assert.equal(held.results[1].samples.length, 0)
})

test('an off-target attack and a pause freeze follow position', () => {
  const t = run('Solo', repeated, [[100], [300, 69], [100], [100, 64], [700]])
  assert.ok(Math.abs(t.beat - 0.6) < 0.05, String(t.beat))
  assert.equal(t.waiting, true)
  assert.equal(t.index, 0)
  assert.ok(t.results[0].samples.every((s) => s.m === null || s.hit))
})

test('brief accidental contact matching a later target cannot skip a repeat', () => {
  const t = run(
    'Solo',
    [...repeated, [64, 2, 1]],
    [[100], [300, 69], [50], [50, 64], [500]],
  )
  assert.equal(t.index, 0)
  assert.equal(t.results[2].samples.length, 0)
})

for (const offset of [-40, 40]) {
  test('a repeated attack advances once at ' + offset + ' ms', () => {
    const t = run('Solo', repeated, [
      [100],
      [380, 69],
      [120 + offset],
      [600, 69],
      [100],
    ])
    assert.equal(t.index, 1)
    assert.equal(t.done, true)
    assert.ok(
      t.results.every((r) => r.samples.filter((s) => s.hit).length >= 35),
    )
  })
}

for (const rate of [44100, 48000, 96000]) {
  test('bend start, peak, hold and release at ' + rate + ' Hz', () => {
    const t = run(
      'Bend',
      [[69, 0, 4, 2]],
      [
        [100],
        [240, 69],
        [440, 69, 71],
        [920, 71],
        [320, 71, 69],
        [160, 69],
        [100],
      ],
      { rate },
    )
    const result = analyse(t.results[0].samples, 69, 2)
    assert.ok(Math.abs(result.start - 69) < 0.1)
    assert.ok(Math.abs(result.peak - 2) < 0.1)
    assert.ok(Math.abs(result.hold - 0.92) < 0.09)
    assert.equal(result.returned, true)
    assert.equal(t.done, true)
  })
}

test('a short bend below target earns no hold or return', () => {
  const t = run(
    'Bend',
    [[69, 0, 4, 2]],
    [[100], [200, 69], [300, 69, 70], [500, 70], [500]],
  )
  const result = analyse(t.results[0].samples, 69, 2)
  assert.equal(result.hold, 0)
  assert.equal(result.returned, false)
  assert.equal(t.done, false)
})

test('timing preserves relative early and late attacks and a missing beat', () => {
  const expected = [0, -40, null, 40, 0]
  const t = run(
    'Timing',
    expected.map((_, i) => [69, i, 1]),
    [
      [300],
      [200, 69],
      [260],
      [200, 69],
      [880],
      [200, 69],
      [260],
      [200, 69],
      [600],
    ],
    { follow: false, lead: 0.3 },
  )
  assert.equal(t.done, true)
  const offsets = t.offsets(0, expected.length)
  expected.forEach((ms, i) => {
    if (ms === null) assert.equal(offsets[i], null)
    else
      assert.ok(
        offsets[i] !== null && Math.abs(offsets[i] - ms) <= 10,
        String(offsets),
      )
  })
  assert.ok(t.results[2].samples.every((s) => !s.hit))
})

test('an extra attack closer to the previous eighth note cannot fill a silent beat', () => {
  const t = run(
    'Timing',
    [
      [69, 0, 0.5],
      [69, 0.5, 0.5],
      [69, 1, 0.5],
    ],
    [[300], [60, 69], [40], [60, 69], [340], [100, 69], [400]],
    { follow: false, lead: 0.3 },
  )
  assert.notEqual(t.results[0].attack, null)
  assert.notEqual(t.results[2].attack, null)
  assert.equal(t.results[1].attack, null)
})

test('silence separates target holds and cannot count as a bend release', () => {
  const t = run(
    'Bend',
    [[69, 0, 4, 2]],
    [[100], [240, 69], [440, 69, 71], [300, 71], [300], [500, 71], [300]],
  )
  const result = analyse(t.results[0].samples, 69, 2)
  assert.ok(Math.abs(result.hold - 0.5) < 0.05)
  assert.equal(result.returned, false)
})

// Four beats at 120 BPM last 2 s. Keep the same uninterrupted tone past
// that boundary so elapsed time alone cannot satisfy the bend.
const bendPair = [
  [69, 0, 4, 2],
  [71, 4, 4, 2],
]
const extendedBase = [[100], [2600, 69]]

test('Follow stays on the first bend when only the base pitch is held', () => {
  const t = run('Bend', bendPair, extendedBase)
  assert.equal(t.index, 0)
  assert.ok(t.beat < t.notes[1].t)
  assert.equal(t.results[1].samples.length, 0)
  assert.equal(analyse(t.results[0].samples, 69, 2).hold, 0)
})

test('Follow cannot finish the final bend with the base pitch alone', () => {
  const t = run('Bend', bendPair.slice(0, 1), extendedBase)
  assert.equal(t.done, false)
  assert.ok(t.beat < t.lesson.piece.length)
})

test('Follow resumes when the sustained base tone finally bends and returns', () => {
  const t = run('Bend', bendPair, [
    ...extendedBase,
    [440, 69, 71],
    [920, 71],
    [320, 71, 69],
    [400, 69],
    [100],
  ])
  const result = analyse(t.results[0].samples, 69, 2)
  assert.ok(result.hold >= 0.85, String(result.hold))
  assert.equal(result.returned, true)
  assert.equal(t.index, 1)
  assert.equal(t.done, false)
})
