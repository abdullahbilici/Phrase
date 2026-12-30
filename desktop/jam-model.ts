import { midiPitch, singleHz } from './pitch-reading.ts'
import type { AudioState, PitchPoint } from './v2.ts'

export function clock(seconds: number) {
  const s = Math.floor(Math.max(0, seconds))
  return [Math.floor(s / 60), s % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

export function archived(take: AudioState['take']) {
  return !!(
    take?.kind === 'recording' &&
    take.duration &&
    take.duration > 0 &&
    take.tracks?.includes('dry') &&
    take.tracks.includes('wet')
  )
}

// Reduce every peak bin into screen pixels, folding repeated passes onto one axis.
export function envelope(
  peaks: number[],
  width: number,
  span: number,
  start: number,
  length: number,
  wrap: boolean,
) {
  const result = new Float32Array(width)
  const scale = width / span
  for (let i = 0; i < peaks.length; i++) {
    const from = Math.floor((start + (length * i) / peaks.length) * scale)
    const to = Math.ceil((start + (length * (i + 1)) / peaks.length) * scale)
    for (let j = from; j < Math.min(to, from + width); j++) {
      const x = wrap ? j % width : j
      if (x < width)
        result[x] = Math.max(result[x], Math.min(1, Math.abs(peaks[i])))
    }
  }
  return result
}

export function noteName(midi: number) {
  return (
    ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'][
      ((midi % 12) + 12) % 12
    ] +
    (Math.floor(midi / 12) - 1)
  )
}

export function history(points: PitchPoint[], frame: number, rate: number) {
  type Point = {
    age: number
    midi: number
    join: boolean
    from?: Point
    streak: number
    voice: number
  }
  const trace: Point[] = []
  let serial = 0,
    anchorAge = Infinity
  let previous: Point[] = [],
    tips: Point[] = [],
    latest: Point[] = []
  for (const p of points) {
    const age = (frame - p.frame) / rate
    if (age > 8) continue
    const mono = singleHz(p, 0.5)
    const next: Point[] = []
    tips = []
    function append(hz: number) {
      const midi = midiPitch(hz)
      if (next.some((n) => Math.abs(n.midi - midi) < 0.45)) return
      let nearest = -1,
        distance = 1.5
      for (let i = 0; i < previous.length; i++) {
        const d = Math.abs(previous[i].midi - midi)
        if (!p.onset && d < distance && previous[i].age - age < 0.016) {
          nearest = i
          distance = d
        }
      }
      const last = nearest < 0 ? undefined : previous.splice(nearest, 1)[0]
      const streak = (last?.streak ?? 0) + 1
      // Legacy streams have no candidate list. Require persistence for new
      // voices, including a short monophonic estimate between two chords.
      const stable = !p.candidates || streak >= (mono ? 2 : 3)
      const join =
        !p.onset && !!last && stable && last.streak >= (p.candidates ? 2 : 1)
      const point = {
        age,
        midi,
        join,
        from: join ? last : undefined,
        streak,
        voice: last?.voice ?? ++serial,
      }
      next.push(point)
      if (stable) {
        trace.push(point)
        tips.push(point)
      }
    }
    if (mono) append(mono)
    else if (!p.uncertain && p.candidates && p.candidates.length >= 2) {
      for (const c of p.candidates)
        if (c.hz > 0 && Number.isFinite(c.hz) && c.confidence > 0.65)
          append(c.hz)
    }
    previous = next
    // Hold the camera through brief dropouts. Do not synthesize trace points.
    if (
      tips.length &&
      (tips.length >= latest.length || anchorAge - age > 0.12)
    ) {
      latest = tips
      anchorAge = age
    }
  }
  if (tips.length && tips[0].age >= 0.12) tips = []
  return {
    trace,
    tips,
    latest,
    current: tips.length === 1 && latest.length === 1 ? tips[0].midi : null,
  }
}

export const semitoneHeight = 19
export function pitchRows(
  center: number,
  height: number,
  spacing = semitoneHeight,
) {
  const half = height / (2 * spacing)
  const first = Math.floor(center - half)
  const last = Math.ceil(center + half)
  return Array.from({ length: last - first + 1 }, (_, i) => first + i)
}

// Persist the musical centre and clock across layout changes. Only new
// engine frames correct the clock, so polling jitter cannot reverse time.
export class PitchView {
  center = 45
  private target: number | null = null
  private velocity = 0
  private lastTime: number | null = null
  private lastFrame = -1
  private rate = 0
  private cursor = 0
  private elapsed = 0

  advance(now: number, frame: number, rate: number) {
    const dt =
      this.lastTime === null ? 0 : Math.max(0, (now - this.lastTime) / 1000)
    this.lastTime = now
    this.elapsed = Math.min(dt, this.rate === 0 ? 1 / 60 : 0.05)
    if (rate !== this.rate || frame < this.lastFrame || this.lastFrame < 0) {
      this.cursor = frame
    } else {
      const advance = dt * rate
      const drift = frame - this.cursor - advance
      const correction =
        frame === this.lastFrame ? 0 : Math.max(-advance * 0.25, drift * 0.2)
      this.cursor =
        drift > rate * 0.5 ? frame : this.cursor + advance + correction
    }
    this.lastFrame = frame
    this.rate = rate
    return this.cursor
  }

  private spacing = 0
  private height = 0
  private low = 45
  private high = 45
  private bottom = 36 // C2
  private top = 91 // G6

  // Keep the last played register through silence and when toggling full screen.
  layout(voices: number[], height: number, wide: boolean) {
    const resized = height !== this.height
    this.height = height
    if (voices.length) {
      this.low = Math.min(...voices)
      this.high = Math.max(...voices)
    }
    const usable = Math.max(1, height - 18)
    const range = this.high - this.low
    // A single voice never changes the zoom. Wider chords can still fit.
    const base = wide ? Math.min(semitoneHeight, usable / 24) : 13
    const scale = Math.min(Math.max(base, usable / 55), usable / (range + 2))
    if (resized || !this.spacing) this.spacing = scale
    else
      this.spacing +=
        (scale - this.spacing) * (1 - Math.exp(-12 * this.elapsed))
    const half = usable / (2 * scale)
    // Treat the guitar limits as soft boundaries for alternate tunings.
    // Release a low/high extension only after the note leaves the edge.
    this.bottom = Math.min(
      36,
      Math.floor(this.low),
      this.low < this.bottom + 2 ? this.bottom : 36,
    )
    this.top = Math.max(
      91,
      Math.ceil(this.high),
      this.high > this.top - 2 ? this.top : 91,
    )
    const clamp = (n: number) =>
      Math.max(this.bottom + half, Math.min(this.top - half, n))
    const radius = Math.max(0, half - 0.75)
    let target = this.target ?? this.center
    // Only pan enough to clear the edge. A little hysteresis absorbs vibrato.
    if (this.high > target + radius)
      target = Math.min(this.low + radius, Math.ceil(this.high - radius + 0.5))
    else if (this.low < target - radius)
      target = Math.max(this.high - radius, Math.floor(this.low + radius - 0.5))
    this.target = clamp(target)
    if (resized) {
      this.center = this.target
      this.velocity = 0
    }
    // Exact critically damped response in seconds, independent of refresh rate.
    const delta = this.center - this.target
    const speed = 11
    const decay = Math.exp(-speed * this.elapsed)
    const offset = (this.velocity + speed * delta) * this.elapsed
    this.velocity = (this.velocity - speed * offset) * decay
    this.center = this.target + (delta + offset) * decay
    const columns = Math.ceil((wide ? 15 : 12) / this.spacing)
    return { center: this.center, spacing: this.spacing, columns }
  }
}

// A Jam cursor is relative to the draft, even if the native engine still
// reports the position of the preceding pass.
export function draftPass(
  take: NonNullable<AudioState['take']>,
  name: string,
  offset: number,
  seconds: number,
) {
  return {
    take,
    name: name || take.name,
    offset: Math.min(take.duration ?? 0, offset + seconds),
  }
}

export function draftTimeline(
  audio: AudioState,
  take: AudioState['take'],
  offset: number,
) {
  const { transport: t, backing } = audio
  const duration = backing ? t.duration : 0
  const start = backing
    ? Number(take?.data?.start ?? (t.recording ? t.recordStart : t.position))
    : 0
  const oldLength = take?.duration ?? 0
  const written = t.recording ? t.recordSeconds : 0
  const length = Math.max(oldLength, offset + written)
  const wrap =
    !!duration &&
    (take?.data?.backingLoop ?? t.repeat) &&
    start + length >= duration
  const project = (seconds: number) => (wrap ? seconds % duration : seconds)
  const cursor = t.recording ? offset + written : offset
  const position =
    backing && ((!take && !t.recording) || (t.playing && !t.recording))
      ? t.position
      : project(start + cursor)
  const span = Math.max(
    duration || 24,
    position,
    wrap ? duration : start + length,
  )
  return {
    duration,
    start,
    span,
    position,
    length,
    wrap,
    end: project(start + length),
    cursor,
    oldLength,
    written,
  }
}

export function draftOffset(
  seconds: number,
  start: number,
  length: number,
  duration: number,
  wrap: boolean,
  cursor: number,
) {
  let offset = seconds - start
  if (wrap && duration) {
    const first = ((offset % duration) + duration) % duration
    const pass = Math.max(
      0,
      Math.min(
        Math.floor((length - first) / duration),
        Math.round((cursor - first) / duration),
      ),
    )
    offset = first + pass * duration
  }
  return Math.min(length, Math.max(0, offset))
}

// Preserve the untouched tail, including when a new pass writes silence.
export function punchEnvelope(
  old: Float32Array,
  live: number[],
  span: number,
  start: number,
  length: number,
  wrap: boolean,
) {
  if (!length || !live.length) return old
  const next = envelope(live, old.length, span, start, length, wrap)
  const from = Math.floor((start * old.length) / span)
  const to = Math.ceil(((start + length) * old.length) / span)
  for (let i = from; i < Math.min(to, from + old.length); i++) {
    const x = wrap ? i % old.length : i
    if (x < old.length) old[x] = next[x]
  }
  return old
}
export type JamTarget = 'record' | 'metronome' | 'looper'
export function jamAction(
  target: JamTarget,
  t: Pick<AudioState['transport'], 'recording' | 'recordError' | 'loopState'>,
) {
  if (t.recording || t.recordError) return 'record'
  if (target !== 'looper') return target
  if (t.loopState === 'empty') return null
  return t.loopState === 'stopped' || t.loopState === 'recording'
    ? 'play'
    : 'stop'
}
