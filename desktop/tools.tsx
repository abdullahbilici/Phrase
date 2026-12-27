import { useState } from 'react'
import { useAudio } from './v2.ts'
import { RhythmBar } from './jam.tsx'
import {
  degreeName,
  chords,
  fingering,
  frequency,
  intervals,
  notes,
  pitchName,
  scales,
  tunings,
  tuningTrace,
  detectString,
} from './tools-music.ts'

const pages = [
  ['Chords', 'Compare fingerings', 'M4 5H20M4 12H20M4 19H20M7 3V21M17 3V21M5 9H9M15 15H19'],
  ['Scales', 'Explore intervals', 'M3 20V16M9 20V12M15 20V8M21 20V4'],
  ['Fretboard', 'Locate notes', 'M2 7H22V17H2ZM8 7V17M14 7V17M19 7V17'],
  ['Tuner', 'Check each string', 'M3 18a10 10 0 1 1 18 0M12 16l4-9M6 14h1m10 0h1M12 5v2'],
]
const positions = [0, 1, 5, 8, 12]
const references = [432, 438, 440, 442, 444]
const frets = Array.from({ length: 17 }, (_, i) => i)

function choice(label: string, items: string[], value: number, change: (index: number) => void) {
  return (
    <label className="tp-choice">
      <span>{label}</span>
      <select aria-label={label} value={value} onChange={(event) => change(Number(event.target.value))}>
        {items.map((name, i) => (
          <option key={i} value={i}>
            {name}
          </option>
        ))}
      </select>
    </label>
  )
}

function Diagram({ grip, open, root }: { grip: number[]; open: number[]; root: number }) {
  const first = Math.max(1, Math.min(...grip.filter((f) => f > 0), 13))
  return (
    <svg viewBox="0 0 232 236" aria-hidden="true">
      {grip.map((f, i) => {
        const x = 36 + i * 32,
          note = (open[i] + f) % 12
        return (
          <g key={i}>
            <path d={`M${x} 38v160 M36 ${38 + i * 32}h160`} stroke="currentColor" opacity=".32" />
            <text x={x} y="21">
              {f < 0 ? '×' : f === 0 ? '○' : f}
            </text>
            <g fill={note === root ? 'var(--a)' : 'currentColor'}>
              {f > 0 && <circle cx={x} cy={54 + (f - first) * 32} r="10" />}
              {f >= 0 && (
                <text x={x} y="224">
                  {degreeName(root, (note - root + 12) % 12)}
                </text>
              )}
            </g>
          </g>
        )
      })}
      <text x="13" y="59">
        {first}
      </text>
    </svg>
  )
}

