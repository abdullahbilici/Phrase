import { midiPitch, singleHz } from './pitch-reading.ts'
import type { PitchPoint } from './v2.ts'
import type { Lesson } from './practice-source.ts'
import type { ExerciseNote } from './tablature.ts'
import { target, limit, pathFor } from './practice.ts'

type Mark = { beat: number; m: number | null; at: number; hit: boolean }
function blank() {
  return { samples: [] as Mark[], attack: null as number | null }
}
export function median(values: number[]) {
  if (!values.length) return null
  const sorted = values.slice().sort((a, b) => a - b)
  return (
    (sorted[Math.floor((sorted.length - 1) / 2)] +
      sorted[Math.floor(sorted.length / 2)]) /
    2
  )
}
export function analyse(samples: Mark[], base: number, bend: number) {
  const voiced = samples.filter((s): s is Mark & { m: number } => s.m !== null)
  const beginning = voiced.filter((s) => s.at - voiced[0].at < 0.035)
  const start = beginning.length >= 3 ? median(beginning.map((s) => s.m)) : null
  const centre = voiced.length >= 3 ? median(voiced.map((s) => s.m)) : null
  let last = -Infinity,
    run = 0,
    hold = 0,
    peak: number | null = null,
    returned = false
  for (const s of voiced) {
    const diff = s.m - base
    peak = Math.max(peak ?? -Infinity, diff)
    if (Math.abs(diff - bend) <= 0.15) {
      run = s.at - last < 0.016 ? run + s.at - last : 0
      last = s.at
      hold = Math.max(hold, run)
    } else last = -Infinity
    if (hold >= 0.0299 && Math.abs(diff) <= 0.15) returned = true
  }
  return { start, centre, peak, hold, returned }
}

// Each change of direction must actually be heard. Group horizontal parts
// of the written contour so a pre-bend starts at its sounding pitch and
// a bend ending at the top never needs a release.
class BendProgress {
  readonly note: ExerciseNote
  private stages: { start: number; end: number; offset: number }[] = []
  private index = 0
  private since = NaN
  private last = -Infinity
  constructor(note: ExerciseNote, pos: number) {
    this.note = note
    for (const [beat, offset] of pathFor(note)) {
      const previous = this.stages.at(-1)
      if (previous?.offset === offset) previous.end = beat
      else this.stages.push({ start: beat, end: beat, offset })
    }
    // A manual seek can start in the middle of a gesture.
    while (
      this.index < this.stages.length - 1 &&
      pos > this.stages[this.index].end + 1e-6
    )
      this.index++
  }
  get complete() {
    return this.index === this.stages.length
  }
  get destination() {
    return this.stages[this.index]?.offset
  }
  observe(pitch: number, at: number, bpm: number) {
    const stage = this.stages[this.index]
    if (!stage) return
    // Use a wider band for navigation than for the measured ±15 cent hold.
    const near = Math.abs(pitch - this.note.m - stage.offset) <= 0.34
    if (!near || at - this.last > 0.016) this.since = NaN
    this.last = at
    if (!near) return
    if (!Number.isFinite(this.since)) this.since = at
    // A turn without a plateau may have only one observed peak. A sustained
    // upper target needs continuous evidence, including for a pre-bend.
    const seconds = ((stage.end - stage.start) * 60) / bpm
    const turning =
      this.index > 0 && this.index < this.stages.length - 1 && seconds === 0
    const required = turning
      ? 0
      : stage.offset > 0
        ? Math.min(0.12, seconds * 0.3)
        : 0.01
    if (at - this.since + 1e-6 >= required) {
      this.index++
      this.since = NaN
    }
  }
  ceiling(pitch: number, bpm: number) {
    const stage = this.stages[this.index]
    if (!stage) return this.note.d
    // The hold confirmation window belongs to the note. Let the cursor
    // cover that time without granting completion before confirmation.
    if (Number.isFinite(this.since) && stage.end > stage.start)
      return Math.min(
        stage.start + ((this.last - this.since) * bpm) / 60,
        stage.end,
        this.note.d * 0.999,
      )
    const prev = this.stages[this.index - 1]
    if (!prev) return 0
    const fraction = limit(
      (pitch - this.note.m - prev.offset) / (stage.offset - prev.offset),
      0,
      0.98,
    )
    return prev.end + fraction * (stage.start - prev.end)
  }
}

