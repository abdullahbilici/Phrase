import { midiPitch, singleHz } from './pitch-reading.ts'
export const notes = 'C C♯ D E♭ E F F♯ G A♭ A B♭ B'.split(' ')
export const intervals = '1 ♭2 2 ♭3 3 4 ♭5 5 ♭6 6 ♭7 7'.split(' ')
export const scales = [
  { name: 'Minor pentatonic', steps: [0, 3, 5, 7, 10] },
  { name: 'Major', steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'Natural minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'Blues', steps: [0, 3, 5, 6, 7, 10] },
]
export const chords = ['Minor', 'Major', 'Dominant 7', 'Minor 7']

// Each row starts with the root on string 6, 5 or 4. Columns follow chords.
// Transpose relative to the actual open bass, keeping muted strings muted.
const e = ['022000', '022100', '020100', '020000']
const a = ['x02210', 'x02220', 'x02020', 'x02010']
const d = ['xx0231', 'xx0232', 'xx0212', 'xx0211']
const standard = [e, a, d]
export const tunings = [
  { name: 'Standard', open: [40, 45, 50, 55, 59, 64], shapes: standard },
  {
    name: 'Drop D',
    open: [38, 45, 50, 55, 59, 64],
    shapes: [['000231', '000232', '000212', '000211'], a, d],
  },
  { name: 'Half step down', open: [39, 44, 49, 54, 58, 63], shapes: standard },
  {
    name: 'Open G',
    open: [38, 43, 50, 55, 59, 62],
    shapes: [
      ['0x0233', '0x0234', '0x0214', '0x0213'],
      ['x0033x', 'x00000', 'x00003', 'x00333'],
      ['xx0233', 'xx0234', 'xx0214', 'xx0213'],
    ],
  },
]

export function fingering(tuning: number, root: number, chord: number, shape: number) {
  const { open, shapes } = tunings[tuning]
  const offset = (root - (open[shape] % 12) + 12) % 12
  return Array.from(shapes[shape][chord], (f) => (f === 'x' ? -1 : Number(f) + offset))
}

// Keep the letter of the scale degree, including across the B/C boundary.
export function degreeName(root: number, step: number, octave = false) {
  const letters = 'CDEFGAB'
  const degree = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6][step]
  const letter = letters[(letters.indexOf(notes[((root % 12) + 12) % 12][0]) + degree) % 7]
  const pitch = root + step
  const alteration = ((pitch - notes.indexOf(letter) + 18) % 12) - 6
  const accidental = (alteration < 0 ? '♭' : '♯').repeat(Math.abs(alteration))
  return letter + accidental + (octave ? Math.floor((pitch - alteration) / 12) - 1 : '')
}

export function pitchName(midi: number) {
  return notes[midi % 12] + (Math.floor(midi / 12) - 1)
}

export function frequency(midi: number, reference: number) {
  return reference * 2 ** ((midi - 69) / 12)
}

type Reading = import('./pitch-reading.ts').PitchReading & { frame: number }
// Use absolute pitch (including octave). A single transient, repeated UI
// frames and silence cannot select another string.
export function detectString(
  points: readonly Reading[],
  now: number,
  rate: number,
  open: number[],
  reference: number,
) {
  let string: number | null = null
  let candidate = -1,
    start = 0,
    since = 0,
    last = -Infinity,
    anchor = 0,
    count = 0
  if (rate > 0) {
    for (const point of points) {
      const { frame } = point
      const hz = singleHz(point, 0.75)
      if (frame > now || frame <= last) continue
      if (!hz) {
        candidate = -1
        continue
      }
      const midi = midiPitch(hz, reference)
      let nearest = -1,
        distance = Infinity,
        second = Infinity
      for (let i = 0; i < open.length; i++) {
        const d = Math.abs(midi - open[i])
        if (d < distance) {
          second = distance
          distance = d
          nearest = i
        } else second = Math.min(second, d)
      }
      if (distance > 2.25 || second - distance < 0.3) {
        candidate = -1
        continue
      }
      if (candidate !== nearest || frame - last > rate * 0.04 || Math.abs(midi - anchor) > 0.45) {
        candidate = nearest
        anchor = midi
        since = frame
        count = 0
      }
      last = frame
      if (++count >= 4 && frame - since >= rate * 0.08 && candidate !== string) {
        string = candidate
        start = since
      }
    }
  }
  return { string, start }
}

export function tuningTrace(
  points: readonly Reading[],
  now: number,
  rate: number,
  target: number | null,
  autoStart?: number,
) {
  let path = '',
    previous = Infinity,
    cents: number | null = null,
    measured: number | null = null
  if (!(rate > 0) || target === null) return { path, cents, measured }
  for (let i = points.length - 1; i >= 0; i--) {
    const { frame } = points[i]
    const hz = singleHz(points[i], 0.6)
    const age = (now - frame) / rate
    if (age > 5 || (autoStart !== undefined && frame < autoStart)) break
    if (age < 0) continue
    if (!hz) {
      previous = Infinity
      continue
    }
    const delta = 1200 * Math.log2(hz / target)
    const distant = Math.abs(delta) > 225
    if (i === points.length - 1 && age <= 0.2 && (!distant || autoStart === undefined)) {
      cents = Math.round(delta)
      measured = hz
    }
    // Do not draw unrelated notes along the edges of a locked string's history.
    if (distant) {
      previous = Infinity
      continue
    }
    const x = 300 - age * 60,
      y = 40 - Math.max(-50, Math.min(50, delta)) * 0.76
    path += (previous - frame <= rate * 0.08 ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2)
    previous = frame
  }
  return { path, cents, measured }
}
