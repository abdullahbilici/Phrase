import { midiPitch, singleHz } from './pitch-reading.ts'
import { transportSpace } from './timeline.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  archived,
  PitchView,
  pitchRows,
  semitoneHeight,
  history,
  noteName,
  draftTimeline,
  draftPass,
  draftOffset,
  punchEnvelope,
  jamAction,
  envelope,
  clock,
} from './jam-model.ts'

test('Header tuner accepts confident single notes and rejects ambiguous voices', () => {
  const frame = { hz: 440, confidence: 0.7 }
  assert.equal(midiPitch(singleHz(frame)), 69)
  assert.equal(singleHz({ ...frame, confidence: 0.69 }), null)
  assert.equal(singleHz({ ...frame, uncertain: true }), null)
  assert.equal(singleHz({ ...frame, candidates: [frame, { hz: 330 }] }), null)
})

test('Dry history uses audio frames, rejects uncertainty and breaks across attacks and silence', () => {
  const sample = (frame, hz = 440, confidence = 1, onset = false) => ({
    frame,
    hz,
    confidence,
    onset,
    level: 0.2,
  })
  const points = [
    sample(1),
    sample(8980),
    sample(8990, 446),
    sample(9000, null),
    sample(9010),
    sample(9020, 440, 0.1),
    sample(9030),
    sample(9040, 440, 1, true),
    sample(9980),
  ]
  const chart = history(points, 10000, 1000)
  assert.deepEqual(
    chart.trace.map((p) => p.join),
    [false, true, false, false, false, false],
  )
  assert.ok(chart.trace[1].midi > 69 && chart.trace[1].midi < 70)
  assert.equal(chart.current, 69)
  assert.equal(noteName(chart.current), 'A4')
  assert.equal(history(points, 11000, 1000).current, null)
  assert.equal(
    history([...points, sample(9990, null)], 10000, 1000).current,
    null,
  )
  assert.equal(history([], 0, 48000).trace.length, 0)
})

test('Recording follows a stopped backing from the selected position using all peak bins', () => {
  const transport = {
    recording: true,
    playing: false,
    position: 7,
    recordStart: 4,
    recordSeconds: 3,
    duration: 10,
    peaks: [1, 0.5, 0.25],
  }
  const { peaks } = transport
  const { start, length, span, wrap } = draftTimeline(
    {
      transport,
      backing: { id: 'a' },
    },
    null,
    0,
  )
  assert.equal(span, 10)
  assert.deepEqual(
    [...envelope(peaks, 10, span, start, length, wrap)],
    [0, 0, 0, 0, 1, 0.5, 0.25, 0, 0, 0],
  )
  assert.equal(clock(67.9), '01:07')
})

test('Repeated takes fold over the backing. Unrepeated takes extend the axis', () => {
  const transport = {
    recording: true,
    position: 2,
    repeat: true,
    recordStart: 8,
    recordSeconds: 4,
    duration: 10,
    peaks: [1, 0.5, 0.25, 1],
  }
  const audio = { transport, backing: { id: 'a' } }
  const { peaks } = transport
  const { start, length, span, wrap } = draftTimeline(audio, null, 0)
  assert.equal(wrap, true)
  assert.deepEqual(
    [...envelope(peaks, 10, span, start, length, wrap)],
    [0.25, 1, 0, 0, 0, 0, 0, 0, 1, 0.5],
  )
  transport.repeat = false
  transport.position = 12
  assert.equal(draftTimeline(audio, null, 0).span, 12)
  transport.recording = false
  const saved = draftTimeline(
    audio,
    { data: { start: 8, backingId: 'a' }, duration: 4, peaks: [1] },
    4,
  )
  assert.equal(saved.end, 12)
  assert.equal(saved.position, 12)
})

test('Without backing the take starts at zero and the axis expands as needed', () => {
  const transport = {
    recording: true,
    position: 32,
    recordStart: 0,
    recordSeconds: 32,
  }
  assert.equal(draftTimeline({ transport }, null, 0).span, 32)
  assert.equal(
    draftTimeline({ transport: { recording: false, position: 0 } }, null, 0)
      .span,
    24,
  )
})

test('Only complete dual-track recordings count as captured', () => {
  const take = { kind: 'recording', duration: 5, tracks: ['dry', 'wet'] }
  assert.equal(archived(take), true)
  assert.equal(archived({ ...take, tracks: ['wet'] }), false)
  assert.equal(archived({ ...take, duration: 0 }), false)
  assert.equal(archived(null), false)
})

test('Pitch grid keeps 12 consecutive semitones per octave at any height', () => {
  const compact = pitchRows(45.25, 110)
  const wide = pitchRows(45.25, 500)
  assert.ok(compact.length < wide.length)
  for (const rows of [compact, wide]) {
    for (let i = 1; i < rows.length; i++) assert.equal(rows[i] - rows[i - 1], 1)
  }
  assert.equal(wide[12] - wide[0], 12)
  assert.equal(noteName(45), 'A2')
  assert.equal(noteName(71), 'B4')
  assert.equal(semitoneHeight, 19)
})

