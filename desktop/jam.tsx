import { useTransportSpace, useTimeline } from './timeline.ts'
import { Icon, type IconName } from './control-icon.tsx'
import { LoopEditor } from './loop-editor.tsx'
import { readAudio, type Audio } from './v2.ts'
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
} from 'react'
import { d, scene, library, choose, notice } from './state.ts'
import { getAudio, useAudio, pick, openAudio, transport } from './v2.ts'
import { Bloom, Pitch, Wave } from './jam-visual.tsx'
import {
  clock,
  draftTimeline,
  draftOffset,
  jamAction,
  type JamTarget,
} from './jam-model.ts'
import {
  useDraft,
  capture,
  loadDraft,
  disconnectDraft,
  leaveJam,
  seekDraft,
  saveDraft,
  discardDraft,
  renameDraft,
} from './jam-draft.ts'

function Control({
  name,
  label,
  run,
  pressed,
  disabled,
  disabledReason,
  disc,
}: {
  name: IconName
  label: string
  run: () => void
  pressed?: boolean
  disabled?: boolean
  disabledReason?: string
  disc?: boolean
}) {
  return (
    <button
      className={disc ? 'jam-disc' : 'jam-icon'}
      title={disabledReason ?? label}
      aria-description={disabledReason}
      aria-label={label}
      disabled={disabled}
      aria-pressed={pressed}
      onClick={run}
    >
      <Icon name={name} />
    </button>
  )
}

function connected() {
  const { options, meters } = getAudio()
  if (options?.output && meters?.live) return true
  openAudio()
  return false
}
function send(action: string, fields: Record<string, unknown> = {}) {
  if (connected()) void transport({ action, ...fields }).catch(notice)
}
const config = (fields: Record<string, unknown>) => send('config', fields)
const loop = (command: string) => send('loop', { command })

function Volume({
  field,
  label,
}: {
  field: 'volume' | 'clickVolume' | 'loopVolume'
  label: string
}) {
  const value = Math.round(useAudio().transport[field] * 100)
  const [pending, setPending] = useState<number | null>(null)
  return (
    <label className="jam-volume">
      {label}
      <input
        type="range"
        aria-label={field === 'volume' ? 'Backing volume' : label}
        value={pending ?? value}
        onChange={(e) => {
          const v = +e.target.value
          if (e.target.matches(':active')) setPending(v)
          config({ [field]: v / 100 })
        }}
        onBlur={() => setPending(null)}
        onPointerUp={() => setPending(null)}
        onPointerCancel={() => setPending(null)}
      />
      <output>{pending ?? value}%</output>
    </label>
  )
}

function Settings({
  title,
  children,
  close,
}: {
  title: string
  children: ReactNode
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog
      className="jam-dialog"
      ref={dialog}
      aria-label={title}
      onClose={close}
    >
      <div>
        <b>{title}</b>
        <Control
          name="close"
          label="Close"
          run={() => dialog.current?.close()}
        />
      </div>
      {children}
    </dialog>
  )
}

