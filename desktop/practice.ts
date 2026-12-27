import { midiPitch } from './pitch-reading.ts'
import type { Exercise, ExerciseNote } from './tablature.ts'
export const limit = (v: number, a: number, b: number) =>
    Math.max(a, Math.min(b, v)),
  clamp = (v: number) => limit(v, 0, 1)
export const note = (m: number) =>
  ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][m % 12] +
  (Math.floor(m / 12) - 1)
// The score, reference instrument and pitch follower share the same knots.
// Vibrato is ornamental, so the follower tracks its center, not each oscillation.
type Knot = [number, number]
const paths = new WeakMap<ExerciseNote, Knot[]>()
export function pathFor(n: ExerciseNote) {
  const saved = paths.get(n)
  if (saved) return saved
  const line: Knot[] =
    n.curve?.slice() ??
    (n.b
      ? [
          [0, 0],
          [n.d * 0.12, 0],
          [n.d * 0.34, n.b],
          [n.d * 0.8, n.b],
          [n.d * 0.96, 0],
        ]
      : [[0, 0]])
  const [end, offset] = line.at(-1)!
  if (end < n.d) line.push([n.d, offset])
  paths.set(n, line)
  return line
}
function phase(n: ExerciseNote, t: number) {
  const line = pathFor(n)
  let i = 1
  while (i < line.length - 1 && line[i][0] <= t + 1e-9) i++
  const [start, x] = line[i - 1],
    [end, y] = line[i]
  const pitch = n.m + x + (y - x) * clamp((t - start) / (end - start))
  return { start, end, from: n.m + x, to: n.m + y, pitch }
}
export function target(n: ExerciseNote, u: number) {
  const t = n.d * clamp(u)
  let offset = phase(n, t).pitch - n.m
  if (
    (n.vibrato && t >= n.vibrato[0] && t < n.vibrato[1]) ||
    (n.endVibrato && t >= n.endVibrato)
  )
    offset += 0.12 * Math.sin(t * 2 * Math.PI * 4)
  return n.m + offset
}
export function goal(n: ExerciseNote) {
  if (!n.b) return note(n.m)
  let last = NaN,
    label = ''
  for (const [, pitch] of pathFor(n)) {
    if (last === pitch) continue
    if (label) label += pitch > last ? ' ↗ ' : ' ↘ '
    label += note(n.m + pitch)
    last = pitch
  }
  return label
}
const blank = () => ({
  points: [] as [number, number | null][],
  score: null as number | null,
  total: 0,
  earned: 0,
  reach: false,
  hold: 0,
  window: 0,
  complete: false,
})
type Result = ReturnType<typeof blank>
function evaluate(
  n: ExerciseNote,
  a: Result,
  u: number,
  p: number | null,
  dt: number,
  plateau?: boolean,
) {
  const err = p === null ? Infinity : Math.abs(p - target(n, u)) * 100
  const peak = p === null ? Infinity : Math.abs(p - n.m - n.b) * 100
  const inHold = n.b
    ? Math.abs(target(n, u) - n.m - n.b) < 0.16
    : u >= 0.15 && u <= 0.95
  a.total += dt
  a.earned += dt * clamp(1 - Math.max(0, err - 12) / 48)
  if (peak <= 15 && (!n.b || inHold)) a.reach = true
  if (inHold && plateau !== false) {
    a.window += dt
    if (peak <= 15) a.hold += dt
  }
  if (p !== null || a.score !== null)
    a.score = Math.round((100 * a.earned) / Math.max(0.00001, a.total))
  if (!a.points.length || u - a.points.at(-1)![0] >= 0.005)
    a.points.push([u, p])
}
export const holdRate = (a: Result) =>
  a.window ? Math.round((100 * a.hold) / a.window) : 0
export const passed = (n: ExerciseNote, a: Result) =>
  a.complete &&
  a.score !== null &&
  a.score >= 80 &&
  (!n.b || a.window < 0.1 || (a.reach && holdRate(a) >= 80))
export const listenCeiling = (rigDb: number) =>
  Number.isFinite(rigDb) ? Math.min(-12, rigDb) : -60
export const listenGain = (db: number) =>
  !Number.isFinite(db) || db <= -60 ? 0 : 0.17 * 10 ** (Math.min(db, -12) / 20)

