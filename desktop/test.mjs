import { builtHost } from './native.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startEngine } from '../bridge/host.mjs'
import {
  register,
  factoryRig,
  validDraft,
  patch,
  parallel,
  rig,
  connect,
  detach,
  block,
  insert,
  recall,
  capture,
} from './graph.ts'
test('Real engine, routing and scene round trips', async () => {
  const engine = startEngine(
    process.env.PHRASE_ENGINE || builtHost(),
  )
  try {
    register(await engine.catalog())
    const mono = factoryRig('Mono', await engine.preset('mono'))
    assert.ok(validDraft(mono))
    for (const [i, gain] of [-18, -9, 0].entries()) {
      recall(mono, mono.scenes[i].tone)
      const active = await engine.apply(patch(mono))
      assert.equal(active.nodes[0].params.gain, gain)
    }
    for (const r of [
      parallel(),
      parallel(true),
      rig('Empty'),
      ...(await Promise.all(
        ['lead', 'clean', 'rhythm'].map(async (name) =>
          rig(name, await engine.preset(name)),
        ),
      )),
    ]) {
      assert.ok(validDraft(r))
      const doc = patch(r)
      await engine.apply(doc)
      assert.deepEqual(await engine.get(), doc)
    }
    const r = parallel()
    assert.throws(() => connect(r, ['n3', 0, 'n0', 0]), /loop/)
    const n = block('chorus')
    r.nodes.push(n)
    assert.throws(() => patch(r), /Incomplete/)
    insert(r, n.id, r.edges[0])
    await engine.apply(patch(r))
    const tone = capture(r)
    r.nodes.find((n) => n.model === 'mixer').params.balance = 0
    n.mute = true
    recall(r, tone)
    assert.deepEqual(capture(r), tone)
    detach(r, n.id)
    r.nodes.splice(r.nodes.indexOf(n), 1)
    assert.ok(validDraft(r))
    const doc = patch(r)
    await engine.apply(doc)
    await assert.rejects(engine.apply({ ...doc, output: 'missing' }))
    assert.deepEqual(await engine.get(), doc)
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => engine.set('n2', 'mix', i)),
    )
    assert.equal(
      (await engine.get()).nodes.find((n) => n.id === 'n2').params.mix,
      99,
    )
    assert.equal((await engine.request({ op: 'meters' })).live, false)
    assert.ok((await engine.request({ op: 'preview', id: 'n0' })).output.length)
  } finally {
    await engine.close()
  }
})

test('Calibration accounts for trim, rejects clipping and ignores idle noise', async () => {
  const { suggestedTrim } = await import('./calibration.ts')
  assert.equal(suggestedTrim(0.1, 0), 8)
  assert.equal(suggestedTrim(0.1, -6), 2)
  assert.equal(suggestedTrim(0.5, 0), -6)
  assert.equal(suggestedTrim(0.01, 0), 12)
  for (const level of [0, 0.001, NaN, 1])
    assert.equal(suggestedTrim(level, 0), null)
})

import { Session, target, holdRate, passed } from './practice.ts'
import { written } from './practice-source.ts'

const exercise = written('Pitch gates', 'E4:1 D4:1 G4:0.5 D4:1.5 D4+2:4')
const { notes, length } = exercise
test('Practice waits for guitar pitch and never scores silence or Listen', () => {
  const s = new Session(exercise)
  assert.equal(notes.length, 5)
  assert.equal(s.preview(4.5), true)
  assert.equal(s.current.b, 2)
  assert.equal(s.preview(length), false)
  s.start()
  for (let i = 0; i < 100; i++) s.tick(0.02, null)
  assert.equal(s.pos, 0)
  assert.equal(s.waiting, true)
  s.follow = false
  s.start()
  for (let i = 0; i < 1400; i++) s.tick(0.02, null)
  assert.equal(s.scored, 0)
  assert.ok(s.results.every((r) => r.score === null))
  assert.equal(s.running, false)
})
test('Follow Me advances with the correct pitch and scores bends and holds separately', () => {
  const s = new Session(exercise)
  s.start()
  for (let i = 0; i < 10; i++) s.tick(0.02, 440)
  assert.equal(s.pos, 0)
  for (let i = 0; i < 10; i++) s.tick(0.02, 329.63)
  assert.ok(s.pos > 0)
  s.follow = false
  for (const accurate of [true, false]) {
    s.start([4])
    for (let i = 0; i < 400 && s.running; i++) {
      const u = s.pos / s.current.d
      const midi = target(s.current, u) - (accurate || u < 0.4 ? 0 : 1)
      s.tick(0.01, 440 * 2 ** ((midi - 69) / 12))
    }
    assert.equal(s.result.reach, true)
    assert.equal(holdRate(s.result) > 80, accurate)
    assert.equal(passed(s.current, s.result), accurate)
  }
})