function pitchCamera(height, wide, fps = 60) {
  const view = new PitchView()
  let count = 0
  return (voices = [], frames = 1, h = height, full = wide) => {
    let layout
    for (let i = 0; i < frames; i++) {
      view.advance((1000 * count) / fps, (48000 * count) / fps, 48000)
      layout = view.layout(voices, h, full)
      count++
    }
    return layout
  }
}

for (const [height, wide] of [
  [175, false],
  [384, true],
  [680, true],
  [1350, true],
]) {
  test(
    'Pitch holds a visible phrase and its register through silence at height ' +
      height,
    () => {
      const render = pitchCamera(height, wide)
      const initial = render()
      const { center, spacing } = initial
      const half = (height - 18) / (2 * spacing)
      assert.ok(half >= (wide ? 12 : 6))
      assert.ok(center - half >= 36 - 1e-8)
      for (const midi of [41, 45, 47, 48, 49, 48.6, 48, 45]) {
        assert.deepEqual(render([midi], 15), initial)
      }
      const moved = render([75], 180)
      assert.ok(Math.abs(moved.center - 75) <= half)
      assert.ok(Math.abs(render([], 540).center - moved.center) < 1e-6)
      assert.equal(moved.spacing, spacing)
    },
  )
  test(
    'Pitch fits low strings, alternate tuning, high bends and simultaneous notes at height ' +
      height,
    () => {
      const render = pitchCamera(height, wide)
      for (const voices of [
        [40],
        [36],
        [33.8],
        [89],
        [94.5],
        [40, 52, 67],
        [40, 71, 85],
      ]) {
        const { center, spacing, columns } = render(voices, 180)
        const half = (height - 18) / (2 * spacing)
        for (const midi of voices)
          assert.ok(Math.abs(center - midi) <= half + 0.001)
        if (voices[0] >= 36) assert.ok(center - half >= 36 - 0.001)
        assert.ok(spacing * columns >= (wide ? 15 : 12) - 1e-6)
        const rows = pitchRows(center, height, spacing)
        assert.ok(rows.every((m, i) => !i || m - rows[i - 1] === 1))
      }
    },
  )
}

test('Vibrato at the soft range limits does not bounce the camera', () => {
  for (const midi of [36, 91]) {
    const render = pitchCamera(175, false)
    const outward = midi === 36 ? -0.25 : 0.25
    const edge = render([midi + outward], 160)
    for (let i = 0; i < 140; i++) {
      const frame = render([midi + outward * Math.sin(i)])
      assert.ok(Math.abs(frame.center - edge.center) < 1e-6)
    }
  }
})

test('Pitch pans only to the edge, without jumping at different refresh rates', () => {
  for (const [start, end] of [
    [45, 71],
    [71, 45],
  ]) {
    const positions = [30, 60, 120].map((fps) => {
      const render = pitchCamera(175, false, fps)
      let previous = render([start]).center
      for (let i = 1; i <= fps / 2; i++) {
        const { center } = render([end])
        assert.ok(Math.abs(center - end) < Math.abs(previous - end))
        assert.ok(Math.abs(center - previous) < 4)
        previous = center
      }
      assert.ok(Math.abs(previous - end) < 6 && Math.abs(previous - end) > 3)
      return previous
    })
    assert.ok(Math.max(...positions) - Math.min(...positions) < 1e-8)
  }
})

test('Switching views keeps the last played register in frame, even in silence', () => {
  const render = pitchCamera(175, false)
  render([76])
  for (const [height, wide] of [
    [620, true],
    [175, false],
    [380, true],
    [180, false],
  ]) {
    const { center, spacing } = render([], 1, height, wide)
    assert.ok(Math.abs(center - 76) * spacing <= height / 2 - 9)
  }
})

test('Presentation clock advances between polls and never rewinds on late data', () => {
  const view = new PitchView()
  assert.equal(view.advance(0, 1000, 1000), 1000)
  assert.equal(view.advance(16, 1000, 1000), 1016)
  assert.ok(view.advance(32, 1020, 1000) > 1016)
  assert.equal(view.advance(48, 0, 48000), 0)
})

for (const mode of ['offline', 'silent']) {
  test(`First B4 glides from the visible A2 after starting ${mode}`, () => {
    const view = new PitchView()
    view.advance(0, 0, mode === 'offline' ? 0 : 1000)
    assert.equal(view.layout([], 175, false).center, 45)
    if (mode === 'silent') {
      view.advance(4984, 4984, 1000)
      assert.equal(view.layout([], 175, false).center, 45)
    }
    view.advance(5000, 5000, 1000)
    const first = view.layout([71], 175, false).center
    assert.ok(first > 45 && first < 46)
    for (let i = 1; i <= 40; i++) {
      view.advance(5000 + i * 16, 5000 + i * 16, 1000)
      view.layout([71], 175, false)
    }
    assert.ok(Math.abs(view.center - 71) < 6)
  })
}