let shortcut: JamTarget = 'record'
export function focusLooper() {
  shortcut = 'looper'
}
function toggleClick() {
  shortcut = 'metronome'
  config({ click: !getAudio().transport.click })
}
function toggleRecord() {
  shortcut = 'record'
  capture()
}
function Metronome({ jam = false }: { jam?: boolean }) {
  const { bpm, beats, beat, click, loopState } = useAudio().transport
  const locked = loopState === 'counting' || loopState === 'recording'
  const [open, setOpen] = useState(false)
  const lastTap = useRef<number | null>(null)
  function tap() {
    if (!connected()) return
    const now = performance.now(),
      last = lastTap.current
    lastTap.current = now
    if (last !== null && now - last <= 2000)
      config({ bpm: Math.min(220, Math.round(60000 / (now - last))) })
  }
  return (
    <div className="jam-metro">
      <b>Metronome</b>
      <Control
        disc
        name={click ? 'pause' : 'play'}
        label="Toggle metronome"
        pressed={click}
        run={jam ? toggleClick : () => config({ click: !click })}
      />
      <button
        title="Metronome settings"
        disabled={locked}
        aria-haspopup="dialog"
        onClick={() => connected() && setOpen(true)}
      >
        {bpm} BPM
        <Icon name="down" size={14} />
      </button>
      <span className="jam-beats" aria-label={beats + ' beats per bar'}>
        {Array.from({ length: beats }, (_, i) => (
          <i key={i} className={click && beat === i ? 'jam-lit' : ''} />
        ))}
      </span>
      <button
        className="jam-chip"
        title="Tap tempo"
        disabled={locked}
        onClick={tap}
      >
        Tap
      </button>
      {open && (
        <Settings title="Metronome" close={() => setOpen(false)}>
          <div>
            <Control
              name="minus"
              label="Slower"
              disabled={locked || bpm <= 30}
              run={() => config({ bpm: bpm - 1 })}
            />
            <strong>{bpm} BPM</strong>
            <Control
              name="plus"
              label="Faster"
              disabled={locked || bpm >= 220}
              run={() => config({ bpm: bpm + 1 })}
            />
          </div>
          <input
            aria-label="Tempo"
            disabled={locked}
            type="range"
            min={30}
            max={220}
            value={bpm}
            onChange={(e) => config({ bpm: +e.target.value })}
          />
          <small>TIME SIGNATURE</small>
          <div>
            {[3, 4, 5, 6].map((n) => (
              <button
                key={n}
                className="jam-chip"
                disabled={locked}
                aria-pressed={n === beats}
                onClick={() => config({ beats: n })}
              >
                {n}/4
              </button>
            ))}
          </div>
          <Volume field="clickVolume" label="Click volume" />
        </Settings>
      )}
    </div>
  )
}