test('Tempo counts a skipped slot in the denominator and retries only that note', () => {
  const s = new Session(exercise)
  s.follow = false
  s.bpm = 60
  s.start()
  for (let i = 0; i < 2500 && s.running; i++) {
    const hz = 440 * 2 ** ((target(s.current, s.pos / s.current.d) - 69) / 12)
    s.tick(0.01, s.index === 2 ? null : hz)
  }
  assert.equal(s.scored, notes.length)
  assert.equal(s.scored - s.missed.length, notes.length - 1)
  assert.deepEqual(
    s.missed.map((n) => n.i),
    [2],
  )
  assert.equal(s.results[2].score, null)
  s.start([2])
  for (let i = 0; i < 60 && s.running; i++) s.tick(0.01, 392)
  assert.equal(s.scored, notes.length)
  assert.equal(s.missed.length, 0)
})

// Independent test gestures. Curve knots use beat offsets and semitones.
const gestures = written(
  'Motion gates',
  'A3+2:2 A3+2:1.5 E4:0.25 D4+2:1.25 B3:0.25 B3:0.5 C4:1 D4+1:5',
)
const [rise, rebound, , release, , , slide, tied] = gestures.notes
rise.curve = [
  [0, 0],
  [0.8, 0],
  [1.4, 2],
]
rebound.curve = [
  [0, 2],
  [0.2, 2],
  [0.55, 0],
  [0.9, 0],
  [1.3, 2],
]
release.curve = [
  [0, 2],
  [0.55, 2],
  [0.95, 0],
]
slide.art = 'Slide'
slide.curve = [
  [0, 2],
  [0.6, 0],
]
Object.assign(tied, {
  string: 'B',
  f: 3,
  curve: [
    [0, 0],
    [2, 0],
    [3, 1],
  ],
})
gestures.firstBar = 6

test('Seeking preserves a slide and one sustained bend across bar lines', () => {
  const s = new Session(gestures)
  assert.equal(s.notes.length, 8)
  assert.equal(gestures.length, 11.75)
  for (const [i, n] of s.notes.entries()) {
    if (i) assert.equal(n.t, s.notes[i - 1].t + s.notes[i - 1].d)
  }
  assert.equal(target(slide, 0), 62)
  assert.equal(target(slide, 1), 60)
  for (const beat of [7, 10]) {
    assert.ok(s.preview(beat))
    assert.equal(s.bar, beat < 8 ? 7 : 8)
    assert.equal(s.current.f, 3)
    assert.equal(s.current.string, 'B')
    assert.equal(s.current.t, 6.75)
    assert.equal(s.current.d, 5)
  }
  assert.equal(target(s.current, 0.7), 63)
  assert.equal(s.preview(gestures.length), false)
})
test('Triplet boundaries stay contiguous across full bars and a partial bar', () => {
  const piece = written('Triplets', Array(51).fill('A3').join(' '))
  piece.notes.forEach((n, i) => {
    n.t = i / 6
    n.d = 1 / 6
  })
  piece.length = 51 / 6
  const s = new Session(piece)
  for (let i = 0; i < 51; i++) {
    assert.ok(s.preview((i + 0.5) / 6))
    assert.equal(s.index, i)
    assert.equal(s.bar, 1 + Math.floor(i / 24))
  }
  assert.equal(s.preview(8.5), false)
})
test('Follow Me freezes on lost pitch, waits for the next pitch or attack, and seeks inside notes', () => {
  const s = new Session(gestures)
  s.start()
  for (let i = 0; i < 18; i++) s.tick(0.01, 220, 0.05)
  const t = s.time,
    earned = s.result.earned
  assert.ok(t > 0)
  for (let i = 0; i < 60; i++) s.tick(0.01, null)
  assert.equal(s.time, t)
  assert.equal(s.result.earned, earned)
  for (let i = 0; i < 20; i++) s.tick(0.01, 220, 0.05)
  assert.ok(s.time > t)
  s.scrub(5, true)
  for (let i = 0; i < 35; i++) s.tick(0.01, hzFor(59), 0.05)
  assert.equal(s.time, 5.25)
  for (let i = 0; i < 35; i++) s.tick(0.01, hzFor(59), 0.11)
  assert.ok(s.time > 5.25)
  s.scrub(3.15, true)
  assert.ok(Math.abs(s.time - 3.15) < 1e-8)
  assert.ok(s.waiting)
  assert.equal(s.results.at(-1).score, null)
  for (let i = 0; i < 12; i++) s.tick(0.01, 330, 0.1)
  assert.ok(Math.abs(s.time - 3.15) < 1e-8)
  const hz = 440 * 2 ** ((target(s.current, s.pos / s.current.d) - 69) / 12)
  for (let i = 0; i < 8; i++) s.tick(0.01, hz, 0.1)
  // Scrubbing onto a rising bend waits at that pitch until the player moves.
  assert.ok(Math.abs(s.time - 3.15) < 1e-8)
  for (let i = 0; i < 12; i++) s.tick(0.01, hz * 2 ** (0.2 / 12), 0.1)
  assert.ok(s.time > 3.15)
  s.scrub(0.1)
  assert.equal(s.running, false)
  assert.equal(s.results.filter((r) => r.score !== null).length, 0)
})