test('A note available before the first paint can set the initial centre', () => {
  const view = new PitchView()
  view.advance(0, 5000, 1000)
  assert.ok(Math.abs(view.layout([71], 175, false).center - 71) < 6)
})

test('Jam cursor stays local without backing and shifts by draft start with backing', () => {
  const draft = { duration: 8, data: { start: 12, backingLoop: false } }
  const transport = { position: 37, duration: 40, recording: false }
  const audio = { transport, backing: { id: 'song' } }
  assert.equal(draftTimeline({ transport }, draft, 3).position, 3)
  assert.equal(draftTimeline(audio, draft, 3).position, 15)
  assert.equal(draftOffset(15, 12, 8, 40, false, 8), 3)
  assert.equal(draftOffset(3, 12, 8, 40, false, 8), 0)
  assert.equal(draftOffset(30, 12, 8, 40, false, 8), 8)
  transport.recording = true
  transport.recordSeconds = 2
  const punch = draftTimeline(audio, draft, 3)
  assert.equal(punch.position, 17)
  assert.equal(punch.length, 8)
  assert.equal(punch.end, 20)
  transport.recordSeconds = 7
  assert.equal(draftTimeline(audio, draft, 3).end, 22)
})

test('Punch replaces just the written interval, including silent samples', () => {
  const previous = new Float32Array([0, 1, 1, 1, 1, 1, 1, 0])
  const bins = punchEnvelope(previous, [0.5, 0, 0.25], 8, 3, 3, false)
  assert.deepEqual([...bins], [0, 1, 1, 0.5, 0, 0.25, 1, 0])
  assert.deepEqual(
    [...punchEnvelope(bins, [0.5, 1], 8, 7, 2, true)],
    [1, 1, 1, 0.5, 0, 0.25, 1, 0.5],
  )
  assert.equal(draftOffset(1, 7, 12, 8, true, 11), 10)
})

test('Space toggles once and leaves typing, menus, dialogs and shortcuts alone', () => {
  const space = { code: 'Space', key: ' ' }
  assert.equal(transportSpace(space, false), 'toggle')
  assert.equal(transportSpace({ ...space, repeat: true }, false), 'consume')
  assert.equal(transportSpace(space, true), 'ignore')
  for (const flag of [
    'altKey',
    'ctrlKey',
    'metaKey',
    'shiftKey',
    'isComposing',
    'defaultPrevented',
  ])
    assert.equal(transportSpace({ ...space, [flag]: true }, false), 'ignore')
  assert.equal(transportSpace({ code: 'Enter', key: 'Enter' }, false), 'ignore')
})

test('Finish keeps the edited name and stops at the punch end, not the end of the original tail', () => {
  const take = { duration: 12, name: 'Untitled take' }
  const draft = draftPass(take, 'Verse', 3, 2.5)
  assert.equal(draft.name, 'Verse')
  assert.equal(draft.offset, 5.5)
  assert.equal(draftPass(take, 'Verse', 5.5, 0).offset, 5.5)
  assert.equal(draftPass(take, '', 0, 12).name, take.name)
  assert.equal(draftPass(take, 'Verse', 11, 1.00001).offset, 12)
})

test('Jam Space never arms an empty Looper and always prioritizes an active take', () => {
  for (const [loopState, expected] of Object.entries({
    empty: null,
    counting: 'stop',
    recording: 'play',
    playing: 'stop',
    stopped: 'play',
    overdub: 'stop',
  })) {
    const t = { loopState, recording: false }
    assert.equal(jamAction('looper', t), expected)
    for (const target of ['record', 'metronome', 'looper']) {
      assert.equal(jamAction(target, { ...t, recording: true }), 'record')
      assert.equal(
        jamAction(target, { ...t, recordError: 'failure' }),
        'record',
      )
    }
  }
})

test('Live pitch keeps separate voices through reordered chords and drops uncertain or transient estimates', () => {
  const points = []
  function add(hz, values, uncertain = false) {
    points.push({
      frame: points.length * 10,
      hz,
      confidence: 1,
      uncertain,
      onset: false,
      level: 0.2,
      candidates: values.map((hz) => ({ hz, confidence: 0.9 })),
    })
  }
  const chart = () => history(points, points.length * 10, 1000)
  add(440, [440])
  add(440, [440])
  assert.equal(chart().current, 69)
  add(110, [110])
  assert.equal(chart().current, null)
  for (const voices of [
    [440, 330],
    [330, 440],
    [440, 330],
    [330, 440],
  ])
    add(110, voices)
  assert.equal(chart().tips.length, 2)
  assert.equal(chart().current, null)
  assert.equal(
    chart().trace.some((p) => p.midi < 63),
    false,
  )
  for (const p of chart().tips) {
    assert.equal(p.voice, p.from.voice)
    assert.equal(p.midi, p.from.midi)
  }
  add(440, [440], true)
  assert.equal(chart().tips.length, 0)
  for (let i = 0; i < 16; i++) add(440, [440])
  assert.equal(chart().current, 69)
  assert.ok(!chart().trace.find((p) => p.age < 0.16).join)
})