const loopActions = {
  counting: ['stop', 'Cancel', 'stop'],
  empty: ['record', 'Record loop', 'record'],
  recording: ['stop', 'Finish', 'play'],
  playing: ['plus', 'Overdub', 'overdub'],
  overdub: ['stop', 'Finish layer', 'play'],
  stopped: ['play', 'Resume', 'play'],
} as const
function Looper() {
  const {
    loopState,
    loopSeconds,
    loopPosition = 0,
    loopCountdown,
    loopBars,
    beats,
    bpm,
    recording,
    recordError,
  } = useAudio().transport
  const [scrub, seek] = useState<number | null>(null)
  const [bars, setBars] = useState(0)
  const [saving, save] = useState(false)
  const counting = loopState === 'counting'
  const capturing =
    counting || loopState === 'recording' || loopState === 'overdub'
  const maxBars = Math.min(32, Math.floor((120 * bpm) / (60 * beats)))
  async function load() {
    if (!connected()) return
    const item = await pick(['loop'])
    if (!item) return
    if (
      getAudio().transport.loopState !== 'empty' &&
      !window.confirm(
        'Replace the current loop? Any unsaved layers will be lost.',
      )
    )
      return
    await transport({ action: 'loop', command: 'load', id: item.id })
  }
  const [open, setOpen] = useState(false)
  const [icon, text, command] = loopActions[loopState]
  const playing = loopState === 'playing' || loopState === 'overdub'
  return (
    <div className="jam-loop" onClickCapture={focusLooper}>
      <b>Looper</b>
      {saving && <LoopEditor initial="Live loop" close={() => save(false)} />}
      <button
        className="jam-chip"
        data-active={capturing}
        disabled={command === 'record' && bars > maxBars}
        onClick={() =>
          command === 'record' && bars
            ? send('loop', { command, bars })
            : loop(command)
        }
      >
        <Icon name={icon} size={16} />
        {counting
          ? 'Cancel · ' + loopCountdown
          : command === 'record' && bars
            ? 'Record · ' + bars + ' bars'
            : text}
      </button>
      <span
        className="jam-clock loop-clock"
        title={'Loop duration · ' + clock(loopSeconds)}
      >
        {clock(
          (capturing && loopState !== 'overdub') || !loopSeconds
            ? loopSeconds
            : (scrub ?? loopPosition),
        )}
        {loopSeconds > 0 && (
          <input
            type="range"
            aria-label="Loop position"
            onFocus={focusLooper}
            min={0}
            max={loopSeconds}
            step=".001"
            disabled={capturing}
            value={scrub ?? loopPosition}
            style={
              {
                '--v': (100 * (scrub ?? loopPosition)) / loopSeconds + '%',
              } as React.CSSProperties
            }
            onChange={(e) => {
              const seconds = +e.target.value
              if (e.target.matches(':active')) seek(seconds)
              else send('loop', { command: 'seek', seconds })
            }}
            onPointerUp={(e) => {
              send('loop', { command: 'seek', seconds: +e.currentTarget.value })
              seek(null)
            }}
            onPointerCancel={() => seek(null)}
            onBlur={() => seek(null)}
          />
        )}
      </span>
      {!capturing && (
        <Control
          name="folder"
          label="Open loop"
          disabled={recording || !!recordError}
          run={() => void load().catch(notice)}
        />
      )}
      {playing && (
        <Control name="pause" label="Pause loop" run={() => loop('stop')} />
      )}
      <Control
        name="more"
        label="Loop settings"
        run={() => connected() && setOpen(true)}
      />
      {open && (
        <Settings title="Looper" close={() => setOpen(false)}>
          {loopState === 'empty' && (
            <>
              <div>
                <b>Length</b>
                <select
                  aria-label="Loop length"
                  value={bars}
                  onChange={(e) => setBars(Number(e.target.value))}
                >
                  <option value={0}>Free</option>
                  {Array.from({ length: 32 }, (_, i) => (
                    <option key={i} value={i + 1} disabled={i + 1 > maxBars}>
                      {i + 1} {i ? 'bars' : 'bar'}
                    </option>
                  ))}
                </select>
              </div>
              <span>
                {bars > maxBars
                  ? 'Choose a shorter loop (120 s max).'
                  : bars
                    ? 'One bar count-in · ' +
                      ((bars * beats * 60) / bpm).toFixed(2) +
                      ' s'
                    : 'Press Finish to start playback.'}
              </span>
            </>
          )}
          {!!loopBars && <span>{loopBars} bars</span>}
          {['playing', 'stopped'].includes(loopState) && (
            <button
              className="jam-chip"
              onClick={() => {
                setOpen(false)
                save(true)
              }}
            >
              Save loop
            </button>
          )}
          <Volume field="loopVolume" label="Loop volume" />
          <div>
            {['undo', 'clear'].map((c) => (
              <button
                key={c}
                className="jam-chip"
                disabled={
                  loopState === 'empty' ||
                  counting ||
                  (c === 'undo' && loopState === 'recording')
                }
                onClick={() => {
                  setOpen(false)
                  loop(c)
                }}
              >
                {c === 'undo' ? 'Undo last layer' : 'Clear loop'}
              </button>
            ))}
          </div>
        </Settings>
      )}
    </div>
  )
}

function RecordingAlert() {
  const message = useAudio().transport.recordError
  return message ? (
    <div className="jam-alert" role="alert">
      {message} Press Stop to close the failed take.
    </div>
  ) : null
}
function Recorder() {
  const { transport: t, meters } = useAudio()
  const online = !!meters?.live
  useEffect(() => {
    if (!online) disconnectDraft()
  }, [online])
  const { offset, busy } = useDraft()
  const stopping = t.recording || !!t.recordError
  return (
    <div className="jam-recorder">
      <span className="jam-clock">
        {clock(t.recording ? offset + t.recordSeconds : offset)}
      </span>
      <button
        className="jam-record"
        disabled={busy}
        aria-pressed={stopping}
        aria-label={stopping ? 'Stop recording' : 'Record'}
        title={stopping ? 'Stop recording' : 'Record'}
        onClick={toggleRecord}
      >
        <Icon name={stopping ? 'stop' : 'record'} size={20} />
        {stopping ? 'Stop' : 'Record'}
      </button>
    </div>
  )
}

export function RhythmBar() {
  useTransportSpace(() => toggleClick())
  return (
    <footer className="jam-bar">
      <Metronome />
      <Looper />
    </footer>
  )
}