function Tuner({ open, reference }: { open: number[]; reference: number }) {
  const { meters, pitches } = useAudio()
  const [locked, lock] = useState<number | null>(null)
  const now = meters?.frames ?? 0
  const rate = meters?.live ? meters.rate : 0
  const auto = locked === null ? detectString(pitches, now, rate, open, reference) : null
  const string = locked ?? auto?.string ?? null
  const midi = string === null ? null : open[string]
  const target = midi === null ? null : frequency(midi, reference)
  const { path, cents, measured } = tuningTrace(pitches, now, rate, target, auto?.start)
  const tuned = cents !== null && Math.abs(cents) <= 3
  const color = tuned ? 'var(--tp-mint)' : 'var(--a)'
  return (
    <>
      <div className="tp-meter">
        <strong>{midi === null ? '—' : pitchName(midi)}</strong>
        <span style={{ color: measured === null ? undefined : color }}>
          {cents === null
            ? '— ct'
            : (cents > 0 ? '+' : '') + cents + ' ct ' + (tuned ? '✓' : cents > 0 ? '↓' : '↑')}
        </span>
        <svg viewBox="0 0 220 60" aria-label="Tuning deviation, ±50 cents">
          {Array.from({ length: 21 }, (_, i) => (
            <path
              key={i}
              d={`M${10 + i * 10} 40v-${i === 10 ? 30 : i % 5 ? 8 : 16}`}
              stroke="currentColor"
              opacity={i === 10 ? 1 : 0.4}
            />
          ))}
          {cents !== null && (
            <circle cx={110 + 2 * Math.max(-50, Math.min(50, cents))} cy="24" r="6" fill={color} />
          )}
        </svg>
        <svg
          viewBox="0 0 300 80"
          preserveAspectRatio="none"
          aria-label="Five-second tuning history, ±50 cents"
        >
          <path d="M0 40H300" stroke="var(--line)" />
          <path d={path} fill="none" stroke="var(--tp-mint)" strokeWidth="2" />
        </svg>
      </div>
      <div className="tp-row tp-muted">
        <span>{target === null ? 'Auto' : 'Target ' + target.toFixed(2) + ' Hz'}</span>
        <span>
          {!meters?.live
            ? 'Audio off'
            : measured === null || midi === null || target === null
              ? 'Play one string'
              : measured.toFixed(2) +
                ' Hz · ' +
                pitchName(Math.round(midi + 12 * Math.log2(measured / target)))}
        </span>
        <span className="tp-end">Stability · 5 s · ±50 ct</span>
      </div>
      <div className="tp-row tp-foot tp-strings">
        <button aria-pressed={locked === null} onClick={() => lock(null)}>
          Auto
        </button>
        {open.map((m, i) => (
          <button
            key={i}
            title={'Lock string ' + (6 - i)}
            aria-pressed={locked === i}
            data-active={i === string}
            onClick={() => lock(i)}
          >
            {pitchName(m)}
          </button>
        ))}
        <span className="tp-end">
          {locked === null ? 'Select a string to lock' : 'Locked · ' + pitchName(open[locked])}
        </span>
      </div>
    </>
  )
}

