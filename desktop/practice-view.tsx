import { useTransportSpace } from './timeline.ts'
import { saveDestination } from './library.tsx'
import { pitchWindow, plotLabels } from './practice-plot.ts'
import { useEffect, useState, useRef, useReducer, useMemo } from 'react'
import {
  assets,
  pick,
  getAudio,
  readAudio,
  saveAsset,
  type Asset,
} from './v2.ts'
import { note, target, limit, listenCeiling, goal } from './practice.ts'
import { notice } from './state.ts'
import { rigAudio } from './panel.tsx'
import {
  type Lesson,
  scale,
  rhythm,
  written,
  transcribe,
  restore,
  interval,
} from './practice-source.ts'
import { Tracker, analyse, median } from './practice-track.ts'
import { outputId, play, prepare } from './practice-audio.ts'

const error = (e: unknown) => (e instanceof Error ? e.message : String(e))
type Open = (lesson: Lesson) => void
function Tempo({
  value,
  set,
  label,
}: {
  value: number
  set: (n: number) => void
  label?: string
}) {
  return (
    <label>
      {label}{' '}
      <input
        key={value}
        type="number"
        aria-label={label ? label + ' BPM' : 'Tempo in BPM'}
        min={30}
        max={240}
        defaultValue={value}
        onBlur={(e) => {
          const n = limit(Math.round(+e.currentTarget.value || value), 30, 240)
          e.currentTarget.value = String(n)
          set(n)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
      />{' '}
      BPM
    </label>
  )
}
function Menu({ open, initial }: { open: Open; initial: Asset | null }) {
  const [items, list] = useState<Asset[]>([])
  const recent = items.filter((a) => a.kind === 'recording').slice(0, 3)
  const solos = items.filter(
    (a) => a.kind === 'exercise' && a.data?.skill === 'Solo',
  )
  const [message, say] = useState('')
  const [source, set] = useState<Asset | 'Solo' | 'Write' | null>(initial)
  const [bpm, tempo] = useState(limit(initial?.bpm || 50, 30, 240))
  const [busy, wait] = useState(false)
  const task = useRef<AbortController | null>(null)
  useEffect(() => {
    void assets()
      .then(list)
      .catch((e) => say(error(e)))
    return () => task.current?.abort()
  }, [])
  function choose(a: Asset) {
    if (a.kind === 'exercise') {
      try {
        open(restore(a.data, a.name))
      } catch (e) {
        say(error(e))
      }
    } else {
      set(a)
      tempo(limit(a.bpm || 50, 30, 240))
    }
  }
  async function browse(kind?: 'recording' | 'exercise') {
    try {
      const a = await pick(kind ? [kind] : ['recording', 'exercise'])
      if (a) choose(a)
    } catch (e) {
      say(error(e))
    }
  }
  async function extract(a: Asset) {
    const controller = (task.current = new AbortController())
    wait(true)
    say('')
    try {
      const pcm = await readAudio(
        a.id,
        a.tracks?.includes('dry') && !a.tracks.includes('mix')
          ? 'dry'
          : undefined,
      )
      controller.signal.throwIfAborted()
      const piece = await transcribe(pcm, bpm, a.name, controller.signal)
      if (!controller.signal.aborted)
        open({ piece, bpm, skill: 'Solo', recording: a.id })
    } catch (e) {
      if (!controller.signal.aborted) say(error(e))
    } finally {
      if (!controller.signal.aborted) wait(false)
    }
  }
  return (
    <>
      <div className="pvRow">
        <h1>Practice</h1>
        {source ? (
          <button
            onClick={() => {
              task.current?.abort()
              wait(false)
              set(null)
              say('')
            }}
          >
            ← Back
          </button>
        ) : (
          <button onClick={() => browse()}>Library</button>
        )}
      </div>
      {!source ? (
        <div className="pvMenu">
          <section>
            <small>Choose a skill</small>
            {(['Solo', 'Bend', 'Timing'] as const).map((s, i) => (
              <button
                key={s}
                onClick={() =>
                  i === 0
                    ? set('Solo')
                    : open(
                        i === 1
                          ? { piece: scale(60, false), skill: s, bpm: 60 }
                          : { piece: rhythm(1), skill: s, bpm: 90 },
                      )
                }
              >
                <span>
                  <b>{s}</b>
                  {
                    [
                      'Follow a melody across the strings.',
                      'Bend to a note, hold and return.',
                      'Place each attack on the beat.',
                    ][i]
                  }
                </span>
                <svg viewBox="0 0 180 60" aria-hidden="true">
                  {i === 2 ? (
                    Array.from({ length: 12 }, (_, j) => (
                      <path
                        key={j}
                        d={'M' + (j * 15 + 4) + ' 48v' + (j % 3 ? -20 : -40)}
                      />
                    ))
                  ) : (
                    <path
                      d={
                        i
                          ? 'M4 50H35C80 50 67 12 105 12H133Q155 12 176 50'
                          : 'M4 49H40V32H76V10H111V29H148V15H176'
                      }
                    />
                  )}
                </svg>
                ›
              </button>
            ))}
          </section>
          <section>
            <small>From your recordings</small>
            {recent.map((a) => (
              <button key={a.id} onClick={() => choose(a)}>
                {a.name} ›
              </button>
            ))}
            <button onClick={() => browse('recording')}>
              All recordings ›
            </button>
            <small>Exercises</small>
            <button onClick={() => browse('exercise')}>
              Browse saved exercises ›
            </button>
            <button onClick={() => set('Write')}>+ Write an exercise</button>
          </section>
        </div>
      ) : (
        <section className="pvForm">
          {source === 'Solo' ? (
            <>
              <h2>Choose a solo</h2>
              {solos.slice(0, 5).map((a) => (
                <button key={a.id} onClick={() => choose(a)}>
                  {a.name} ›
                </button>
              ))}
              <button onClick={() => set('Write')}>Write an exercise</button>
              <button onClick={() => browse()}>Choose from library</button>
            </>
          ) : source === 'Write' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const data = new FormData(e.currentTarget)
                try {
                  const piece = written(
                    String(data.get('title')).trim(),
                    String(data.get('notes')),
                  )
                  if (!piece.title) throw Error('Enter a name.')
                  open({ piece, bpm, skill: 'Solo' })
                } catch (e) {
                  say(error(e))
                }
              }}
            >
              <h2>Write an exercise</h2>
              <label>
                Name <input name="title" required maxLength={100} />
              </label>
              <label>
                Notes{' '}
                <textarea name="notes" rows={4} required spellCheck={false} />
              </label>
              <div>
                Separate notes with spaces. A3 lasts one beat. Use A3:2 for two
                beats or A3+1:2 for a half-step bend. Use +2 for a whole step.
              </div>
              <Tempo value={bpm} set={tempo} label="Source" />
              <button className="pvHot">Open exercise</button>
            </form>
          ) : (
            <>
              <h2>{source.name}</h2>
              <p>
                Confirm the original tempo. Targets are estimates from a single
                guitar line. Chords, bends and repeated notes can be misread.
              </p>
              <Tempo value={bpm} set={tempo} label="Source" />
              <button
                className="pvHot"
                disabled={busy}
                onClick={() => extract(source)}
              >
                {busy ? 'Finding notes…' : 'Extract notes'}
              </button>
            </>
          )}
        </section>
      )}
      {message && <div role="alert">{message}</div>}
    </>
  )
}
export function Practice({
  setup,
  initialExercise,
}: {
  setup: () => void
  initialExercise?: Asset
}) {
  const [lesson, open] = useState<Lesson | null>(null)
  const [selected, select] = useState<Asset | null>(null)
  const [version, reset] = useReducer((n) => n + 1, 0)
  useEffect(() => {
    if (!initialExercise) return
    try {
      change(restore(initialExercise.data, initialExercise.name))
    } catch (e) {
      change(null)
      notice(error(e))
    }
  }, [initialExercise])
  function change(l: Lesson | null) {
    select(null)
    open(l)
    reset()
  }
  return (
    <div className="pv">
      {lesson ? (
        <Player
          openRecording={(a) => {
            select(a)
            open(null)
          }}
          key={version}
          lesson={lesson}
          open={change}
          setup={setup}
        />
      ) : (
        <Menu initial={selected} open={change} />
      )}
    </div>
  )
}