// One plucked string. A short, bright attack decays into a sustained fundamental.
export function scheduleGuitar(
  ac: BaseAudioContext,
  destination: AudioNode,
  start: number,
  seconds: number,
  piece: Exercise,
  offset = 0,
  volumeDb = -24,
) {
  const bus = ac.createGain()
  bus.gain.value = 0
  function volume(db: number, at = ac.currentTime) {
    const value = listenGain(db)
    bus.gain.cancelAndHoldAtTime(at)
    bus.gain.linearRampToValueAtTime(value, at + (value ? 0.08 : 0.012))
  }
  bus.gain.setValueAtTime(0, start)
  bus.gain.linearRampToValueAtTime(listenGain(volumeDb), start + 0.08)
  bus.connect(destination)
  const voices: OscillatorNode[] = []
  const wave = ac.createPeriodicWave(
    new Float32Array(11),
    new Float32Array([
      0, 1, 0.47, 0.23, 0.13, -0.05, -0.12, -0.09, -0.04, 0.03, 0.05,
    ]),
  )
  const events = piece.notes
  // Slides, hammer-ons and pull-offs share one string envelope with the attack.
  for (let i = 0; i < events.length;) {
    const first = events[i]
    let end = i + 1
    while (
      end < events.length &&
      events[end].art &&
      events[end].art !== 'Slide in' &&
      events[end].string === first.string
    )
      end++
    const from = Math.max(offset, first.t),
      until = events[end - 1].t + events[end - 1].d
    if (until <= from + 0.00001) {
      i = end
      continue
    }
    const t = start + (from - offset) * seconds,
      duration = (until - from) * seconds
    const osc = ac.createOscillator(),
      amp = ac.createGain(),
      filter = ac.createBiquadFilter()
    osc.setPeriodicWave(wave)
    osc.frequency.setValueAtTime(440 * 2 ** ((first.m - 69) / 12), t)
    for (const n of events.slice(i, end)) {
      const u0 = clamp((from - n.t) / n.d)
      if (u0 >= 1) continue
      const steps = Math.max(2, Math.ceil((1 - u0) * n.d * 60))
      for (let k = 0; k <= steps; k++) {
        const u = u0 + ((1 - u0) * k) / steps
        const point = t + Math.max(0, n.t + u * n.d - from) * seconds
        const cents = 100 * (target(n, u) - first.m)
        if (!k) osc.detune.setValueAtTime(cents, point)
        else osc.detune.linearRampToValueAtTime(cents, point)
      }
    }
    filter.type = 'lowpass'
    filter.frequency.setValueAtTime(6200, t)
    filter.frequency.exponentialRampToValueAtTime(
      1550,
      t + Math.min(0.24, duration * 0.8),
    )
    filter.Q.value = 0.35
    amp.gain.setValueAtTime(0, t)
    amp.gain.linearRampToValueAtTime(0.95, t + Math.min(0.004, duration * 0.1))
    amp.gain.exponentialRampToValueAtTime(
      0.58,
      t + Math.min(0.075, duration * 0.4),
    )
    amp.gain.exponentialRampToValueAtTime(
      0.58 * Math.exp(-duration * 0.23),
      t + duration - Math.min(0.035, duration * 0.2),
    )
    amp.gain.linearRampToValueAtTime(0, t + duration)
    osc.connect(filter).connect(amp).connect(bus)
    osc.start(t)
    osc.stop(t + duration + 0.001)
    voices.push(osc)
    i = end
  }
  return {
    start,
    seconds,
    offset,
    volume,
    stop() {
      const t = ac.currentTime
      volume(-60)
      for (const voice of voices) voice.stop(t + 0.025)
      setTimeout(() => bus.disconnect(), 50)
    },
  }
}
export class Session {
  readonly piece: Exercise
  results: Result[]
  constructor(piece: Exercise) {
    this.piece = piece
    this.results = piece.notes.map(blank)
  }
  get notes() {
    return this.piece.notes
  }
  get time() {
    return this.current.t + this.pos
  }
  get bar() {
    return this.piece.firstBar + Math.floor(this.time / 4)
  }
  private gap = 0
  private level = 0
  private needsAttack = false