export function Tools() {
  const [page, setPage] = useState(0)
  const [root, setRoot] = useState(9)
  const [tuning, setTuning] = useState(0)
  const [chord, setChord] = useState(0)
  const [scale, setScale] = useState(0)
  const [shape, setShape] = useState(0)
  const [position, setPosition] = useState(0)
  const [degrees, setDegrees] = useState(false)
  const [overlay, setOverlay] = useState(true)
  const [picked, pick] = useState<number | null>(null)
  const [reference, setReference] = useState(2)
  const { open } = tunings[tuning]
  const grip = fingering(tuning, root, chord, shape)
  const { steps } = scales[scale]
  const start = positions[position]
  function fretName(midi: number, octave = false) {
    const d = (midi - root) % 12
    return degreeName(midi - d, d, octave)
  }
  const selectedString = picked === null ? 0 : Math.floor(picked / 17)
  return (
    <div id="toolsPage">
      <div className="tp-nav">
        {pages.map(([name, hint, path], i) => (
          <button key={name} aria-pressed={i === page} onClick={() => setPage(i)}>
            <svg viewBox="0 0 24 24">
              <path d={path} />
            </svg>
            <span>
              {name}
              <small>{hint}</small>
            </span>
          </button>
        ))}
      </div>
      <div className="tp-bench">
        <div className="tp-row tp-head" data-neck={page === 2}>
          {page === 3 ? (
            <b>Tuner</b>
          ) : (
            choice('Root note', notes, root, (n) => {
              setRoot(n)
              pick(null)
            })
          )}
          {(page === 1 || page === 2) &&
            choice(
              'Scale',
              scales.map((s) => s.name),
              scale,
              setScale,
            )}
          {(page === 0 || (page === 2 && overlay)) &&
            choice('Chord', chords, chord, (n) => {
              setChord(n)
              setOverlay(true)
              pick(null)
            })}
          {page === 3 &&
            choice(
              'A4 reference',
              references.map((r) => r + ' Hz'),
              reference,
              setReference,
            )}
          <div className="tp-end tp-muted">
            {choice(
              'Tuning',
              tunings.map((t) => t.name),
              tuning,
              (n) => {
                setTuning(n)
                pick(null)
              },
            )}
          </div>
        </div>
        {page === 0 && (
          <div className="tp-shapes">
            {[0, 1, 2].map((i) => {
              const fingers = fingering(tuning, root, chord, i)
              return (
                <button
                  key={i}
                  aria-label={`Shape ${i + 1}, ${fingers.map((f) => (f < 0 ? 'muted' : f)).join(', ')}`}
                  aria-pressed={shape === i}
                  onClick={() => setShape(i)}
                >
                  Shape {i + 1}
                  <Diagram grip={fingers} open={open} root={root} />
                </button>
              )
            })}
          </div>
        )}
        {page === 1 && (
          <div className="tp-degrees">
            {steps.map((d) => (
              <div key={d}>
                {degreeName(root, d)}
                <small>{intervals[d]}</small>
              </div>
            ))}
          </div>
        )}
        {page < 2 && (
          <div className="tp-row">
            <span className="tp-muted">
              {page === 0 ? 'Orange marks the root　·　× muted　○ open' : 'Intervals below each note'}
            </span>
            <button
              className="tp-end tp-action"
              onClick={() => {
                setOverlay(page === 0)
                setPage(2)
                setPosition(0)
                pick(null)
              }}
            >
              Show {page === 0 ? 'shape ' + (shape + 1) : 'scale'} on fretboard ›
            </button>
          </div>
        )}
        {page === 2 && (
          <>
            <div className="tp-neck">
              {frets.map((f) => (
                <small key={f}>{f}</small>
              ))}
              {open.flatMap((_, row) =>
                frets.map((f) => {
                  const s = 5 - row,
                    midi = open[s] + f,
                    id = s * 17 + f,
                    d = (midi - root) % 12
                  const active = overlay && grip[s] === f
                  const inside = !start || (f >= start && f < start + 5)
                  const kind = active ? 'grip' : inside && steps.includes(d) ? 'scale' : 'ghost'
                  const label = `${fretName(midi, true)} · String ${row + 1} / Fret ${f}`
                  return (
                    <div key={label}>
                      <button
                        title={label}
                        aria-label={label}
                        aria-pressed={picked === id}
                        data-kind={kind}
                        data-root={d === 0}
                        onClick={() => pick(id === picked ? null : id)}
                      >
                        {degrees ? intervals[d] : fretName(midi)}
                      </button>
                    </div>
                  )
                }),
              )}
            </div>
            <div className="tp-row tp-foot">
              {['Notes', 'Intervals'].map((label, i) => (
                <button key={label} aria-pressed={degrees === !!i} onClick={() => setDegrees(!!i)}>
                  {label}
                </button>
              ))}
              {choice(
                'Scale position',
                positions.map((n) => (n ? `Frets ${n}–${n + 4}` : 'All frets')),
                position,
                setPosition,
              )}
              <button
                aria-pressed={overlay}
                onClick={() => {
                  setOverlay(!overlay)
                  pick(null)
                }}
              >
                {overlay ? '●' : '○'} Chord
              </button>
              {overlay && (
                <button
                  onClick={() => {
                    setShape((shape + 1) % 3)
                    pick(null)
                  }}
                >
                  Shape {shape + 1} ›
                </button>
              )}
              <span className="tp-end">
                {picked !== null
                  ? `${fretName(open[selectedString] + (picked % 17), true)} · String ${6 - selectedString} / Fret ${picked % 17}`
                  : overlay
                    ? grip.map((f) => (f < 0 ? '×' : f)).join('　')
                    : '● Scale'}
              </span>
            </div>
          </>
        )}
        {page === 3 && <Tuner open={open} reference={references[reference]} />}
      </div>
      <RhythmBar />
    </div>
  )
}