function Player({
  lesson,
  open,
  setup,
  openRecording,
}: {
  openRecording: (a: Asset) => void
  lesson: Lesson
  open: (l: Lesson | null) => void
  setup: () => void
}) {
  const { piece, skill } = lesson
  const timing = skill === 'Timing',
    bend = skill === 'Bend'
  const [bpm, tempo] = useState(lesson.bpm)
  const [follow, setFollow] = useState(!timing)
  const [along, accompany] = useState(!!lesson.recording)
  const tracker = useMemo(
    () => new Tracker(lesson, bpm, follow),
    [lesson, bpm, follow],
  )
  const [message, say] = useState('')
  const [db, volume] = useState(-24)
  const [mute, toggle] = useState(false)
  const requested = useRef(db)
  requested.current = mute ? -60 : db
  const [mode, setMode] = useState<'idle' | 'pending' | 'listen' | 'run'>(
    'idle',
  )
  const active = mode !== 'idle'
  const session = useRef<{
    cancel: AbortController
    ctx?: AudioContext
    voice?: ReturnType<typeof play>
    output?: string
  } | null>(null)
  const [cursor, move] = useState<number | null>(null)
  const [, refresh] = useReducer((n) => n + 1, 0)
  const review = useRef<HTMLDialogElement>(null)
  const save = useRef<HTMLDialogElement>(null)
  const [saving, setSaving] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  useTransportSpace(() => void start(false))
  const [finished, setFinished] = useState(false)
  useEffect(() => {
    if ((finished || reviewing) && !review.current?.open)
      review.current?.showModal()
  }, [finished, reviewing])
  const beat = cursor ?? tracker.beat
  const gain = () =>
    Math.min(requested.current, listenCeiling(rigAudio().outputGain))
  function release() {
    const s = session.current
    session.current = null
    s?.cancel.abort()
    if (s?.voice) s.voice.stop()
    else if (s?.ctx) void s.ctx.close()
  }
  function stop() {
    release()
    setMode('idle')
    move(null)
    if (tracker.beat < tracker.from) tracker.beat = tracker.from
    refresh()
  }
  useEffect(() => {
    function lost() {
      if (session.current?.ctx) {
        stop()
        say('Output changed. Check Audio settings.')
      }
    }
    navigator.mediaDevices?.addEventListener('devicechange', lost)
    return () => {
      release()
      navigator.mediaDevices?.removeEventListener('devicechange', lost)
    }
  }, [])
  useEffect(() => {
    session.current?.voice?.volume(gain())
  }, [db, mute])
  async function start(listen: boolean) {
    if (active) {
      stop()
      return
    }
    if (!listen && (!getAudio().meters?.live || !rigAudio().input)) {
      setup()
      return
    }
    const cancel = new AbortController(),
      signal = cancel.signal
    const s: NonNullable<typeof session.current> = {
      cancel,
      output: rigAudio().output,
    }
    session.current = s
    setMode('pending')
    say('')
    const offset = tracker.done ? 0 : tracker.beat
    try {
      if (listen || !follow) {
        const id = await outputId(s.output || '')
        signal.throwIfAborted()
        const ctx = (s.ctx = new AudioContext())
        const lost = () => {
          if (!signal.aborted) {
            stop()
            say('Audio output unavailable.')
          }
        }
        ctx.addEventListener('error', lost)
        if (id) {
          const sink = ctx as AudioContext & {
            setSinkId: (id: string) => Promise<void>
            sinkId: string
          }
          await sink.setSinkId(id)
          if (sink.sinkId !== id) throw Error('Output mismatch.')
        }
        ctx.addEventListener('sinkchange', () => {
          if (id && (ctx as AudioContext & { sinkId: string }).sinkId !== id)
            lost()
        })
        await ctx.resume()
        const buffer =
          listen || along ? await prepare(ctx, lesson, bpm, signal) : undefined
        signal.throwIfAborted()
        s.voice = play(
          ctx,
          lesson,
          bpm,
          offset,
          gain(),
          buffer,
          !listen,
          listen || along,
        )
      }
      if (!listen) {
        const m = getAudio().meters
        if (!m?.live) throw Error('Connect your guitar in Audio settings.')
        tracker.start(
          m.frames,
          m.rate,
          s.voice && s.ctx ? s.voice.entry - s.ctx.currentTime : 0,
        )
      }
      setMode(listen ? 'listen' : 'run')
      let last = -1,
        lastUpdate = performance.now(),
        level = gain()
      function tick() {
        if (signal.aborted) return
        if (s.ctx && rigAudio().output !== s.output) {
          stop()
          say('Output changed.')
          return
        }
        if (gain() !== level) s.voice?.volume((level = gain()))
        if (listen) {
          const t =
            offset +
            (Math.max(0, s.ctx!.currentTime - s.voice!.entry) * bpm) / 60
          if (t >= piece.length) {
            stop()
            return
          }
          move(t)
        } else {
          const { meters: m, pitches } = getAudio()
          if (
            !m?.live ||
            m.rate !== tracker.rate ||
            m.frames < last ||
            performance.now() - lastUpdate > 1500
          ) {
            stop()
            say('Audio interrupted. Check your input.')
            return
          }
          if (last !== m.frames) {
            last = m.frames
            lastUpdate = performance.now()
          }
          let i = pitches.length
          while (i && pitches[i - 1].frame > tracker.frame) i--
          for (; i < pitches.length; i++) tracker.feed(pitches[i])
          tracker.clock(m.frames)
          if (tracker.done) {
            stop()
            setFinished(true)
            return
          }
          refresh()
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    } catch (e) {
      if (!signal.aborted) {
        stop()
        say(error(e))
      }
    }
  }
  function seek(t: number) {
    stop()
    tracker.seek(t)
    say('')
  }
  const first = piece.notes[0]
  const single = piece.notes.length === 1
  const minor = piece.notes[2]?.m - first.m === 3
  const heard = tracker.heard
  function replace(p: typeof piece) {
    open({ ...lesson, piece: p, bpm })
  }
  const current =
    cursor === null
      ? tracker.current
      : (piece.notes.findLast((n) => n.t <= beat) ?? first)
  const nextInterval =
    bend && single ? interval(60 + ((first.m + first.b) % 12), first.b) : null
  const nextNote =
    nextInterval?.notes[0] ?? piece.notes[(current.i + 1) % piece.notes.length]
  function chooseInterval() {
    review.current?.close()
    if (nextInterval) replace(nextInterval)
    else seek(nextNote.t)
  }
  const count = Math.ceil(tracker.from - beat) - 1
  const prompt =
    mode === 'pending'
      ? 'Preparing audio…'
      : mode === 'listen'
        ? 'Listening'
        : beat < tracker.from
          ? count > 0
            ? 'Count in · ' + Math.min(count, 3)
            : 'Get ready'
          : timing
            ? 'Play one attack per mark'
            : (mode === 'run' && tracker.waiting
                ? tracker.bendDestination === null
                  ? 'Waiting · '
                  : 'Waiting for ' + note(tracker.bendDestination) + ' · '
                : '') +
              goal(current) +
              (bend ? ' · Any string · Hold for two beats' : '')
  return (
    <>
      <div className="pvRow">
        <button onClick={() => open(null)}>← Practice</button>
        <h1>{skill}</h1>
        <span className="pvPush" />
        <button
          onClick={() => {
            stop()
            save.current?.showModal()
          }}
        >
          Save exercise
        </button>
        <button
          onClick={async () => {
            stop()
            try {
              const a = await pick(['exercise', 'recording'])
              if (a?.kind === 'exercise') open(restore(a.data, a.name))
              else if (a) openRecording(a)
            } catch (e) {
              say(error(e))
            }
          }}
        >
          Choose source
        </button>
      </div>
      <div className="pvRow">
        <div className="pvTitle">
          <small>
            {lesson.recording ? 'Recording' : 'Exercise'} · {lesson.bpm} BPM
          </small>
          <strong>{piece.title}</strong>
        </div>
        <fieldset disabled={active}>
          {bend && (
            <>
              <select
                aria-label="Root"
                value={first.m}
                onChange={(e) =>
                  replace(
                    single
                      ? interval(+e.target.value, first.b)
                      : scale(+e.target.value, minor),
                  )
                }
              >
                {Array.from({ length: 12 }, (_, i) => (
                  <option key={i} value={60 + i}>
                    {note(60 + i).slice(0, -1)}
                  </option>
                ))}
              </select>
              <select
                aria-label="Bend pattern"
                value={single ? first.b : minor ? 'minor' : 'major'}
                onChange={(e) => {
                  const v = e.target.value
                  replace(
                    +v ? interval(first.m, +v) : scale(first.m, v === 'minor'),
                  )
                }}
              >
                <option value="major">Major scale</option>
                <option value="minor">Minor scale</option>
                <option value="1">Half step</option>
                <option value="2">Whole step</option>
              </select>
            </>
          )}
          {timing ? (
            <select
              aria-label="Subdivision"
              value={piece.notes.length / 16}
              onChange={(e) => replace(rhythm(+e.target.value))}
            >
              <option value="1">Quarter notes</option>
              <option value="2">Eighth notes</option>
              <option value="3">Triplets</option>
            </select>
          ) : (
            <>
              <button aria-pressed={follow} onClick={() => setFollow(true)}>
                Follow Me
              </button>
              <button aria-pressed={!follow} onClick={() => setFollow(false)}>
                Tempo
              </button>
            </>
          )}
          <Tempo value={bpm} set={tempo} />
        </fieldset>
      </div>
      <div className="pvChart">
        <div className="pvRow">
          <strong>{prompt}</strong>
          <span className="pvPush" />
          {mode === 'run' && !timing && heard !== null && (
            <span>
              Heard {note(Math.round(heard))} ·{' '}
              {Math.round((heard - Math.round(heard)) * 100)}¢
            </span>
          )}
          {piece.firstBar === 77 &&
            current.string + ' · fret ' + current.f + ' · '}
          {'Bar ' + (piece.firstBar + Math.floor(Math.max(0, beat) / 4))}
        </div>
        <Plot t={tracker} beat={beat} seek={seek} listen={mode === 'listen'} />
        <input
          type="range"
          aria-label="Exercise position"
          style={
            {
              '--v': (Math.max(0, beat) / piece.length) * 100 + '%',
            } as React.CSSProperties
          }
          min={0}
          max={piece.length}
          step=".01"
          value={Math.max(0, beat)}
          onChange={(e) => seek(+e.target.value)}
        />
      </div>
      <div role="status">
        {message ||
          (!follow
            ? 'Three counts and one preparation beat. Timing is relative to your own attacks.'
            : 'Play a single note at a time. Drag the chart to return to any point.')}
      </div>
      <div className="pvRow">
        <button
          aria-keyshortcuts="Space"
          title="Start / pause (Space)"
          className="pvHot"
          onClick={() => start(false)}
        >
          {active
            ? mode === 'pending'
              ? 'Cancel'
              : 'Pause'
            : beat > 0 && !tracker.done
              ? 'Resume'
              : 'Start'}
        </button>
        <button onClick={() => seek(0)} aria-label="Rewind">
          ↤
        </button>
        <button
          disabled={active && mode !== 'listen'}
          onClick={() => start(true)}
        >
          {mode === 'listen' ? 'Stop preview' : 'Listen'}
        </button>
        <button aria-pressed={mute} onClick={() => toggle(!mute)}>
          {mute ? 'Unmute' : 'Mute'}
        </button>
        <input
          type="range"
          aria-label="Listen and click volume"
          aria-valuetext={gain() <= -60 ? 'Muted' : gain() + ' dB'}
          style={
            { '--v': ((gain() + 60) / 48) * 100 + '%' } as React.CSSProperties
          }
          min={-60}
          max={-12}
          value={gain()}
          onChange={(e) => {
            volume(+e.target.value)
            toggle(false)
          }}
        />
        <span className="pvLevel">
          {gain() <= -60 ? '−∞' : Number(gain().toFixed(1))} dB
        </span>
        {!follow && (
          <label>
            <input
              disabled={active}
              type="checkbox"
              checked={along}
              onChange={(e) => accompany(e.target.checked)}
            />{' '}
            Play along
          </label>
        )}
        <span className="pvPush" />
        {bend && <button onClick={chooseInterval}>Next interval</button>}
        <button
          onClick={() => {
            stop()
            setReviewing(true)
          }}
        >
          Review
        </button>
      </div>
      <dialog
        ref={review}
        className="pvReview"
        aria-labelledby="pvSummaryTitle"
        aria-describedby={finished ? 'pvFeedback' : undefined}
        onClose={() => {
          setReviewing(false)
          setFinished(false)
        }}
      >
        <button onClick={() => review.current?.close()}>Close</button>
        <small>
          {skill} · {bpm} BPM
        </small>
        <h2 id="pvSummaryTitle">{finished ? 'Exercise finished' : 'Review'}</h2>
        {finished && (
          <>
            <p id="pvFeedback">{feedback(tracker)}</p>
            <div className="pvRow">
              <button
                className="pvHot"
                onClick={() => {
                  review.current?.close()
                  void start(false)
                }}
              >
                Try again
              </button>
              {bend && (
                <button onClick={chooseInterval}>
                  Next interval · {note(nextNote.m)} →{' '}
                  {note(nextNote.m + nextNote.b)}
                </button>
              )}
              <button
                aria-expanded={reviewing}
                aria-controls="pvDetails"
                onClick={() => setReviewing((v) => !v)}
              >
                {reviewing ? 'Hide details' : 'Review'}
              </button>
            </div>
          </>
        )}
        <div id="pvDetails">{reviewing && <Review t={tracker} />}</div>
      </dialog>
      <dialog ref={save}>
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            const name = String(
              new FormData(e.currentTarget).get('name'),
            ).trim()
            if (!name || saving) return
            setSaving(true)
            try {
              const folder = await saveDestination('exercise')
              if (folder === null) return
              await saveAsset({
                kind: 'exercise',
                folder,
                name,
                bpm: lesson.bpm,
                data: lesson,
              })
              say('Saved to Exercises.')
            } catch (err) {
              say(error(err))
            } finally {
              setSaving(false)
              save.current?.close()
            }
          }}
        >
          <label>
            Exercise name{' '}
            <input
              required
              pattern=".*\S.*"
              maxLength={100}
              name="name"
              defaultValue={piece.title}
            />
          </label>
          <button disabled={saving}>Save</button>
          <button type="button" onClick={() => save.current?.close()}>
            Cancel
          </button>
        </form>
      </dialog>
    </>
  )
}
// Follow Me and dragging can jump across a beat between renders.
function usePitchWindow(t: Tracker, beat: number, span: number) {
  const goal = pitchWindow(t.notes, beat, span)
  const [view, setView] = useState(goal)
  const current = useRef(view)
  const destination = useRef(goal)
  const frame = useRef<number | null>(null)
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      frame.current = null
    },
    [],
  )
  useEffect(() => {
    destination.current = goal
    if (frame.current !== null) return
    let last = performance.now()
    function tick(now: number) {
      const v = current.current,
        goal = destination.current
      const k = 1 - Math.exp(-limit(now - last, 1, 40) / 75)
      last = now
      const settled =
        Math.abs(v.mid - goal.mid) + Math.abs(v.range - goal.range) < 0.005
      current.current = settled
        ? goal
        : {
            mid: v.mid + (goal.mid - v.mid) * k,
            range: v.range + (goal.range - v.range) * k,
          }
      setView(current.current)
      frame.current = settled ? null : requestAnimationFrame(tick)
    }
    frame.current = requestAnimationFrame(tick)
  }, [goal.mid, goal.range])
  return view
}

