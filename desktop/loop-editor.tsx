import { useTransportSpace, useTimeline } from './timeline.ts'
import { useEffect, useState, useRef, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { saveDestination } from './library.tsx'
import { saveAsset, transport, type Audio } from './v2.ts'
import { notice } from './state.ts'
import { outputId } from './practice-audio.ts'
import { cutAudio, wavePath, type Cut } from './loop-cut.ts'

type Source = { audio: Audio; range?: Cut; bpm?: number; output?: string }
export function LoopEditor({
  source,
  close,
  initial,
}: {
  source?: Source
  close: () => void
  initial: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(initial)
  const [editing, edit] = useState<{ index: number; value: string } | null>(
    null,
  )
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, play] = useState<'loop' | 'seam' | null>(null)
  const duration = source
    ? source.audio.channels[0].length / source.audio.rate
    : 0
  const [range, select] = useState<Cut>(
    () => source?.range ?? [0, Math.min(120, duration)],
  )
  const [a, b] = range
  const valid =
    !source || (a >= 0 && b <= duration && b > a && b - a <= 120.000001)
  const path = useMemo(
    () => (source ? wavePath(source.audio) : ''),
    [source?.audio],
  )
  const wave = useRef<HTMLDivElement>(null)
  const zoom = useTimeline(wave, '.loop-wave')
  const position = useRef(a)
  const head = useRef<HTMLDivElement>(null)
  const readout = useRef<HTMLOutputElement>(null)
  const [revision, restart] = useState(0)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  function paint(seconds: number) {
    position.current = seconds
    if (head.current)
      head.current.style.left =
        100 * zoomRef.current.project(seconds / duration) + '%'
    if (readout.current) readout.current.textContent = seconds.toFixed(3) + ' s'
  }
  useEffect(() => {
    if (source) paint(Math.max(a, Math.min(b, position.current)))
  }, [a, b, zoom.scale, zoom.left])
  useTransportSpace(() => {
    if (!source || busy || !valid) return
    fail('')
    play(mode ? null : 'loop')
  }, dialog)
  const resume = useRef(false)
  const handle = useRef(0)
  const nameOK = name.trim().length > 0
  const ctx = useRef<AudioContext | null>(null)
  useEffect(() => {
    dialog.current?.showModal()
    const stop = () => play(null)
    navigator.mediaDevices?.addEventListener('devicechange', stop)
    return () => {
      navigator.mediaDevices?.removeEventListener('devicechange', stop)
      void ctx.current?.close()
    }
  }, [])
  useEffect(() => {
    if (!mode || !source || !valid) return
    let cancel = false,
      animation = 0
    let node: AudioBufferSourceNode | undefined
    let gain: GainNode | undefined
    const timer = setTimeout(async () => {
      try {
        const id = await outputId(source.output ?? '')
        if (cancel) return
        const context = ctx.current ?? (ctx.current = new AudioContext())
        if (id)
          await (
            context as AudioContext & { setSinkId(id: string): Promise<void> }
          ).setSinkId(id)
        if (cancel) return
        await context.resume()
        if (cancel) return
        const { channels, rate } = cutAudio(
          source.audio,
          range,
          mode === 'seam',
        )
        const buffer = context.createBuffer(
          channels.length,
          channels[0].length,
          rate,
        )
        channels.forEach((ch, i) => buffer.getChannelData(i).set(ch))
        node = context.createBufferSource()
        node.buffer = buffer
        node.loop = true
        gain = context.createGain()
        gain.gain.value = 10 ** (-24 / 20)
        node.connect(gain).connect(context.destination)
        const at = context.currentTime
        const offset =
          mode === 'seam'
            ? b - a <= 1
              ? buffer.duration / 2
              : 0
            : position.current >= a && position.current < b
              ? position.current - a
              : 0
        node.start(at, offset)
        function tick() {
          if (cancel) return
          const t = (context.currentTime - at + offset) % buffer.duration
          paint(
            mode === 'seam' && b - a > 1
              ? t < 0.5
                ? b - 0.5 + t
                : a + t - 0.5
              : a + t,
          )
          animation = requestAnimationFrame(tick)
        }
        tick()
      } catch (e) {
        if (!cancel) {
          play(null)
          fail(String(e))
        }
      }
    }, 65)
    return () => {
      cancel = true
      cancelAnimationFrame(animation)
      clearTimeout(timer)
      node?.stop()
      node?.disconnect()
      gain?.disconnect()
    }
  }, [mode, a, b, valid, source, revision])
  function change(i: number, v: number) {
    if (!source || !Number.isFinite(v)) return
    const unit = 1 / source.audio.rate
    select(([start, end]) =>
      i === 0
        ? [Math.min(end - unit, Math.max(0, v)), end]
        : [start, Math.max(start + unit, Math.min(duration, v))],
    )
  }
  function at(x: number) {
    const box = wave.current!.getBoundingClientRect()
    return zoom.time((x - box.left) / box.width) * duration
  }
  function drag(x: number) {
    const v = at(x)
    if (handle.current < 2) change(handle.current, v)
    else paint(Math.min(b, Math.max(a, v)))
  }
  async function save() {
    play(null)
    setBusy(true)
    fail('')
    try {
      const folder = await saveDestination('loop')
      if (folder === null) return
      if (source)
        await saveAsset(
          {
            name: name.trim(),
            folder,
            kind: 'loop',
            bpm:
              source.bpm && source.bpm >= 20 && source.bpm <= 400
                ? source.bpm
                : undefined,
            data: {},
          },
          { original: cutAudio(source.audio, range) },
        )
      else
        await transport({
          action: 'loop',
          command: 'save',
          name: name.trim(),
          folder,
        })
      close()
      notice('Loop saved · ' + name.trim())
    } catch (e) {
      fail(String(e))
    } finally {
      setBusy(false)
    }
  }
  return createPortal(
    <dialog
      className="loop-cut"
      ref={dialog}
      aria-label={source ? 'Create loop' : 'Save loop'}
      onCancel={(e) => {
        if (busy) e.preventDefault()
      }}
      onClose={close}
    >
      <div className="loop-title">
        <strong>{source ? 'Create loop' : 'Save loop'}</strong>
        <button disabled={busy} aria-label="Close loop editor" onClick={close}>
          ×
        </button>
      </div>
      {source && (
        <>
          <div className="loop-row">
            <span>Drag edges to trim · Click inside to seek</span>
            <output ref={readout} />
            <button onClick={zoom.reset} title="Reset zoom">
              {+zoom.scale.toFixed(1)}× · Fit
            </button>
            <b>{(b - a).toFixed(3)} s</b>
          </div>
          <div
            ref={wave}
            className="loop-wave"
            onLostPointerCapture={() => {
              if (resume.current) {
                play('loop')
                restart((v) => v + 1)
                resume.current = false
              }
            }}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.currentTarget.setPointerCapture(e.pointerId)
              const v = at(e.clientX)
              const d =
                (12 * duration) / (e.currentTarget.clientWidth * zoom.scale)
              handle.current =
                v > a + d && v < b - d
                  ? 2
                  : Math.abs(v - a) < Math.abs(v - b)
                    ? 0
                    : 1
              if (handle.current === 2 && mode) play(null)
              resume.current = handle.current === 2 && !!mode
              drag(e.clientX)
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                drag(e.clientX)
            }}
          >
            <svg
              viewBox={`${zoom.left * 1200} 0 ${1200 / zoom.scale} 100`}
              preserveAspectRatio="none"
            >
              <path d={path} />
              <path
                d={path}
                style={{
                  clipPath:
                    'inset(0 ' +
                    (100 - (100 * b) / duration) +
                    '% 0 ' +
                    (100 * a) / duration +
                    '%)',
                }}
              />
            </svg>
            <div ref={head} className="loop-head" />
            {[a, b].map((v, i) => (
              <i
                key={i}
                style={{ left: 100 * zoom.project(v / duration) + '%' }}
              />
            ))}
          </div>
          <div className="loop-row">
            {['Start', 'End'].map((label, i) => (
              <div key={label}>
                {label}
                <button
                  aria-label={label + ' minus 1 ms'}
                  onClick={() => change(i, range[i] - 0.001)}
                >
                  −
                </button>
                <input
                  type="number"
                  min="0"
                  step="1"
                  aria-label={label + ' milliseconds'}
                  value={
                    editing?.index === i
                      ? editing.value
                      : Math.round(range[i] * 1000)
                  }
                  onChange={(e) => {
                    edit({ index: i, value: e.currentTarget.value })
                    change(i, e.currentTarget.valueAsNumber / 1000)
                  }}
                  onBlur={() => edit(null)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                />{' '}
                ms
                <button
                  aria-label={label + ' plus 1 ms'}
                  onClick={() => change(i, range[i] + 0.001)}
                >
                  +
                </button>
              </div>
            ))}
          </div>
          <div className="loop-row">
            <div>
              {(['loop', 'seam'] as const).map((k) => (
                <button
                  key={k}
                  aria-pressed={mode === k}
                  disabled={!valid}
                  onClick={() => {
                    fail('')
                    play(mode === k ? null : k)
                  }}
                >
                  {mode === k
                    ? 'Stop preview'
                    : k === 'loop'
                      ? 'Preview loop'
                      : 'Preview seam'}
                </button>
              ))}
            </div>
            <span>−24 dB · {source.output || 'System output'}</span>
          </div>
        </>
      )}
      <footer>
        <input
          aria-label="Loop name"
          placeholder="Loop name"
          value={name}
          maxLength={255}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          disabled={!valid || !nameOK || busy}
          title="Choose folder and save loop"
          onClick={save}
        >
          Save loop
        </button>
      </footer>
      {(!valid || error) && (
        <div role="alert">{!valid ? 'Select up to 120 seconds.' : error}</div>
      )}
    </dialog>,
    document.body,
  )
}