async function select(kind: 'rig' | 'backing') {
  if (kind === 'backing' && !connected()) return
  try {
    const item = await pick(
      kind === 'backing' ? ['backing', 'recording'] : ['rig'],
    )
    if (!item) return
    if (kind === 'rig') {
      const draft = library.get(item.id)
      if (!draft) throw new Error('Rig is no longer available.')
      choose(draft)
    } else if (!getAudio().transport.recording) send('load', { id: item.id })
  } catch (error) {
    notice(error)
  }
}

function Lanes() {
  const lanes = useRef<HTMLElement>(null)
  const zoom = useTimeline(lanes, '.jam-wave')
  const audio = useAudio()
  const { backing, transport: t } = audio
  const { take, offset, busy, name } = useDraft()
  const [cut, setCut] = useState<{
    audio: Audio
    output?: string
    bpm?: number
  } | null>(null)
  async function createLoop() {
    if (!take) return
    if (t.playing) await transport({ action: 'pause' })
    const audio = await readAudio(take.id, 'wet')
    setCut({ audio, bpm: take.bpm, output: getAudio().options?.output })
  }
  const [confirm, setConfirm] = useState(false)
  const failed = t.recordError
  const {
    duration,
    start,
    end,
    span,
    oldLength,
    written,
    wrap,
    position: head,
    cursor,
  } = draftTimeline(audio, take, offset)
  const editable = !!take && !t.recording && !busy && !failed
  const [scrub, setScrub] = useState<number | null>(null)
  const bound = (n: number) => Math.max(0, Math.min(oldLength, n))
  function offsetAt(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    return draftOffset(
      zoom.time((e.clientX - box.left) / box.width) * span,
      start,
      oldLength,
      duration,
      wrap,
      offset,
    )
  }
  const [hover, setHover] = useState<number | null>(null)
  const [drag, setDrag] = useState<number | null>(null)
  const position =
    drag ??
    (scrub === null ? head : wrap ? (start + scrub) % duration : start + scrub)
  const canSeek = !!duration && !t.recording && !busy
  const disabledReason = t.recording
    ? 'Backing controls are locked during recording to keep the take in sync in Studio.'
    : undefined
  const clamp = (s: number) => Math.max(0, Math.min(s, duration))
  function point(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    return clamp(zoom.time((e.clientX - box.left) / box.width) * span)
  }
  function seek(seconds: number) {
    if (!canSeek) return
    if (take)
      seekDraft(
        draftOffset(clamp(seconds), start, oldLength, duration, wrap, offset),
      )
    else send('seek', { seconds: clamp(seconds) })
  }
  return (
    <section
      ref={lanes}
      className="jam-lanes"
      aria-label="Backing and recording"
    >
      <div className="jam-lane">
        <div>
          <b>Backing track</b>
          <div className="jam-row">
            <button
              title="Open backing track library"
              disabled={t.recording || !!t.recordError}
              onClick={() => select('backing')}
            >
              <span>{backing?.name ?? 'Load track'}</span>
              <Icon name="folder" size={16} />
            </button>
            {backing && (
              <Control
                name="close"
                label="Unload backing"
                disabled={t.recording || !!t.recordError}
                run={() => send('unload')}
              />
            )}
          </div>
        </div>
        <div
          className="jam-wave"
          onDoubleClick={zoom.reset}
          role="slider"
          aria-label="Backing position"
          aria-valuemin={0}
          aria-valuemax={duration}
          aria-valuenow={clamp(position)}
          aria-valuetext={clock(clamp(position))}
          aria-disabled={!canSeek}
          tabIndex={canSeek ? 0 : -1}
          onKeyDown={(e) => {
            const targets: Record<string, number> = {
              ArrowLeft: position - 5,
              ArrowDown: position - 5,
              ArrowRight: position + 5,
              ArrowUp: position + 5,
              Home: 0,
              End: duration,
            }
            if (canSeek && Object.hasOwn(targets, e.key)) {
              e.preventDefault()
              seek(targets[e.key])
            }
          }}
          onPointerDown={(e) => {
            if (canSeek && e.button === 0) {
              e.currentTarget.setPointerCapture(e.pointerId)
              setHover(point(e))
              setDrag(point(e))
            }
          }}
          onPointerMove={(e) => {
            if (canSeek) {
              setHover(point(e))
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                setDrag(point(e))
            }
          }}
          onPointerLeave={() => setHover(null)}
          onPointerUp={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(point(e))
          }}
          onLostPointerCapture={() => {
            setDrag(null)
            setHover(null)
          }}
        >
          <Wave
            zoom={zoom.scale}
            left={zoom.left}
            peaks={backing?.peaks}
            span={span}
            start={0}
            length={duration}
            position={position}
          />
          {canSeek &&
            hover !== null &&
            zoom.project(hover / span) >= 0 &&
            zoom.project(hover / span) <= 1 && (
              <span
                className="jam-marker"
                style={{ left: zoom.project(hover / span) * 100 + '%' }}
              >
                <span
                  style={{
                    transform:
                      'translateX(-' + zoom.project(hover / span) * 100 + '%)',
                  }}
                >
                  {clock(hover)}
                </span>
              </span>
            )}
        </div>
        <div className="jam-mix">
          {backing && (
            <>
              <div className="jam-row">
                <Control
                  disc
                  name={t.playing ? 'pause' : 'play'}
                  label={
                    t.playing ? 'Pause backing track' : 'Play backing track'
                  }
                  disabled={t.recording}
                  disabledReason={disabledReason}
                  run={() => {
                    if (!t.playing || !take) send(t.playing ? 'pause' : 'play')
                    else
                      void transport({ action: 'pause' })
                        .then(() => {
                          const paused = getAudio().transport
                          seekDraft(
                            draftOffset(
                              paused.position,
                              start,
                              oldLength,
                              duration,
                              wrap,
                              offset,
                            ),
                          )
                        })
                        .catch(notice)
                  }}
                />
                <Control
                  name="rewind"
                  label="Restart backing"
                  disabled={!canSeek}
                  disabledReason={disabledReason}
                  run={() => seek(0)}
                />
                <Control
                  name="repeat"
                  label="Repeat backing"
                  disabled={t.recording}
                  disabledReason={disabledReason}
                  pressed={t.repeat}
                  run={() => config({ repeat: !t.repeat })}
                />
                <span className="jam-clock">
                  {clock(position)} / {clock(duration)}
                </span>
              </div>
              <Volume field="volume" label="Volume" />
            </>
          )}
        </div>
      </div>
      <div className="jam-lane">
        <div>
          <b>Your take</b>
          {take && !t.recording && !failed ? (
            <input
              className="jam-take-name"
              aria-label="Take name"
              maxLength={255}
              disabled={busy}
              value={name}
              onChange={(e) => renameDraft(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && name.trim()) saveDraft()
              }}
            />
          ) : (
            <span role="status" data-active={t.recording}>
              {failed
                ? 'Recording failed'
                : t.recording
                  ? 'Recording'
                  : 'Ready'}
            </span>
          )}
        </div>
        <div
          className="jam-wave jam-take"
          onDoubleClick={zoom.reset}
          role="slider"
          aria-label="Take position"
          title={
            editable
              ? 'Drag to choose where recording will overwrite the take'
              : undefined
          }
          aria-valuemin={0}
          aria-valuemax={Math.max(oldLength, cursor)}
          aria-valuenow={scrub ?? cursor}
          aria-valuetext={clock(scrub ?? cursor)}
          tabIndex={editable ? 0 : -1}
          aria-disabled={!editable}
          onKeyDown={(e) => {
            const steps: Record<string, number> = {
              Home: 0,
              End: oldLength,
              ArrowLeft: offset - 1,
              ArrowRight: offset + 1,
              ArrowDown: offset - 1,
              ArrowUp: offset + 1,
            }
            if (editable && Object.hasOwn(steps, e.key)) {
              e.preventDefault()
              seekDraft(bound(steps[e.key]))
            }
          }}
          onPointerDown={(e) => {
            if (editable && e.button === 0) {
              e.currentTarget.setPointerCapture(e.pointerId)
              setScrub(offsetAt(e))
            }
          }}
          onPointerMove={(e) => {
            if (editable && e.currentTarget.hasPointerCapture(e.pointerId))
              setScrub(offsetAt(e))
          }}
          onPointerUp={(e) => {
            if (editable && e.currentTarget.hasPointerCapture(e.pointerId))
              seekDraft(offsetAt(e))
          }}
          onLostPointerCapture={() => setScrub(null)}
        >
          <Wave
            zoom={zoom.scale}
            left={zoom.left}
            peaks={take?.peaks}
            start={start}
            length={oldLength}
            span={span}
            wrap={wrap}
            punch={
              t.recording
                ? { peaks: t.peaks, start: start + offset, length: written }
                : undefined
            }
          />
        </div>
        <div className="jam-mix">
          <span className="jam-clock">
            {t.recording || take
              ? clock(start) + ' – ' + clock(t.recording ? position : end)
              : '—'}
          </span>
          {take && !t.recording && !failed ? (
            <div className="jam-row">
              <button
                disabled={!editable}
                onClick={() => void createLoop().catch(notice)}
              >
                Create loop
              </button>
              <button disabled={!editable} onClick={() => setConfirm(true)}>
                Discard
              </button>
              <button
                className="jam-chip"
                disabled={!editable || !name.trim()}
                aria-haspopup="dialog"
                title="Choose folder and save recording"
                onClick={saveDraft}
              >
                <Icon name="folder" size={16} />
                Save
              </button>
            </div>
          ) : (
            <span title="Dry audio with the recorded rig, input gain and live changes">
              {failed
                ? 'Recording failed'
                : t.recording
                  ? 'Recording · Dry + rig'
                  : 'Dry + rig snapshot'}
            </span>
          )}
          {cut && (
            <LoopEditor
              source={cut}
              initial={(name || 'Your take').slice(0, 246) + ' loop'}
              close={() => setCut(null)}
            />
          )}
          {confirm && (
            <Settings title="Discard draft?" close={() => setConfirm(false)}>
              <span>This permanently removes the unsaved take.</span>
              <div>
                <button onClick={() => setConfirm(false)}>Cancel</button>
                <button
                  className="jam-chip"
                  onClick={() => {
                    setConfirm(false)
                    discardDraft()
                  }}
                >
                  Discard draft
                </button>
              </div>
            </Settings>
          )}
        </div>
      </div>
      <div className="jam-axis" aria-hidden>
        <i style={{ left: zoom.project(position / span) * 100 + '%' }} />
      </div>
    </section>
  )
}

