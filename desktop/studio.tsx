import { flushSync } from 'react-dom'
import { useTransportSpace, useWheel } from './timeline.ts'
import { Icon } from './control-icon.tsx'
import { LoopEditor } from './loop-editor.tsx'
import { getAudio } from './v2.ts'
import {
  memo,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
  type KeyboardEvent,
} from 'react'
import {
  s,
  subscribe,
  snapshot,
  refresh,
  run,
  applyRig,
  stop,
  play,
  finish,
  save,
  checkedMix,
  remember,
  undo,
  open,
  blank,
} from './studio-session.ts'
import {
  track,
  key,
  end,
  slice,
  clamp,
  duration,
  gains,
  type PCM,
  type Track,
} from './studio-audio.ts'

const time = (v: number) => {
  const ticks = Math.round(v * 100)
  return (
    Math.floor(ticks / 6000) +
    ':' +
    ((ticks % 6000) / 100).toFixed(2).padStart(5, '0')
  )
}
const pct = (v: number) => v * 100 + '%'
const Wave = memo(function Wave({
  pcm,
  offset,
  length,
}: {
  pcm: PCM
  offset: number
  length: number
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = canvas.current!
    const ctx = el.getContext('2d')!
    const resize = new ResizeObserver(() => {
      const w = Math.min(8192, Math.ceil(el.clientWidth * devicePixelRatio))
      el.width = w
      el.height = 160
      const from = offset * pcm.rate,
        step = (length * pcm.rate) / w
      ctx.fillStyle = '#fff'
      for (let x = 0; x < w; x++) {
        let peak = 0
        for (const ch of pcm.channels) {
          const last = Math.min(ch.length, Math.ceil(from + (x + 1) * step))
          for (let j = Math.floor(from + x * step); j < last; j++)
            peak = Math.max(peak, Math.abs(ch[j]))
        }
        const y = Math.min(80, peak * 80)
        ctx.fillRect(x, 80 - y, 1, Math.max(1, y * 2))
      }
    })
    resize.observe(el)
    return () => resize.disconnect()
  }, [pcm, offset, length])
  return <canvas aria-hidden ref={canvas} />
})
function split(i: number, pos: number) {
  const clips = s.p.tracks[i].takes[s.p.take]
  const index = clips.findIndex(
    (c) => pos > c.start + 0.001 && pos < end(c) - 0.001,
  )
  if (index < 0) {
    s.message = 'Place the cursor inside a clip.'
    refresh()
    return
  }
  remember()
  const c = clips[index]
  clips.splice(index, 1, slice(c, c.start, pos), slice(c, pos, end(c)))
  s.active = i
  s.cursor = pos
  refresh()
}
function timeline(e: PointerEvent<HTMLDivElement>, i: number, total: number) {
  if (s.busy || s.rec || e.button !== 0) return
  e.preventDefault()
  stop()
  const lane = e.currentTarget,
    rect = lane.getBoundingClientRect()
  const at = (x: number) => clamp((x - rect.left) / rect.width, 0, 1) * total
  const start = at(e.clientX),
    clips = s.p.tracks[i].takes[s.p.take]
  const node = (e.target as HTMLElement).closest<HTMLElement>('[data-clip]')
  const index = node ? Number(node.dataset.clip) : -1
  const c = clips[index],
    op = (e.target as HTMLElement).dataset.edit
  const range = s.select || e.shiftKey
  s.active = i
  s.cursor = start
  s.message = ''
  if (range) s.range = null
  refresh()
  lane.setPointerCapture(e.pointerId)
  let edited = false
  lane.onpointermove = (ev) => {
    const pos = at(ev.clientX)
    if (!edited && Math.abs(ev.clientX - e.clientX) < 3) return
    if (range) {
      s.range =
        Math.abs(start - pos) > 0.001
          ? [Math.min(start, pos), Math.max(start, pos)]
          : null
      s.cursor = Math.min(start, pos)
    } else if (c) {
      if (!edited) {
        remember()
        edited = true
      }
      const delta = pos - start,
        prev = index ? end(clips[index - 1]) : 0,
        next = clips[index + 1]?.start ?? Infinity
      const min = Math.min(c.length, 0.005)
      if (op === 'left')
        clips[index] = slice(
          c,
          clamp(
            c.start + delta,
            Math.max(prev, c.start - c.offset),
            end(c) - min,
          ),
          end(c),
        )
      else if (op === 'right') {
        const pcm = s.pool.get(key(s.p.tracks[i], c.id))!
        const last = c.start + pcm.channels[0].length / pcm.rate - c.offset
        clips[index] = slice(
          c,
          c.start,
          clamp(end(c) + delta, c.start + min, Math.min(last, next)),
        )
      } else if (op === 'in')
        clips[index] = {
          ...c,
          head: 0,
          fadeIn: clamp(c.fadeIn - c.head + delta, 0, c.length),
        }
      else if (op === 'out')
        clips[index] = {
          ...c,
          tail: 0,
          fadeOut: clamp(c.fadeOut - c.tail - delta, 0, c.length),
        }
      else
        clips[index] = {
          ...c,
          start: clamp(c.start + delta, prev, next - c.length),
        }
      s.cursor = op === 'right' ? end(clips[index]) : clips[index].start
    } else s.cursor = pos
    refresh()
  }
  lane.onlostpointercapture = () => {
    lane.onpointermove = null
    lane.onlostpointercapture = null
  }
}
function keyboard(e: KeyboardEvent, i: number, total: number) {
  if (s.rec || s.busy) return
  if (e.key === 'Enter') {
    split(i, s.cursor)
    return
  }
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
  e.preventDefault()
  stop()
  const prev = s.cursor
  s.active = i
  s.cursor =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? total
        : clamp(
            prev + (e.key === 'ArrowLeft' ? -1 : 1) * (e.altKey ? 0.01 : 0.1),
            0,
            total,
          )
  if (e.shiftKey) {
    const anchor = s.range?.find((x) => x !== prev) ?? prev
    s.range =
      anchor === s.cursor
        ? null
        : [Math.min(anchor, s.cursor), Math.max(anchor, s.cursor)]
  }
  refresh()
}
function slider(
  name: string,
  value: number,
  change: (x: number) => void,
  pan = false,
) {
  const reset = pan ? 0 : name === 'Master' ? 80 : 75
  const from = pan ? Math.min(50, 50 + value) : 0
  const to = pan ? Math.max(50, 50 + value) : value
  const description = pan
    ? value === 0
      ? 'Center'
      : Math.abs(value) + (value > 0 ? ' right' : ' left')
    : String(value)
  function update(v: number) {
    if (s.busy) return
    change(v)
    s.dirty = true
    refresh()
  }
  return (
    <>
      <input
        type="range"
        aria-label={name}
        min={pan ? -50 : 0}
        max={pan ? 50 : 100}
        value={value}
        disabled={s.busy}
        className={pan ? 'st-pan' : 'st-volume'}
        style={
          { '--from': from + '%', '--to': to + '%' } as React.CSSProperties
        }
        aria-valuetext={description}
        title={
          name +
          ' · ' +
          description +
          ' · Double-click to reset to ' +
          (pan ? 'center' : reset)
        }
        onDoubleClick={() => update(reset)}
        onChange={(e) => update(+e.target.value)}
      />
      <span>
        {pan
          ? value === 0
            ? 'C'
            : Math.abs(value) + (value > 0 ? 'R' : 'L')
          : value}
      </span>
    </>
  )
}
function Row({ t, i, total }: { t: Track; i: number; total: number }) {
  const clips = t.takes[s.p.take],
    locked = s.busy || !!s.rec
  function toggle(k: 'arm' | 'mute' | 'solo') {
    t[k] = !t[k]
    s.dirty = true
    refresh()
  }
  return (
    <div
      className={'st-row ' + (s.active === i ? 'st-active' : '')}
      data-source={t.source}
    >
      <div className="st-left">
        <div>
          <button
            title={t.name}
            onClick={() => {
              s.active = i
              refresh()
            }}
          >
            {t.name}
          </button>
          {(t.source === 'dry' || t.source === 'wet') && (
            <button
              disabled={locked}
              aria-label={'Arm ' + t.name}
              aria-pressed={t.arm}
              title={t.arm ? 'Disarm track' : 'Enable recording on this track'}
              className="st-arm"
              onClick={() => toggle('arm')}
            >
              {t.arm ? 'Armed' : 'Arm'}
            </button>
          )}
        </div>
        <div className="st-meta">
          {t.source === 'dry' ? (
            <div>
              <button
                disabled={locked}
                title={t.rig?.name ?? 'Apply rig to dry guitar'}
                onClick={() => {
                  stop()
                  void run(() => applyRig(t))
                }}
              >
                {t.rig?.name ?? 'Apply rig'} ▾
              </button>
              {t.rig && (
                <button
                  disabled={locked}
                  aria-label="Remove rig"
                  onClick={() => {
                    remember()
                    delete t.rig
                    refresh()
                  }}
                >
                  ×
                </button>
              )}
            </div>
          ) : (
            <small>{t.source === 'wet' ? 'Recorded tone' : 'Stereo'}</small>
          )}
          <div className="st-switches">
            <button
              aria-pressed={t.mute}
              disabled={s.busy}
              aria-label={'Mute ' + t.name}
              title="Mute"
              onClick={() => toggle('mute')}
            >
              M
            </button>
            <button
              aria-pressed={t.solo}
              disabled={s.busy}
              aria-label={'Solo ' + t.name}
              title="Solo"
              onClick={() => toggle('solo')}
            >
              S
            </button>
          </div>
        </div>
      </div>
      <div
        className="st-lane"
        role="slider"
        tabIndex={0}
        aria-label={t.name + ' cursor'}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={s.cursor}
        aria-valuetext={time(s.cursor)}
        onKeyDown={(e) => keyboard(e, i, total)}
        onPointerDown={(e) => timeline(e, i, total)}
        onContextMenu={(e) => {
          e.preventDefault()
          if (!locked) {
            const r = e.currentTarget.getBoundingClientRect()
            split(i, ((e.clientX - r.left) / r.width) * total)
          }
        }}
      >
        {clips.map((c, j) => (
          <div
            className="st-clip"
            key={j}
            data-clip={j}
            style={{
              left: pct(c.start / total),
              width: pct(c.length / total),
              opacity: gains(s.p, t).some(Boolean) ? 1 : 0.4,
            }}
          >
            <Wave
              pcm={s.pool.get(key(t, c.id))!}
              offset={c.offset}
              length={c.length}
            />
            <svg preserveAspectRatio="none" viewBox="0 0 100 100">
              <path
                d={
                  'M0 100L' +
                  clamp(((c.fadeIn - c.head) / c.length) * 100, 0, 100) +
                  ' 0H' +
                  (100 -
                    clamp(((c.fadeOut - c.tail) / c.length) * 100, 0, 100)) +
                  'L100 100'
                }
              />
            </svg>
            <i title="Trim start" data-edit="left" />
            <i title="Trim end" data-edit="right" />
            <i title="Fade in" data-edit="in" />
            <i title="Fade out" data-edit="out" />
          </div>
        ))}
        {s.range && (
          <div
            className="st-region"
            style={{
              left: pct(s.range[0] / total),
              width: pct((s.range[1] - s.range[0]) / total),
            }}
          />
        )}
        {s.rec && t.arm && (
          <div
            className="st-capture"
            style={{
              left: pct(s.rec.start / total),
              width: pct((s.cursor - s.rec.start) / total),
            }}
          />
        )}
        <div className="st-head" style={{ left: pct(s.cursor / total) }} />
      </div>
      <div className="st-right">
        <div>
          <span>Level</span>{' '}
          {slider(t.name + ' level', t.level, (v) => (t.level = v))}
        </div>
        <div>
          <span>Pan</span>
          {slider(t.name + ' pan', t.pan, (v) => (t.pan = v), true)}
        </div>
      </div>
    </div>
  )
}
export function Studio() {
  const scroll = useRef<HTMLDivElement>(null)
  useTransportSpace(() => {
    if (s.busy) return
    if (s.rec) void run(finish)
    else if (s.player) stop()
    else if (duration(s.p)) void run(() => play())
  })
  function zoom(value: number, clientX?: number) {
    const lane = scroll.current?.querySelector('.st-ruler > div')
    if (!lane || !scroll.current) return
    const before = lane.getBoundingClientRect()
    const focus =
      clientX ??
      scroll.current.getBoundingClientRect().left +
        scroll.current.clientWidth / 2
    const ratio = (focus - before.left) / before.width
    flushSync(() => {
      s.zoom = Math.max(1, Math.min(8, value))
      refresh()
    })
    scroll.current.scrollLeft +=
      ratio * (lane.getBoundingClientRect().width - before.width)
  }
  useWheel(scroll, (e) => {
    if (e.ctrlKey) {
      e.preventDefault()
      zoom(s.zoom * Math.exp(-e.deltaY * 0.012), e.clientX)
    }
  })
  const divisions = Math.round(s.zoom) * 4
  useSyncExternalStore(subscribe, snapshot)
  const [cut, setCut] = useState<{
    audio: PCM
    range: [number, number]
    output?: string
    bpm?: number
  } | null>(null)
  const guide = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    s.mounted = true
    function devicesChanged() {
      s.system = false
      if (s.player) {
        s.message = 'Audio devices changed. Check the output before playing.'
        stop()
        if (s.rec) void run(finish)
      } else refresh()
    }
    navigator.mediaDevices?.addEventListener('devicechange', devicesChanged)
    return () => {
      navigator.mediaDevices?.removeEventListener(
        'devicechange',
        devicesChanged,
      )
      s.mounted = false
      stop()
      if (s.rec) void run(finish)
    }
  }, [])
  const p = s.p,
    length = duration(p),
    locked = s.busy || !!s.rec
  const total = Math.max(
    length * 1.05,
    1,
    s.range?.[1] ?? 0,
    s.rec ? Math.ceil((s.cursor + 1) / 10) * 10 : 0,
    length ? 0 : 10,
  )
  return (
    <section className="studio" aria-label="Studio">
      <div className="st-title">
        <input
          type="text"
          maxLength={64}
          disabled={locked}
          aria-label="Recording name"
          value={s.name}
          onChange={(e) => {
            s.name = e.target.value
            s.dirty = true
            refresh()
          }}
        />
        <button disabled={locked} onClick={blank}>
          New
        </button>
        <button disabled={locked} onClick={() => open()}>
          Library ▾
        </button>
        <button
          disabled={locked || !length}
          title="Save project and reuse the original recordings"
          onClick={() => run(() => save())}
        >
          Save{s.dirty ? ' •' : ''}
        </button>
        <button
          className="st-dark"
          disabled={locked || !length}
          onClick={() => run(() => save(true))}
        >
          Export WAV
        </button>
      </div>
      <div className="st-tools st-edit">
        <button
          disabled={locked}
          onClick={() => {
            remember()
            p.tracks.forEach((t) => (t.arm = false))
            s.active = p.tracks.length
            p.tracks.push(
              track(
                'Guitar ' + (s.active + 1),
                'wet',
                p.tracks[0].takes.length,
              ),
            )
            refresh()
          }}
        >
          + Track
        </button>
        <button disabled={locked} onClick={() => open(true)}>
          + Backing
        </button>
        <select
          disabled={locked}
          aria-label="Choose take"
          value={p.take}
          onChange={(e) => {
            stop()
            p.take = +e.target.value
            s.dirty = true
            s.range = null
            s.cursor = 0
            refresh()
          }}
        >
          {p.tracks[0].takes.map((_, i) => (
            <option key={i} value={i}>
              Take {i + 1}
            </option>
          ))}
        </select>
        <span className="st-divider" />{' '}
        <button disabled={locked || !s.past.length} onClick={undo}>
          ↶ Undo
        </button>
        <button disabled={locked} onClick={() => split(s.active, s.cursor)}>
          Split
        </button>
        <div role="group" aria-label="Editing mode" className="st-mode">
          <button
            aria-pressed={!s.select}
            onClick={() => {
              s.select = false
              refresh()
            }}
          >
            Move
          </button>
          <button
            aria-pressed={s.select}
            onClick={() => {
              s.select = true
              refresh()
            }}
          >
            Select range
          </button>
        </div>
        <button onClick={() => guide.current?.showModal()}>
          Editing guide
        </button>
        <div className="st-zoom st-push">
          <button
            aria-label="Zoom out"
            disabled={s.zoom === 1}
            onClick={() => {
              zoom(Math.ceil(s.zoom) - 1)
            }}
          >
            −
          </button>
          <span>{+s.zoom.toFixed(1)}×</span>
          <button
            disabled={s.zoom === 8}
            aria-label="Zoom in"
            onClick={() => {
              zoom(Math.floor(s.zoom) + 1)
            }}
          >
            +
          </button>
        </div>
      </div>
      <div
        ref={scroll}
        className={'st-scroll ' + (s.select ? 'st-select' : '')}
      >
        <div
          className="st-board"
          style={
            {
              width: 'calc(100% + ' + (s.zoom - 1) * 50 + 'vw)',
              '--tick': 100 / divisions + '%',
            } as React.CSSProperties
          }
        >
          <div className="st-row st-ruler">
            <small>Tracks　/　{p.tracks.length}</small>
            <div>
              {Array.from({ length: divisions + 1 }, (_, i) => (
                <small key={i} style={{ left: pct(i / divisions) }}>
                  {time((total * i) / divisions)}
                </small>
              ))}
            </div>
            <small>Stereo mix</small>
          </div>
          {p.tracks.map((t, i) => (
            <Row key={i} t={t} i={i} total={total} />
          ))}
        </div>
      </div>
      <div className="st-tools">
        <span>Selection　{s.range ? s.range.map(time).join(' – ') : '—'}</span>
        {s.range && (
          <button
            disabled={locked}
            aria-label="Clear selection"
            onClick={() => {
              stop()
              s.range = null
              refresh()
            }}
          >
            ×
          </button>
        )}
        <button
          disabled={locked}
          aria-pressed={s.loop}
          onClick={() => {
            stop()
            s.loop = !s.loop
            s.cursor = s.range?.[0] ?? 0
            refresh()
          }}
        >
          ↻ Loop
        </button>
        <button
          disabled={locked || !s.range}
          onClick={() => run(() => play(true, true))}
        >
          Punch in
        </button>
        <button
          disabled={locked || !s.range || !length}
          onClick={() =>
            run(async () => {
              if (!s.range) return
              stop()
              const range: [number, number] = [
                s.range[0],
                Math.min(s.range[1], length),
              ]
              if (range[0] >= range[1])
                throw Error('Select audio inside the recording.')
              const audio = checkedMix()
              if (!audio) return
              setCut({
                audio,
                range,
                output: s.system ? '' : getAudio().options?.output,
                bpm: s.p.bpm,
              })
            })
          }
        >
          Create loop
        </button>
        {cut && (
          <LoopEditor
            source={cut}
            initial={(s.name || 'Studio').slice(0, 246) + ' loop'}
            close={() => setCut(null)}
          />
        )}
        <span role="status" className="st-push">
          {s.warning && (
            <button
              className="st-warning"
              title="Dismiss level warning"
              onClick={() => {
                s.warning = ''
                refresh()
              }}
            >
              {s.warning} ×
            </button>
          )}
          {s.busy
            ? s.message || 'Working…'
            : s.message ||
              (!s.warning &&
                (s.select
                  ? 'Drag across a track to select'
                  : 'Drag edges to trim · Corners fade · Right-click to split'))}
        </span>
      </div>
      <div className="st-foot">
        <button
          disabled={locked}
          aria-label="Rewind"
          onClick={() => {
            stop()
            s.cursor = 0
            refresh()
          }}
        >
          <Icon name="rewind" />
        </button>
        <button
          className="st-dark"
          disabled={locked || !length}
          aria-label={s.player ? 'Pause' : 'Play'}
          onClick={() => (s.player ? stop() : run(() => play()))}
        >
          <Icon name={s.player ? 'pause' : 'play'} />
        </button>
        <button
          className="st-record"
          disabled={s.busy}
          onClick={() => run(s.rec ? finish : () => play(true))}
        >
          <Icon name={s.rec ? 'stop' : 'record'} size={14} />
          {s.rec ? 'Stop' : 'Record'}
        </button>
        <span>
          {time(s.cursor)} / {time(length)}
        </span>
        <select
          className="st-push"
          disabled={locked || !!s.player}
          aria-label="Studio monitoring output"
          value={s.system ? 'system' : 'phrase'}
          onChange={(e) => {
            s.system = e.target.value === 'system'
            refresh()
          }}
        >
          <option value="phrase">Phrase output</option>
          <option value="system">System default</option>
        </select>
        <div className="st-master">
          <span>Master</span>
          {slider('Master', p.master, (v) => (p.master = v))}
        </div>
      </div>
      <dialog ref={guide} aria-label="Editing guide">
        <h2>Editing guide</h2>
        <p>
          Studio rebuilds wet guitar from the dry audio, recorded rig, input
          gain and changes during the take. Older takes keep their printed
          effects. Apply a different rig to the dry guitar to compare tones.
        </p>
        <p>
          Drag a clip to move it. Drag its edges to trim or its top corners to
          fade. Click a track and choose Split, or right-click inside a clip.
        </p>
        <p>
          Drag in Select range mode or hold Shift. On a focused track, use the
          arrow keys to seek, Shift to select and Enter to split.
        </p>
        <p>
          Arm guitar tracks and record. Punch in replaces only the selection on
          armed tracks. Choose a previous take to compare.
        </p>
        <p>
          Save stores edits and links to the original recordings. Keep those
          sources available. Export WAV writes the stereo mix with the active
          tracks and effects. Monitoring volume does not affect the file.
        </p>
        <button onClick={() => guide.current?.close()}>Close</button>
      </dialog>
    </section>
  )
}