  index = 0
  pos = 0
  bpm = 75
  follow = true
  waiting = false
  running = false
  lastPitch: number | null = null
  private queue: number[] = []
  private locked = 0
  private bias = 0
  private wrong = 0
  private prior: number | null = null
  private elapsed = 0
  private frame: number | undefined
  retry = false
  lead = 0
  countIn() {
    this.lead = this.running && !this.follow ? 4 : 0
  }
  get count() {
    return Math.max(0, Math.ceil(this.lead - 1 - 1e-8))
  }
  get displayTime() {
    return this.time - Math.min(1, this.lead)
  }
  get instruction() {
    if (!this.running || !this.follow) return ''
    if (this.retry)
      return 'Retry · Pick ' + this.current.string + this.current.f + ' again'
    if (this.needsAttack)
      return 'Pick again · ' + this.current.string + this.current.f
    if (this.waiting) return ''
    const { from, to } = phase(this.current, this.pos)
    if (from === to) return this.current.b ? 'Hold ' + note(to) : ''
    return (
      (this.current.art === 'Slide'
        ? 'Slide'
        : to > from
          ? 'Bend'
          : 'Release') +
      ' to ' +
      note(to)
    )
  }
  private retryNote() {
    this.seek(this.index)
    this.results[this.index] = blank()
    this.running = this.waiting = this.retry = this.needsAttack = true
  }
  get current() {
    return this.notes[this.index]
  }
  get result() {
    return this.results[this.index]
  }
  get scored() {
    // Count silent slots as misses only after hearing an actual performance.
    if (!this.results.some((r) => r.complete && r.score !== null)) return 0
    return this.results.filter((r) => r.complete).length
  }
  get missed() {
    if (!this.scored) return []
    return this.notes.filter(
      (n) => this.results[n.i].complete && !passed(n, this.results[n.i]),
    )
  }
  get error() {
    return this.lastPitch === null
      ? null
      : Math.round(
          (this.lastPitch - target(this.current, this.pos / this.current.d)) *
            100,
        )
  }
  seek(i: number, position = 0) {
    this.lead = 0
    this.index = i
    this.pos = position
    this.lastPitch = null
    this.waiting = false
    this.running = false
    this.needsAttack = false
    this.bias = 0
    this.gap = this.locked = this.wrong = this.elapsed = 0
    this.prior = null
    this.retry = false
  }
  preview(time: number) {
    const i = this.notes.findIndex((n) => time < n.t + n.d)
    if (i < 0) return false
    this.seek(i, Math.max(0, time - this.notes[i].t))
    return true
  }
  scrub(time: number, resume = false) {
    this.preview(limit(time, 0, this.piece.length - 0.001))
    for (let i = this.index; i < this.notes.length; i++)
      this.results[i] = blank()
    if (resume) this.startHere()
  }
  startHere() {
    const pos = this.pos
    this.start(this.notes.slice(this.index).map((n) => n.i))
    this.pos = pos
  }
  start(order = this.notes.map((n) => n.i)) {
    this.queue = order.slice()
    if (this.queue.length) this.next()
  }
  private next(continued = false) {
    const previous = this.current
    this.seek(this.queue.shift()!)
    this.running = true
    this.waiting = this.follow
    this.needsAttack =
      continued &&
      this.follow &&
      !this.current.art &&
      !this.current.curve?.[0][1] &&
      Math.abs(target(previous, 1) - target(this.current, 0)) < 0.5
    this.locked = 0
    this.results[this.index] = blank()
  }
  // A held pitch can consume time on a flat segment, but cannot buy progress
  // up or down a ramp. Every turn must be observed before the next segment.
  private followStep(seconds: number, p: number) {
    const n = this.current
    const { start, end, from, to, pitch } = phase(n, this.pos)
    const interval = (seconds * this.bpm) / 60
    const previous = this.prior
    const after = phase(n, end)
    this.prior = p
    const next = this.notes[this.queue[0]]
    // A new attack can replace the last 20 Hz sample of the outgoing note.
    // Only allow the handoff after observing its final gesture.
    if (
      next &&
      previous !== null &&
      n.d - this.pos <= interval * 1.9 &&
      Math.abs(p - target(next, 0)) <= 0.8 &&
      Math.abs(to - p) > 0.6 &&
      (from === to || Math.abs(to - pitch) < 0.66) &&
      pathFor(n).every(([time, value]) => time <= end || value + n.m === to)
    )
      return n.d - this.pos
    if (from === to) {
      if (Math.abs(p - pitch) > 0.45) {
        // A player may start the next movement before the written hold ends.
        if (
          after.start === end &&
          (p - to) * (after.to - to) > 0 &&
          Math.abs(p - to) <= Math.abs(after.to - to) + 0.45 &&
          (this.pos > start || start > 0) &&
          previous !== null &&
          Math.abs(previous - p) < 0.95
        ) {
          this.wrong = 0
          return end - this.pos
        }
        return this.reject(seconds)
      }
      this.wrong = 0
      // End a hold on the closest measured frame, never skip an entire hold.
      return end - this.pos <= interval * 1.5 ? end - this.pos : interval
    }
    const sign = Math.sign(to - from)

    // At 20 Hz a narrow turn can fall between two readings. A close
    // approach and a measured reversal are required, not a timed crossing.
    if (
      previous !== null &&
      after.start === end &&
      (after.to - to) * sign < 0 &&
      Math.abs(previous - to) <= 0.55 &&
      Math.abs(pitch - previous) < 0.02 &&
      (previous - p) * sign > 0.07 &&
      (after.to - p) * sign <= 0
    ) {
      this.wrong = 0
      if (to === n.m + n.b) this.result.reach = true
      return end - this.pos + ((after.end - end) * (p - to)) / (after.to - to)
    }
    if ((p - pitch) * sign < -0.48 || (p - to) * sign > 0.45)
      return this.reject(seconds)
    this.wrong = 0
    // Invert only this ramp. Small, continuous movements can reach a short
    // turnaround in a single sample. Large jumps need a confirming reading.
    const slope = Math.abs((to - from) / (end - start))
    const plausible = Math.min(0.85, Math.max(0.28, slope * interval * 1.65))
    if (
      Math.abs(p - pitch) > plausible &&
      (previous === null || Math.abs(p - previous) > plausible)
    )
      return 0
    const arrived =
      Math.abs(p - to) <= 0.15 ||
      (Math.abs(p - to) <= 0.41 &&
        previous !== null &&
        Math.abs(p - previous) < 0.025)
    const at = arrived
      ? end
      : start + clamp((p - from) / (to - from)) * (end - start)
    const step = Math.max(0, at - this.pos)
    return step
  }
  private reject(seconds: number) {
    this.prior = null
    this.wrong += seconds
    if (this.wrong >= 0.349) this.retryNote()
    return 0
  }
  tick(seconds: number, hz: number | null, level = 0, frame?: number) {
    if (!this.running || seconds <= 0) return
    if (this.lead > 0) {
      const wait = (this.lead * 60) / this.bpm
      this.lead = Math.max(0, this.lead - (seconds * this.bpm) / 60)
      if (this.lead < 1e-8) this.lead = 0
      seconds -= wait
      if (seconds <= 1e-8) return
    }
    const p =
      hz && Number.isFinite(hz) && hz > 0 ? midiPitch(hz) : null
    this.lastPitch = p
    const n = this.current
    let step: number
    if (this.follow) {
      const attack = level > 0.001 && level > this.level * 1.75
      this.level = level
      if (attack) this.needsAttack = false
      if (p === null) {
        this.gap += seconds
        this.elapsed = this.locked = 0
        this.prior = null
        if (this.gap >= 0.045) {
          this.waiting = true
          this.needsAttack = false
          this.wrong = 0
        }
        return
      }
      this.gap = 0
      this.elapsed += seconds
      // The tuner samples at 20 Hz. The view typically renders 3 times faster.
      if (
        frame === undefined ? this.elapsed < 0.05 - 1e-8 : frame === this.frame
      )
        return
      this.frame = frame
      seconds = Math.min(0.075, this.elapsed)
      this.elapsed = 0
      if (this.waiting) {
        const expected = phase(n, this.pos).pitch
        const close =
          Math.abs(p - expected) <= 0.45 ||
          (n.art === 'Slide' && this.pos === 0 && Math.abs(p - n.m) < 0.4)
        if (this.needsAttack) return
        if (!close) {
          this.locked = 0
          this.wrong += seconds
          if (this.wrong >= (this.pos > 0 ? 0.35 : 0.45)) this.retryNote()
          return
        }
        this.wrong = 0
        this.locked += seconds
        const onset = phase(n, this.pos)
        const threshold =
          onset.from !== onset.to || attack || n.d <= 0.25 || n.curve?.[0][1]
            ? 0.015
            : 0.055
        if (this.locked < Math.min(threshold, (n.d * 12) / this.bpm)) return
        if (this.pos === 0 && n.b && onset.from === onset.to)
          this.bias = limit(p - expected, -0.35, 0.35)
        this.waiting = this.retry = false
      }
      step = this.followStep(seconds, p - this.bias)
      if (step <= 0) return
      const segment = phase(n, this.pos)
      evaluate(
        n,
        this.result,
        (this.pos + step) / n.d,
        step >= n.d - this.pos &&
          Math.abs(p - target(n, 1)) > 0.85 &&
          this.result.points.length
          ? this.result.points.at(-1)![1]
          : p,
        step,
        !n.b || segment.from === segment.to,
      )
    } else {
      step = Math.min((seconds * this.bpm) / 60, n.d - this.pos)
      evaluate(n, this.result, this.pos / n.d, p, step)
    }
    this.pos += step
    if (this.pos >= n.d - 0.00001) {
      this.result.complete = true
      if (!this.queue.length) {
        this.running = false
        return
      }
      this.next(true)
      if (!this.follow) {
        const remainder = seconds - (step * 60) / this.bpm
        if (remainder > 1e-6) this.tick(remainder, null)
      }
    }
  }
}