export function Jam() {
  const [wide, setWide] = useState(false)
  useTransportSpace(() => {
    const { options, meters } = getAudio()
    if (!options?.output || !meters?.live) {
      notice('Start audio to use Space.')
      return
    }
    const selected = jamAction(shortcut, getAudio().transport)
    if (selected === 'metronome') toggleClick()
    else if (selected === 'record') toggleRecord()
    else if (selected) loop(selected)
  })
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (
        e.key === 'Escape' &&
        !document.querySelector('dialog[open],[aria-modal="true"]')
      )
        setWide(false)
    }
    loadDraft()
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('keydown', escape)
      leaveJam()
    }
  }, [])
  const rig = d.r
  return (
    <div className={'jam-page' + (wide ? ' jam-wide' : '')}>
      <RecordingAlert />
      <Pitch wide={wide} toggle={() => setWide(!wide)} />
      {!wide && (
        <>
          <section className="jam-hero">
            <Bloom id={rig.id} scene={rig.active} />
            <button
              className="jam-name"
              title="Open rig library"
              onClick={() => select('rig')}
            >
              <span>{rig.name}</span>
              <Icon name="folder" size={24} />
            </button>
            <div className="jam-scenes" role="group" aria-label="Scenes">
              {rig.scenes.map((s, i) => (
                <button
                  key={i}
                  aria-pressed={i === rig.active}
                  title={s.name}
                  onClick={() => scene(i)}
                >
                  <span>{s.name}</span>
                </button>
              ))}
            </div>
          </section>
          <Lanes />
        </>
      )}
      <footer className="jam-bar">
        <Metronome jam />
        <Recorder />
        <Looper />
      </footer>
    </div>
  )
}