function Plot({
  t,
  beat,
  seek,
  listen,
}: {
  t: Tracker
  beat: number
  seek: (n: number) => void
  listen: boolean
}) {
  const drag = useRef<{ x: number; start: number } | null>(null)
  const timing = t.lesson.skill === 'Timing'
  const span = t.lesson.piece.firstBar === 1 ? 8 : 4
  const visible = t.notes.filter(
    (n) => n.t + n.d >= beat - span / 2 && n.t <= beat + span / 2,
  )
  const chart = useRef<SVGSVGElement>(null)
  const [{ width, height }, size] = useState({ width: 1000, height: 300 })
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width && height) size({ width, height })
    })
    observer.observe(chart.current!)
    return () => observer.disconnect()
  }, [])
  const { mid, range } = usePitchWindow(t, beat, span)
  const x = (b: number) => width * (0.5 + (b - beat) / span)
  const scale = Math.min(42, Math.max(1, height - 100) / range)
  const y = (m: number) => height / 2 - 8 - (m - mid) * scale
  const labels = timing ? [] : plotLabels(visible, x, y, height)
  return (
    <svg
      ref={chart}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="Exercise targets and measured input"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { start: beat, x: e.clientX }
      }}
      onPointerMove={(e) => {
        if (drag.current)
          seek(
            drag.current.start +
              ((drag.current.x - e.clientX) * span) /
                e.currentTarget.clientWidth,
          )
      }}
      onLostPointerCapture={() => (drag.current = null)}
    >
      {Array.from(
        { length: span + 1 },
        (_, i) => Math.ceil(beat - span / 2) + i,
      ).map((b) => (
        <g key={b}>
          <path className="pvGrid" d={`M${x(b)} 6V${height - 26}`} />
          {b >= 0 && x(b) >= 6 && x(b) <= width - 6 && (
            <text x={x(b)} y={height - 6} textAnchor="middle">
              {(b % 4) + 1}
            </text>
          )}
        </g>
      ))}
      {visible.map((n) => {
        const samples = t.results[n.i].samples
        const offset = t.results[n.i].attack
        const path = Array.from(
          { length: 51 },
          (_, j) =>
            (j ? 'L' : 'M') +
            (x(n.t + (n.d * j) / 50) +
              (1 - j / 25) * Math.min(5, ((width * n.d) / span) * 0.15)) +
            ' ' +
            y(target(n, j / 50)),
        ).join('')
        return (
          <g key={n.i}>
            {timing ? (
              <>
                <path
                  className="pvTarget"
                  d={`M${x(n.t)} ${height * 0.22}V${height * 0.74}`}
                />
                {!listen && offset !== null && (
                  <circle
                    cx={x(n.t + (offset * t.bpm) / 60000)}
                    cy={height * 0.48}
                    r={9}
                  />
                )}
              </>
            ) : (
              <>
                <path className="pvTarget" d={path} />
                {!listen &&
                  [true, false].map((ok) => (
                    <path
                      key={String(ok)}
                      className={ok ? 'pvHit' : 'pvMiss'}
                      d={samples
                        .map((s, i) => {
                          const prev = samples[i - 1]
                          return s.m === null || s.hit !== ok
                            ? ''
                            : (prev?.m != null &&
                              prev.hit === ok &&
                              s.at - prev.at < 0.04
                                ? 'L'
                                : 'M') +
                                x(s.beat) +
                                ' ' +
                                y(s.m) +
                                'h.2'
                        })
                        .join('')}
                    />
                  ))}
              </>
            )}
          </g>
        )
      })}
      <path className="pvNow" d={`M${width / 2} 4V${height - 25}`} />
      {labels
        .filter((l) => l.x >= 0 && l.x <= width - 34)
        .map((l, i) => (
          <text
            className="pvNote"
            key={i}
            x={l.x + 4}
            y={l.y}
            dominantBaseline="central"
          >
            {note(l.m)}
          </text>
        ))}
    </svg>
  )
}
// Summarise only measured events. A note gets one median regardless of
// its duration, so long sustained notes do not outweigh short ones.
export function feedback(t: Tracker): string {
  if (t.lesson.skill === 'Timing') {
    const deviations: number[] = []
    let attacks = 0
    for (let i = 0; i < t.notes.length;) {
      let end = i + 1
      while (
        end < t.notes.length &&
        Math.floor(t.notes[end].t / 8) === Math.floor(t.notes[i].t / 8)
      )
        end++
      for (const v of t.offsets(i, end))
        if (v !== null) deviations.push(Math.abs(v))
      i = end
    }
    for (const r of t.results) if (r.attack !== null) attacks++
    if (!attacks)
      return 'No attacks matched the beat grid. Check your input and pick once on each mark.'
    const spread = median(deviations)
    const coverage =
      'Attacks matched on ' + attacks + ' of ' + t.notes.length + ' marks.'
    if (spread === null)
      return (
        coverage + ' Timing needs at least three attacks in the same two bars.'
      )
    return (
      coverage +
      ' Median deviation from your own pulse was ' +
      Math.round(spread) +
      ' ms across ' +
      deviations.length +
      ' measured attacks.'
    )
  }

  const errors: number[] = []
  let held = 0,
    returned = 0,
    longest = 0,
    measured = 0
  for (const n of t.notes) {
    const samples = t.results[n.i].samples
    let run = 0,
      last = -Infinity
    const deltas: number[] = []
    for (const s of samples) {
      if (s.m === null) {
        last = -Infinity
        continue
      }
      run = s.at - last < 0.016 ? run + 1 : 1
      last = s.at
      if (run >= 3) deltas.push(Math.abs(s.m - target(n, (s.beat - n.t) / n.d)))
    }
    const error = median(deltas)
    if (error === null) continue
    measured++
    if (t.lesson.skill === 'Solo') errors.push(error)
    else {
      const a = analyse(samples, n.m, n.b)
      if (a.hold >= 0.0299) {
        held++
        longest = Math.max(longest, a.hold)
      }
      if (a.returned) returned++
    }
  }
  if (!measured)
    return 'No stable pitch detected. Check your input and play one clear note at a time.'
  const coverage =
    'Pitch measured on ' +
    measured +
    ' of ' +
    t.notes.length +
    (t.notes.length === 1 ? ' note.' : ' notes.')
  if (t.lesson.skill === 'Bend') {
    if (!held)
      return (
        coverage +
        ' No steady hold detected within 15 cents of the target. Aim for the upper note before releasing.'
      )
    const release =
      returned === 0
        ? 'No return detected after a hold.'
        : held === 1
          ? 'Return detected.'
          : 'Return detected on ' + returned + ' of ' + held + ' held bends.'
    return (
      coverage +
      ' Your longest hold within 15 cents of the target lasted ' +
      longest.toFixed(2) +
      ' s. ' +
      release
    )
  }
  const cents = Math.round(median(errors)! * 100)
  return (
    coverage +
    ' Median distance from the target was ' +
    cents +
    (cents === 1 ? ' cent.' : ' cents.')
  )
}