export class Tracker {
  lesson: Lesson
  bpm: number
  follow: boolean
  index = 0
  beat = 0
  from = 0
  epoch = 0
  rate = 0
  frame = 0
  waiting = true
  done = false
  shift = 0
  heard: number | null = null
  private gesture?: BendProgress
  get bendDestination() {
    if (
      this.gesture?.note !== this.current ||
      this.gesture.destination === undefined
    )
      return null
    return this.current.m + this.gesture.destination + this.shift
  }
  private pending: { pitch: number; at: number; gap: number }[] = []
  private onset = -Infinity
  private timingIndex = 0
  // A bounded online filter over previous score positions. Only unexpected
  // observations seed a return. A held tone is one event, not 100 votes/s.
  private runUp?: {
    pitch: number
    since: number
    last: number
    paths: Map<number, number>
    blocked: boolean
  }
  private replaying(
    pitch: number,
    at: number,
    unexpected: boolean,
    onset: boolean,
  ) {
    const run = this.runUp
    const recent = run && at - run.last < 0.45
    if (
      recent &&
      Math.abs(run.pitch - pitch) < 0.55 &&
      !(onset && at - run.since > 0.09)
    ) {
      run.last = at
      return run.blocked
    }
    if (!unexpected && !recent) return false
    const paths = new Map<number, number>()
    let mass = 0
    const confirmed = recent && run.last - run.since >= 0.019
    // Compare adjacent return transitions against a single stray attack
    // followed by normal continuation. A match never moves the public cursor.
    const forward = unexpected ? 0.035 : 0.16
    for (let i = Math.max(0, this.index - 32); i < this.index; i++) {
      const distance = Math.abs(this.notes[i].m - pitch)
      if (distance > 0.55) continue
      const likelihood = Math.exp(-0.5 * (distance / 0.32) ** 2)
      const step = confirmed ? (run.paths.get(i - 1) ?? 0) * 0.94 : 0
      const weight = likelihood * (step + (unexpected ? 0.06 : 0))
      if (weight > 0) {
        paths.set(i, weight)
        mass += weight
      }
    }
    if (!mass) {
      if (confirmed && at - run.last < 0.04 && unexpected) return false
      this.runUp = undefined
      return false
    }
    const total = mass + forward
    for (const [i, weight] of paths) paths.set(i, weight / total)
    const blocked = !!confirmed && mass / total >= 0.56
    this.runUp = { pitch, since: at, last: at, paths, blocked }
    return blocked
  }
  results: ReturnType<typeof blank>[]
  constructor(lesson: Lesson, bpm: number, follow: boolean) {
    this.lesson = lesson
    this.bpm = bpm
    this.follow = follow
    this.results = lesson.piece.notes.map(blank)
  }
  get notes() {
    return this.lesson.piece.notes
  }
  get current() {
    return this.notes[this.index]
  }
  seek(beat: number) {
    this.beat = this.from = limit(beat, 0, this.lesson.piece.length)
    this.index = this.timingIndex = Math.max(
      0,
      this.notes.findLastIndex((n) => n.t <= this.beat),
    )
    this.done = this.beat >= this.lesson.piece.length
    this.runUp = undefined
    this.gesture = undefined
    this.heard = null
    this.waiting = true
    this.pending.length = 0
    this.onset = -Infinity
    for (let i = this.index; i < this.results.length; i++)
      this.results[i] = blank()
  }
  start(frame: number, rate: number, lead = 0) {
    this.runUp = undefined
    if (this.done) this.seek(0)
    else {
      this.from = this.beat
      this.pending.length = 0
      this.onset = -Infinity
      this.timingIndex = this.index
      if (this.results[this.index].attack !== null) this.timingIndex++
    }
    if (this.follow && this.beat < this.current.t) this.beat = this.current.t
    this.frame = frame
    this.rate = rate
    this.epoch = frame + lead * rate
    this.clock(frame)
  }
  position(frame: number) {
    return this.from + (((frame - this.epoch) / this.rate) * this.bpm) / 60
  }
  clock(frame: number) {
    if (this.follow) return
    this.beat = Math.min(this.lesson.piece.length, this.position(frame))
    while (this.notes[this.index + 1]?.t <= this.beat) this.index++
    this.done =
      this.position(frame) >= this.lesson.piece.length + (0.15 * this.bpm) / 60
  }
  feed(p: PitchPoint) {
    if (p.frame <= this.frame || this.done) return
    const gap = (p.frame - this.frame) / this.rate
    this.frame = p.frame
    const at = p.frame / this.rate
    const hz = singleHz(p)
    const m = hz ? midiPitch(hz) : null
    this.heard = m
    if (p.onset) this.onset = at
    if (!this.follow) {
      const beat = this.position(p.frame)
      if (beat < this.from - 0.22) return
      if (p.onset) {
        // Assign each attack once, using the nearest available written onset.
        while (
          this.notes[this.timingIndex + 1] &&
          beat >
            (this.notes[this.timingIndex].t +
              this.notes[this.timingIndex + 1].t) /
              2
        )
          this.timingIndex++
        const n = this.notes[this.timingIndex]
        if (n && Math.abs(beat - n.t) <= Math.min(0.45, n.d * 0.5)) {
          this.results[n.i].attack = ((beat - n.t) * 60000) / this.bpm
          this.timingIndex++
        }
      }
      if (beat < this.from) return
      let i = this.index
      while (i > 0 && this.notes[i].t > beat) i--
      while (this.notes[i + 1]?.t <= beat) i++
      const n = this.notes[i]
      if (beat >= n.t && beat < n.t + n.d && this.lesson.skill !== 'Timing') {
        const r = this.results[i]
        if (
          this.lesson.skill === 'Bend' &&
          m !== null &&
          !r.samples.some((s) => s.m !== null)
        )
          this.shift = 12 * Math.round((m - n.m) / 12)
        const pitch = m === null ? null : m - this.shift
        r.samples.push({
          beat,
          m: pitch,
          at,
          hit:
            pitch !== null &&
            Math.abs(pitch - target(n, (beat - n.t) / n.d)) < 0.35,
        })
      }
      return
    }
    const n = this.current,
      next = this.notes[this.index + 1],
      result = this.results[this.index]
    const pos = this.beat - n.t
    const bend = this.lesson.skill === 'Bend'
    if (m === null || gap > 0.04) {
      this.waiting = true
      this.pending.length = 0
      if (result.samples.at(-1)?.m != null)
        result.samples.push({ beat: this.beat, m: null, at, hit: false })
      return
    }
    if (bend && !result.samples.length)
      this.shift = 12 * Math.round((m - n.m) / 12)
    const pitch = m - this.shift
    if (n.b > 0 && this.gesture?.note !== n)
      this.gesture = new BendProgress(n, pos)
    const gesture = n.b > 0 ? this.gesture : undefined
    const expected = target(n, pos / n.d)
    const matches = Math.abs(pitch - expected) < 0.55
    const inBend =
      (n.b || n.curve) && pitch >= n.m - 0.55 && pitch <= n.m + n.b + 1.25
    const attacked =
      at - this.onset < 0.1 &&
      this.onset > (result.samples[0]?.at ?? -Infinity) + 0.04
    // A later pitch can be a wrong string or part of a run-up. Only the
    // immediate neighbour can follow a note we actually heard.
    const elapsed = this.pending.length
      ? ((at - this.pending[0].at) * this.bpm) / 60
      : 0
    const needsAttack =
      (matches || inBend || next?.m === n.m) &&
      (!next?.art || (matches && pos < n.d))
    const nearNext =
      next && Math.abs(pitch - target(next, elapsed / next.d)) <= 0.48
    if (
      !bend &&
      !gesture &&
      this.replaying(pitch, at, !matches && !inBend && !nearNext, p.onset)
    ) {
      this.waiting = true
      this.pending.length = 0
      return
    }
    if (
      !bend &&
      next &&
      (!gesture || gesture.complete) &&
      pos >= n.d * 0.4 &&
      result.samples.length &&
      (!needsAttack || attacked) &&
      nearNext
    ) {
      this.pending.push({ pitch, at, gap })
      if (this.pending.length < 3) return
      this.runUp = undefined
      this.index++
      this.beat = this.current.t
      // Commit the actual start of the note, including the samples used
      // to confirm it. Short bends may leave the base during this window.
      this.gesture =
        this.current.b > 0 ? new BendProgress(this.current, 0) : undefined
      for (const sample of this.pending) {
        if (this.current !== next || this.done) break
        this.advance(sample.pitch, sample.at, sample.gap)
      }
      this.pending.length = 0
      return
    }
    this.pending.length = 0
    if (
      (!matches && !inBend) ||
      (bend &&
        !result.samples.length &&
        Math.abs(pitch - target(n, 0)) > 0.55 &&
        pos < 0.5)
    ) {
      this.waiting = true
      return
    }
    this.advance(pitch, at, gap)
  }
  private advance(pitch: number, at: number, gap: number) {
    const n = this.current,
      next = this.notes[n.i + 1],
      result = this.results[n.i]
    const gesture = n.b > 0 ? this.gesture : undefined
    const matches = Math.abs(pitch - target(n, (this.beat - n.t) / n.d)) < 0.55
    const bend = this.lesson.skill === 'Bend'
    if (this.beat >= n.t + n.d) {
      this.waiting = true
      return
    }
    gesture?.observe(pitch, at, this.bpm)
    const ceiling = n.t + (gesture?.ceiling(pitch, this.bpm) ?? n.d)
    const advance = Math.max(
      this.beat,
      Math.min(ceiling, this.beat + (gap * this.bpm) / 60),
    )
    this.waiting = advance === this.beat
    // Collapse repeated idle base readings, but retain actual hold samples.
    const last = result.samples.at(-1)
    if (
      !this.waiting ||
      result.samples.length < 4 ||
      !last ||
      last.m === null ||
      last.beat !== this.beat ||
      Math.abs(last.m - pitch) > 0.02 ||
      (at - last.at < 0.016 && Math.abs(pitch - n.m - n.b) <= 0.34)
    )
      result.samples.push({ beat: this.beat, m: pitch, at, hit: matches })
    this.beat = advance
    const tolerance =
      !next &&
      (!gesture || gesture.complete) &&
      Math.abs(pitch - target(n, 1)) < 0.55
        ? Math.min(n.d * 0.1, (0.05 * this.bpm) / 60)
        : 0
    if (this.beat >= n.t + n.d - tolerance - 1e-8) {
      this.beat = n.t + n.d
      if (!next) this.done = true
      else if (bend || next.t > n.t + n.d + 0.001) {
        this.index++
        this.beat = next.t
        this.waiting = true
      } else this.waiting = true
    }
  }
  // Remove the common device/entry offset. Without calibration only report
  // relative deviations inside a section, never absolute early/late judgements.
  offsets(first: number, last: number) {
    const raw = this.results.slice(first, last).map((r) => r.attack)
    const hits = raw.filter((v): v is number => v !== null)
    const bias = median(hits)
    return raw.map((v) =>
      v === null || bias === null || hits.length < 3 ? null : v - bias,
    )
  }
}