const hzFor = (pitch) => 440 * 2 ** ((pitch - 69) / 12)
test('20 Hz bends, rebends, releases and slides follow correct playing at three speeds', () => {
  for (const piece of [gestures, exercise]) {
    for (const n of piece.notes.filter((n) => n.b || n.art === 'Slide')) {
      for (const slow of [1, 1.5, 2]) {
        const s = new Session(piece)
        s.start([n.i])
        for (let i = 0; i < 500 && s.running; i++) {
          const u = Math.min(
            1,
            Math.max(0, ((i - 1) * 0.05 * 1.25) / n.d / slow),
          )
          const hz = hzFor(target(n, u))
          s.tick(0.05, hz, 0.1, i)
        }
        assert.ok(
          !s.running && passed(n, s.result),
          piece.title + ' note ' + n.i + ' at ' + slow,
        )
      }
    }
  }
})
test('Follow Me cannot spend time or a single pitch spike to skip a bend', () => {
  const s = new Session(gestures)
  s.start([0])
  const pitch = (m, frames) => {
    for (let i = 0; i < frames; i++) s.tick(0.05, hzFor(m), 0.1)
  }
  pitch(57, 45)
  assert.equal(s.pos, 0.8)
  pitch(59, 1)
  pitch(57, 3)
  assert.equal(s.pos, 0.8)
  assert.equal(s.result.reach, false)
  pitch(57.3, 3)
  const progress = s.pos
  pitch(57.3, 6)
  assert.equal(s.pos, progress)
  pitch(60, 3)
  assert.equal(s.retry, false)
  pitch(60, 5)
  assert.equal(s.pos, 0)
  assert.equal(s.result.score, null)
  assert.equal(s.retry, true)
  assert.match(s.instruction, /Retry/)
  pitch(57, 4)
  assert.equal(s.pos, 0)
  s.tick(0.05, null)
  pitch(57, 3)
  assert.ok(s.pos > 0)
  assert.equal(s.retry, false)
})
test('A failed hold or wrong pitch resets only the current note. Silence stays paused', () => {
  const s = new Session(gestures)
  s.start([2, 3])
  for (let i = 0; i < 6 && s.index === 2; i++) s.tick(0.05, hzFor(64), 0.1)
  assert.equal(s.index, 3)
  const first = s.results[2].score
  for (let i = 0; i < 4; i++) s.tick(0.05, hzFor(64), 0.1)
  const pos = s.pos
  for (let i = 0; i < 5; i++) s.tick(0.05, null)
  assert.equal(s.pos, pos)
  assert.equal(s.retry, false)
  for (let i = 0; i < 3; i++) s.tick(0.05, hzFor(64), 0.1)
  s.tick(0.05, hzFor(62), 0.1)
  assert.equal(s.retry, false)
  s.tick(0.05, hzFor(64), 0.1)
  assert.equal(s.retry, false)
  for (let i = 0; i < 8; i++) s.tick(0.05, hzFor(60), 0.1)
  assert.equal(s.index, 3)
  assert.equal(s.pos, 0)
  assert.equal(s.retry, true)
  assert.equal(s.result.score, null)
  assert.equal(s.results[2].score, first)
  assert.equal(s.results[2].complete, true)
  s.start([2])
  for (let i = 0; i < 2; i++) s.tick(0.05, hzFor(64), 0.1)
  for (let i = 0; i < 8; i++) s.tick(0.05, hzFor(63), 0.1)
  assert.equal(s.retry, true)
  assert.equal(s.pos, 0)
})
test('Repeated render frames cannot confirm the 20 Hz tuner or skip a release', () => {
  const s = new Session(gestures)
  s.start([1])
  for (let i = 0; i < 90; i++) s.tick(1 / 60, hzFor(59), 0.1, 1)
  assert.ok(s.pos < 0.05)
  for (let i = 0; i < 90; i++)
    s.tick(1 / 60, hzFor(59), 0.1, 2 + Math.floor(i / 3))
  assert.equal(s.pos, 0.2)
  for (let i = 0; i < 6; i++) s.tick(1 / 60, hzFor(57), 0.1, 33)
  assert.equal(s.pos, 0.2)
  for (let i = 0; i < 12; i++) s.tick(0.05, hzFor(57), 0.1, i + 34)
  assert.equal(s.pos, 0.9)
  assert.ok(s.running)
  for (let i = 0; i < 16 && s.running; i++)
    s.tick(0.05, hzFor(57 + Math.min(i * 0.2, 2)), 0.1, i + 50)
  assert.equal(s.running, false)
})