function Review({ t }: { t: Tracker }) {
  const timing = t.lesson.skill === 'Timing'
  const sections = new Map<number, number[]>()
  for (const n of t.notes) {
    const section = Math.floor(n.t / 8)
    if (!sections.has(section)) sections.set(section, [])
    sections.get(section)!.push(n.i)
  }
  const cents = (m: number | null) =>
    m === null ? '—' : Math.round(m * 100) + '¢'
  return (
    <>
      <p>
        {timing
          ? 'Each attack is compared with the median offset in its section. At least three attacks are needed.'
          : 'Pitch differences are in cents. A dash means there is insufficient evidence.'}
      </p>
      {[...sections].map(([section, indices]) => {
        const offsets = t.offsets(indices[0], indices.at(-1)! + 1)
        return (
          <section key={section}>
            <h3>
              Bars {t.lesson.piece.firstBar + section * 2}–
              {t.lesson.piece.firstBar + section * 2 + 1}
            </h3>
            {indices.map((i, j) => {
              const n = t.notes[i],
                r = t.results[i]
              const a = analyse(r.samples, n.m, n.b)
              return (
                <p key={i}>
                  <b>{timing ? 'Beat ' + (n.t + 1).toFixed(2) : goal(n)}</b> ·{' '}
                  {timing
                    ? r.attack === null
                      ? 'No attack'
                      : offsets[j] === null
                        ? 'Attack detected'
                        : Math.round(offsets[j]!) + ' ms relative'
                    : n.b
                      ? 'Start ' +
                        cents(a.start === null ? null : a.start - n.m) +
                        ' · Peak vs target ' +
                        cents(a.peak === null ? null : a.peak - n.b) +
                        ' · Hold ±15¢ ' +
                        (a.hold >= 0.0299 ? a.hold.toFixed(2) + ' s' : '—') +
                        ' · Return ' +
                        (a.returned ? 'detected' : '—')
                      : 'Median ' +
                        cents(a.centre === null ? null : a.centre - n.m)}
                </p>
              )
            })}
          </section>
        )
      })}
    </>
  )
}
