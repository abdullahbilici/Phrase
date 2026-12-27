import { midiPitch } from './pitch-reading.ts'
import type { Exercise, ExerciseNote } from './tablature.ts'
import { limit, note } from './practice.ts'

export type Skill = 'Solo' | 'Bend' | 'Timing'
export type Lesson = {
  piece: Exercise
  skill: Skill
  bpm: number
  recording?: string
}
export type PCM = import('./v2.ts').Audio
export function build(
  title: string,
  events: number[][],
  length?: number,
): Exercise {
  const notes = events.map(([m, t, d, b = 0], i): ExerciseNote => ({
    i,
    m,
    t,
    d,
    b,
    string: 'e',
    f: m - 64,
  }))
  const end = notes.at(-1)
  if (!end)
    throw Error(
      'No stable single notes found. Try a clean, isolated guitar track.',
    )
  return { title, firstBar: 1, notes, length: length ?? end.t + end.d }
}
export function scale(root: number, minor: boolean) {
  const steps = minor ? [0, 2, 3, 5, 7, 8, 10, 12] : [0, 2, 4, 5, 7, 9, 11, 12]
  const piece = build(
    note(root).slice(0, -1) + (minor ? ' minor' : ' major'),
    steps.slice(0, -1).map((v, i) => [root + v, i * 4, 4, steps[i + 1] - v]),
  )
  for (const n of piece.notes)
    n.curve = [
      [0, 0],
      [0.5, 0],
      [1, n.b],
      [3, n.b],
      [4, 0],
    ]
  return piece
}
export function interval(root: number, width: number) {
  const piece = build(width === 1 ? 'Half step' : 'Whole step', [
    [root, 0, 4, width],
  ])
  piece.notes[0].curve = [
    [0, 0],
    [0.5, 0],
    [1, width],
    [3, width],
    [4, 0],
  ]
  return piece
}
export function rhythm(div: number) {
  return build(
    ['Quarter notes', 'Eighth notes', 'Triplets'][div - 1],
    Array.from({ length: 16 * div }, (_, i) => [64, i / div, 1 / div]),
  )
}
export function written(title: string, input: string) {
  let t = 0
  const events: number[][] = []
  for (const token of input.trim().split(/\s+/)) {
    const parts =
      /^([A-Ga-g])([#b]?)([1-7])(?:\+([12]))?(?::(\d*\.?\d+))?$/.exec(token)
    if (!parts)
      throw Error('Use note names with octaves, such as A3 or C#4:0.5.')
    const [, key, acc, oct, bend, duration] = parts
    const m =
      12 * (+oct + 1) +
      'C D EF G A B'.indexOf(key.toUpperCase()) +
      (acc === '#' ? 1 : acc ? -1 : 0)
    const d = Number(duration ?? 1)
    if (m < 28 || m > 96 || d < 0.125 || d > 16 || events.length >= 512)
      throw Error('Use up to 512 notes from E1 to C7, each 0.125 to 16 beats.')
    events.push([m, t, d, Number(bend ?? 0)])
    t += d
  }
  return build(title, events)
}
export function restore(data: unknown, title: string): Lesson {
  const l = data as Lesson
  const p = l?.piece
  if (
    !['Solo', 'Timing', 'Bend'].includes(l?.skill) ||
    !Number.isInteger(p?.firstBar) ||
    p.firstBar < 1 ||
    (l.recording !== undefined && typeof l.recording !== 'string') ||
    !Number.isFinite(l.bpm) ||
    l.bpm < 30 ||
    l.bpm > 240 ||
    !Array.isArray(p?.notes) ||
    !p.notes.length ||
    p.notes.length > 10000 ||
    !Number.isFinite(p.length) ||
    p.length > 20000 ||
    p.notes.some(
      (n, i) =>
        !n ||
        n.i !== i ||
        ![n.m, n.d, n.b, n.t].every(Number.isFinite) ||
        !Number.isInteger(n.m) ||
        n.m < 24 ||
        n.m > 108 ||
        n.d <= 0 ||
        n.t < 0 ||
        n.t + n.d > p.length + 0.0001 ||
        n.b < 0 ||
        n.b > 12 ||
        (i > 0 && n.t < p.notes[i - 1].t + p.notes[i - 1].d - 0.0001) ||
        (n.curve &&
          (!Array.isArray(n.curve) ||
            n.curve.length < 2 ||
            n.curve.some(
              (c, j) =>
                !Array.isArray(c) ||
                c.length !== 2 ||
                !c.every(Number.isFinite) ||
                c[0] < 0 ||
                c[0] > n.d ||
                (j > 0 && c[0] <= n.curve![j - 1][0]),
            ))),
    )
  )
    throw Error('Unsupported exercise format.')
  return { ...l, piece: { ...p, title } }
}

// Normalized autocorrelation at reduced sample rate. Prefer the first strong
// local maximum to avoid octave errors on periodic signals.
function estimate(
  x: Float32Array,
  start: number,
  rate: number,
  window: Float32Array,
) {
  const size = Math.floor(rate * 0.03),
    max = Math.floor(rate / 65)
  let energy = 0
  for (let i = 0; i < size; i++) energy += x[start + i] ** 2
  if (energy < size * 1e-7) return null
  let a = 0,
    b = 0
  for (let lag = 1; lag <= max + 1; lag++) {
    let cross = 0,
      other = 0
    for (let i = start; i < start + size; i++) {
      const y = x[i + lag]
      cross += x[i] * y
      other += y * y
    }
    const c = (2 * cross) / (energy + other)
    if (lag > rate / 1500 && b > 0.83 && b > a && b >= c) {
      const period = lag - 1 + (0.5 * (a - c)) / (a - 2 * b + c)
      // Shared periodicity alone is insufficient (220 + 330 repeats at
      // 110 Hz). Test the proposed fundamental directly with a windowed
      // Goertzel bin. Ambiguous missing fundamentals stay unscored.
      const angle = (2 * Math.PI) / period
      const k = 2 * Math.cos(angle)
      const side = (2 * Math.PI) / window.length
      const lower = 2 * Math.cos(angle - side)
      const upper = 2 * Math.cos(angle + side)
      let a1 = 0,
        a2 = 0,
        b1 = 0,
        b2 = 0
      let q1 = 0,
        q2 = 0,
        power = 0
      for (let i = 0; i < window.length; i++) {
        const v = x[start + i] * window[i]
        power += v * v
        const q = v + k * q1 - q2
        q2 = q1
        q1 = q
        const left = v + lower * a1 - a2
        const right = v + upper * b1 - b2
        a2 = a1
        a1 = left
        b2 = b1
        b1 = right
      }
      const fundamental = q1 * q1 + q2 * q2 - k * q1 * q2
      if (!(fundamental > 0.005 * window.length * power)) return null
      if (
        fundamental <
        Math.max(
          a1 * a1 + a2 * a2 - lower * a1 * a2,
          b1 * b1 + b2 * b2 - upper * b1 * b2,
        )
      )
        return null
      return Math.round(midiPitch(rate / period))
    }
    a = b
    b = c
  }
  return null
}
export async function transcribe(
  { rate, channels }: PCM,
  bpm: number,
  title: string,
  signal?: AbortSignal,
) {
  const stride = Math.max(1, Math.floor(rate / 6000)),
    r = rate / stride
  const length = Math.floor(r * 0.045)
  const window = Float32Array.from(
    { length },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (length - 1)),
  )
  const raw = channels[0],
    x = new Float32Array(Math.floor(raw.length / stride))
  for (let i = 0; i < x.length; i++) {
    let sum = 0
    for (let j = 0; j < stride; j++) sum += raw[i * stride + j]
    x[i] = sum / stride
  }
  const events: number[][] = []
  let candidate: number | null = null,
    count = 0,
    start = 0,
    previous = performance.now()
  const beat = bpm / 60
  for (
    let i = 0;
    i + Math.ceil(r * 0.046) < x.length;
    i += Math.round(0.02 * r)
  ) {
    if (performance.now() - previous > 12) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      signal?.throwIfAborted()
      previous = performance.now()
    }
    const m = estimate(x, i, r, window),
      time = i / r
    if (m !== candidate) {
      candidate = m
      start = time
      count = 0
    }
    if (m === null || m < 24 || m > 108 || ++count < 3) continue
    const last = events.at(-1)
    if (last && last[0] === m && start - last[1] - last[2] < 0.055)
      last[2] = time + 0.04 - last[1]
    else events.push([m, start, time + 0.04 - start])
  }
  if (events.length > 10000)
    throw Error('Trim the recording to a shorter phrase in Studio.')
  return build(
    title,
    events.map(([m, t, d], i) => [
      m,
      t * beat,
      Math.min(d, (events[i + 1]?.[1] ?? Infinity) - t) * beat,
    ]),
    (raw.length / rate) * beat,
  )
}
export function speed(source: number, bpm: number) {
  const ratio = bpm / source
  if (ratio < 0.25 || ratio > 4)
    throw Error('Choose a speed between ¼× and 4× for recordings.')
  return ratio
}
// Waveform similarity overlap-add. Search around absolute source positions
// so alignment corrections never accumulate. Stereo shares one alignment.
export async function stretch(
  { channels, rate }: PCM,
  ratio: number,
  signal?: AbortSignal,
) {
  if (ratio === 1) return channels
  const size = Math.round(channels[0].length / ratio)
  if (size * channels.length > 64 * 1024 * 1024)
    throw Error('Trim the recording in Studio before slowing it down.')
  const out = channels.map(() => new Float32Array(size))
  const hop = Math.round(rate * 0.032),
    fade = Math.round(rate * 0.012),
    radius = Math.round(rate * 0.009)
  const step = Math.max(1, Math.floor(rate / 8000))
  let previous = performance.now()
  for (let pos = 0; pos < size; pos += hop) {
    if (performance.now() - previous > 12) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      signal?.throwIfAborted()
      previous = performance.now()
    }
    const expected = Math.round(pos * ratio),
      end = channels[0].length - Math.min(hop + fade, size - pos)
    let best = limit(expected, 0, Math.max(end, 0)),
      score = -Infinity
    function compare(i: number) {
      let dot = 0,
        sum = 1e-10
      for (let j = 0; j < fade; j += step) {
        const a = channels[0][i + j],
          b = out[0][pos + j]
        dot += a * b
        sum += a * a + b * b
      }
      const value = (2 * dot) / sum - (0.025 * Math.abs(i - expected)) / radius
      if (value > score) {
        score = value
        best = i
      }
    }
    if (pos && pos + fade < size) {
      for (
        let i = Math.max(0, expected - radius);
        i <= Math.min(end, expected + radius);
        i += step
      )
        compare(i)
      const coarse = best
      for (
        let i = Math.max(0, coarse - step);
        i <= Math.min(end, coarse + step);
        i++
      )
        compare(i)
    }
    for (let c = 0; c < channels.length; c++) {
      const dst = out[c],
        src = channels[c]
      for (let j = 0; j < hop + fade && pos + j < size; j++) {
        const w = pos && j < fade ? j / fade : 1
        dst[pos + j] = dst[pos + j] * (1 - w) + (src[best + j] ?? 0) * w
      }
    }
  }
  return out
}