import { goal, listenGain, listenCeiling } from './practice.ts'
test('Listen attenuation, silence and Rig ceiling', () => {
  assert.equal(listenGain(-60), 0)
  assert.equal(listenGain(NaN), 0)
  assert.ok(listenGain(-24) < 0.011)
  assert.equal(listenGain(5), listenGain(-12))
  assert.equal(listenCeiling(-40), -40)
  assert.equal(listenCeiling(6), -12)
})
test('Goal labels preserve release, rebend and half-step direction', () => {
  assert.equal(goal(rebound), 'B3 ↘ A3 ↗ B3')
  assert.equal(goal(release), 'E4 ↘ D4')
  assert.equal(goal(tied), 'D4 ↗ D♯4')
  assert.equal(goal(gestures.notes[2]), 'E4')
})
test('Follow Me handles adjacent bends with early and late starts, drift and no second attack', () => {
  for (const drift of [0, 0.25, 0.28, -0.3, 0.35, -0.35])
    for (const stretch of [0.85, 1, 1.25]) {
      const s = new Session(gestures)
      s.start()
      for (let frame = 0; frame < 160; frame++) {
        const t = (frame * 0.05 * 1.25) / stretch
        if (t >= 3.65) break
        const n = gestures.notes.find((n) => t < n.t + n.d)
        s.tick(0.05, hzFor(target(n, (t - n.t) / n.d) + drift), 0.06, frame)
        assert.ok(!s.retry)
      }
      assert.ok(s.time >= 3.5, [drift, stretch, s.time].join(' '))
      if (Math.abs(drift) >= 0.3)
        assert.ok(s.results.slice(0, 2).some((r) => r.score < 80))
    }
})
test('Tempo counts three beats then approaches the selected point without scoring', () => {
  for (const bpm of [35, 75, 150])
    for (const at of [0, 2.25]) {
      const s = new Session(gestures)
      s.bpm = bpm
      s.follow = false
      s.scrub(at, true)
      s.countIn()
      const beat = 60 / bpm
      for (const count of [3, 2, 1]) {
        assert.equal(s.count, count)
        assert.equal(s.displayTime, at - 1)
        s.tick(beat, 440)
      }
      assert.equal(s.count, 0)
      s.tick(beat / 2, 440)
      assert.ok(Math.abs(s.displayTime - at + 0.5) < 1e-8)
      s.tick(beat / 2, 440)
      assert.equal(s.result.total, 0)
      assert.equal(s.result.score, null)
      assert.equal(s.time, at)
      s.tick(0.02, 440)
      assert.ok(s.time > at)
      s.start([2])
      s.countIn()
      assert.equal(s.count, 3)
      s.scrub(at)
      assert.equal(s.lead, 0)
      s.follow = true
      s.start()
      s.countIn()
      assert.equal(s.lead, 0)
    }
})
