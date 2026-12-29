import { midiPitch, singleHz } from './pitch-reading.ts'
import { openAudio, publishAudio } from './v2.ts'
import {
  safeStart,
  fitFormat,
  conversion,
  available,
  connection,
  remembered,
  switchDevice,
} from './shell-audio.ts'
import { suggestedTrim } from './calibration.ts'
import { createPortal } from 'react-dom'
import { drawSignal } from './signal.ts'
import React, { useEffect, useLayoutEffect, useState, useRef } from 'react'
import {
  api,
  flushRig,
  ui,
  d,
  change,
  refresh,
  remove,
  notice,
  setParam,
  changeModel,
  resetModule,
  type Options,
  type Meters,
  type Preview,
  type Device,
} from './state.ts'
import {
  models,
  compatibleModels,
  effect,
  terminal,
  type Block,
  type Rig,
} from './graph.ts'
import { display, color } from './canvas.tsx'
export function Choice({
  id,
  hint,
  value,
  list,
  onPick,
}: {
  id?: string
  hint?: string
  value: string
  list: string[]
  onPick: (s: string, i: number) => void
}) {
  const [rect, open] = useState<DOMRect>(),
    ref = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!rect) return
    const box = menu.current!,
      items = box.querySelectorAll('button')
    function close(e: PointerEvent) {
      if (
        !box.contains(e.target as Node) &&
        !ref.current?.contains(e.target as Node)
      )
        open(undefined)
    }
    const checked = box.querySelector<HTMLButtonElement>(
      '[aria-checked="true"]',
    )
    ;(checked ?? items[0])?.focus()
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [rect])
  return (
    <>
      <button
        ref={ref}
        className="choice"
        title={hint ? value + ' — ' + hint : value}
        aria-description={hint}
        aria-haspopup="menu"
        id={id}
        aria-expanded={!!rect}
        disabled={!list.length}
        onClick={(e) =>
          open(rect ? undefined : e.currentTarget.getBoundingClientRect())
        }
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            open(e.currentTarget.getBoundingClientRect())
          }
        }}
      >
        <span>{value}</span>
      </button>
      {rect && (
        <div
          ref={menu}
          role="menu"
          aria-labelledby={id}
          className={'choices ' + (id === 'rig' ? '' : 'console')}
          style={{
            left: Math.min(innerWidth - 285, rect.left),
            width: Math.max(270, rect.width),
            ...(rect.top > innerHeight / 2
              ? { bottom: innerHeight - rect.top + 5 }
              : { top: rect.bottom + 5 }),
          }}
          onKeyDown={(e) => {
            const items = menu.current!.querySelectorAll('button'),
              i = Array.from(items).indexOf(e.target as HTMLButtonElement)
            if (['Home', 'End', 'ArrowUp', 'ArrowDown'].includes(e.key))
              e.preventDefault()
            if (['Escape', 'Tab'].includes(e.key)) {
              e.stopPropagation()
              open(undefined)
              ref.current?.focus()
            } else if (e.key === 'Home') items[0].focus()
            else if (e.key === 'End') items[items.length - 1].focus()
            else if (e.key.startsWith('Arrow'))
              items[
                (items.length + i + (e.key === 'ArrowUp' ? -1 : 1)) %
                  items.length
              ].focus()
            else if (e.key.length === 1)
              Array.from(items)
                .find((b) =>
                  b.innerText.toLowerCase().startsWith(e.key.toLowerCase()),
                )
                ?.focus()
          }}
        >
          {hint && <span className="choiceHint">{hint}</span>}
          {list.map((s, i) => (
            <button
              key={i}
              role="menuitemradio"
              aria-checked={s === value}
              onClick={() => {
                open(undefined)
                ref.current?.focus()
                onPick(s, i)
              }}
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
// A shared visual scale keeps relative levels comparable across branches.
const ranges = [1, 0.5, 0.25, 0.1, 0.05, 0.01]
let waveRange = ranges.find((v) => v === Number(localStorage.waveRange)) ?? 0.1
const opts: Options = {
  input: '',
  output: '',
  block: 64,
  rate: 48000,
  channel: 1,
  inputGain: 0,
  outputGain: -16,
  pedal: false,
  waves: localStorage.waves !== 'off',
  ...remembered(localStorage.getItem('audioDevices')),
}
// Legacy rates were often forced by the old shared-format intersection.
let migrateFormat = !!opts.input && localStorage.audioFormatVersion !== '2'
let running: Options | null = null,
  busy = false,
  meter: Meters | undefined,
  requestId = 0,
  audioError = ''
// Practice reads the same stream as the tuner, without opening a second input.
let pitchFrame = 0,
  lastFrames = -1,
  lastAudioTime = 0
export function rigAudio() {
  return {
    input: running?.input,
    level: meter?.input ?? 0,
    pitchFrame,
    output: running?.output ?? opts.output,
    outputGain: opts.outputGain,
    hz:
      meter && meter.input > 0.0001 && performance.now() - lastAudioTime < 180
        ? meter.hz
        : null,
  }
}
const db = (v?: number) =>
  v === undefined
    ? '—'
    : v <= 0
      ? '−∞ dBFS'
      : (20 * Math.log10(v)).toFixed(1) + ' dBFS'
function plot(
  path: SVGPathElement | null,
  data: number[],
  lo: number,
  hi: number,
) {
  path?.setAttribute(
    'd',
    data
      .map(
        (v, i) =>
          (i ? 'L' : 'M') +
          ((i * 400) / (data.length - 1)).toFixed(1) +
          ' ' +
          (101 - ((v - lo) * 96) / (hi - lo)).toFixed(1),
      )
      .join(''),
  )
}
function update() {
  const m = meter,
    el = (id: string) => document.getElementById(id)
  function label(id: string, s: string) {
    const item = el(id)
    if (item && item.textContent !== s) item.textContent = s
  }
  const hz = performance.now() - lastAudioTime < 180 ? m?.hz : null
  const pitch = hz ? midiPitch(hz) : null,
    note = Math.round(pitch || 0),
    ct = Math.round(((pitch || 0) - note) * 100)
  label(
    'note',
    pitch === null
      ? ''
      : 'C C♯ D D♯ E F F♯ G G♯ A A♯ B'.split(' ')[note % 12] +
          (Math.floor(note / 12) - 1),
  )
  label(
    'cents',
    pitch === null
      ? ''
      : ct === 0
        ? 'In tune'
        : (ct > 0 ? '+' : '−') + Math.abs(ct) + ' ct',
  )
  el('needle')?.setAttribute(
    'd',
    pitch === null ? '' : 'M' + (55 + ct) + ' 3v18',
  )
  label(
    'cpu',
    m
      ? 'CPU ' +
          (m.cpu + m.appCPU).toFixed(1) +
          '% · DSP ' +
          m.dsp.toFixed(1) +
          '%'
      : '',
  )
  for (const div of document.querySelectorAll<HTMLElement>('.node')) {
    if (div.classList.contains('off')) {
      div.style.removeProperty('--signal')
      continue
    }
    const id = div.dataset.id,
      v =
        id === 'input'
          ? m?.input
          : id === 'output'
            ? m?.output
            : m?.nodes.find((n) => n.id === id)?.peak
    drawSignal(
      div,
      opts.waves ? m?.nodes.find((n) => n.id === id)?.wave : undefined,
      waveRange,
    )
    div.style.setProperty(
      '--signal',
      String(opts.waves ? Math.min(1, Math.sqrt(v || 0) * 2) : 0),
    )
  }
  const overload = m?.clipPeak ?? 0
  const clipping = overload > 1
  const warning = clipping
    ? 'Output clipping · ' + db(overload) + ' · Lower Output gain in Rig'
    : ''
  const badge = el('outputClip')
  if (badge) {
    badge.hidden = !clipping
    badge.title = warning
  }
  label('clipInfo',warning)
  const v = d.selected === 'input' ? m?.input : m?.preClip ?? m?.output
  label('peak', d.selected === 'output' && clipping ? 'Clip · ' + db(overload) : db(v))
  if (el('bar'))
    el('bar')!.style.width =
      Math.max(0, Math.min(100, (1 + Math.log10(v || 1e-5) / 3) * 100)) + '%'
  if (m) {
    const n = m.nodes.find((n) => n.id === d.selected)
    label('moduleDsp', n ? ' · DSP ' + n.dsp.toFixed(2) + '%' : '')
    if (opts.waves) label('level', db(n?.peak))
    const trace = document.querySelector<SVGPathElement>('#wave')
    if (trace) {
      const values = n?.wave ?? []
      plot(
        trace,
        values.map((v) => Math.max(-waveRange, Math.min(waveRange, v))),
        -waveRange,
        waveRange,
      )
      label(
        'rangeLimit',
        values.some((v) => Math.abs(v) > waveRange)
          ? 'Outside display range'
          : '',
      )
    }
    label(
      'actual',
      ((d.selected === 'output' && m.outputRate) || m.rate) +
        ' Hz · ' +
        ((d.selected === 'output' && m.outputBlock) || m.block) +
        ' frames · ' +
        m.xruns +
        ' xruns',
    )
  }
}
async function poll(token: number) {
  if (token !== requestId || !running) return
  try {
    const result = await api.meters()
    if (token !== requestId) return
    if (!result.live)
      throw Error('Audio disconnected. Check your devices and restart audio.')
    const point = result.pitches?.at(-1)
    pitchFrame = point?.frame ?? (result.pitches ? pitchFrame : result.frames)
    if (point) result.hz = singleHz(point)
    if (result.frames !== lastFrames) {
      lastFrames = result.frames
      lastAudioTime = performance.now()
    }
    if (performance.now() - lastAudioTime > 10000)
      throw Error(
        'Audio stopped responding. Reconnect your device and restart audio.',
      )
    meter = result
    publishAudio(meter, { ...opts })
    update()
    requestAnimationFrame(() => poll(token))
  } catch (e) {
    if (token === requestId) {
      await audio(null)
      audioError = String(e).replace(/^.*Error: /, '')
      notice(audioError)
    }
  }
}
async function audio(settings: Options | null) {
  if (busy) return false
  busy = true
  audioError = ''
  refresh()
  try {
    const next = settings && safeStart(opts, settings)
    if (next) await flushRig()
    const token = ++requestId
    pitchFrame = 0
    lastFrames = -1
    running = null
    meter = undefined
    publishAudio(null, null)
    update()
    await api.audio(next)
    running = next
    if (next) {
      Object.assign(opts, next)
      try {
        localStorage.setItem('audioDevices', JSON.stringify(connection(next)))
        localStorage.audioFormatVersion = '2'
        migrateFormat = false
      } catch {
        notice('Audio active, but device settings could not be saved.')
      }
      publishAudio(null, { ...next })
      void poll(token)
    }
    return true
  } catch (e) {
    audioError = String(e).replace(/^.*Error: /, '')
    notice(audioError)
    return false
  } finally {
    busy = false
    refresh()
  }
}
export function WavesButton() {
  const [at, open] = useState<{ x: number; y: number } | null>(null)
  const menu = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    function context(e: MouseEvent) {
      if (!(e.target instanceof Element)) return
      const target =
        e.target.closest('#waves') ||
        (opts.waves &&
          e.target.closest('.node:has(.art canvas),#trace:has(#wave)'))
      if (!target) return
      e.preventDefault()
      open({ x: e.clientX, y: e.clientY })
    }
    document.addEventListener('contextmenu', context)
    return () => document.removeEventListener('contextmenu', context)
  }, [])
  useLayoutEffect(() => {
    const box = menu.current
    if (!box || !at) return
    box.style.left =
      Math.max(8, Math.min(at.x, innerWidth - box.offsetWidth - 8)) + 'px'
    box.style.top =
      Math.max(8, Math.min(at.y, innerHeight - box.offsetHeight - 8)) + 'px'
    box.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus()
    function dismiss(e: PointerEvent) {
      if (!box?.contains(e.target as Node)) open(null)
    }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [at])
  function close() {
    open(null)
    button.current?.focus({ preventScroll: true })
  }
  return (
    <>
      <button
        className="pill"
        id="waves"
        ref={button}
        title={`Wave range ±${waveRange} · Right-click to change`}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault()
            const rect = e.currentTarget.getBoundingClientRect()
            open({ x: rect.left, y: rect.bottom + 5 })
          }
        }}
        disabled={busy}
        aria-pressed={opts.waves}
        onClick={async () => {
          try {
            const waves = !opts.waves
            if (running) await api.monitor({ ...opts, waves })
            opts.waves = waves
            localStorage.waves = waves ? 'on' : 'off'
            update()
            refresh()
          } catch (e) {
            notice(e)
          }
        }}
      >
        Waves {opts.waves ? 'on' : 'off'}
      </button>
      {at &&
        createPortal(
          <div
            ref={menu}
            id="waveRange"
            className="choices"
            role="menu"
            aria-label="Wave range"
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Escape' || e.key === 'Tab') {
                close()
                return
              }
              const buttons = Array.from(
                e.currentTarget.querySelectorAll('button'),
              )
              const i = buttons.indexOf(e.target as HTMLButtonElement)
              if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault()
                buttons[
                  (i + buttons.length + (e.key === 'ArrowUp' ? -1 : 1)) %
                    buttons.length
                ].focus()
              }
            }}
          >
            <small>WAVE RANGE</small>
            {ranges.map((v) => (
              <button
                key={v}
                role="menuitemradio"
                aria-checked={waveRange === v}
                onClick={() => {
                  waveRange = v
                  localStorage.waveRange = String(v)
                  close()
                  update()
                  refresh()
                }}
              >
                ±{v}
                <small>{1 / v}×</small>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}
export function Tuner() {
  return (
    <div id="pitch" title="Input tuner">
      <span id="note" className="key" />
      <svg width="110" height="24" viewBox="0 0 110 24">
        {Array.from({ length: 21 }, (_, i) => {
          const h = i === 10 ? 12 : i % 5 ? 4 : 8
          return (
            <path
              key={i}
              d={'M' + (5 + i * 5) + ' ' + (12 - h / 2) + 'v' + h}
              stroke="#808292"
            />
          )
        })}
        <path id="needle" stroke="#b39be4" strokeWidth="2" />
      </svg>
      <span id="cents" className="ct" />
    </div>
  )
}
function Calibrate() {
  const [measuring, measure] = useState(false)
  const [target, suggest] = useState<number>()
  const trim = opts.inputGain
  useEffect(() => {
    if (!measuring) return
    const start = performance.now()
    const session = requestId
    let peak = 0,
      frames = meter?.frames
    const timer = window.setInterval(() => {
      if (meter && frames !== meter.frames) {
        frames = meter.frames
        peak = Math.max(peak, meter.input)
      }
      if (session !== requestId || trim !== opts.inputGain) {
        measure(false)
        return
      }
      if (performance.now() - start < 5000) return
      measure(false)
      const next = suggestedTrim(peak, trim)
      if (next === null)
        notice(
          peak >= 0.98 * 10 ** (trim / 20)
            ? 'Input clipping. Lower the hardware gain and retry.'
            : 'Signal too quiet. Check the input and play firmly.',
        )
      else suggest(next)
    }, 16)
    return () => clearInterval(timer)
  }, [measuring, trim])
  useEffect(() => suggest(undefined), [trim])
  return (
    <div className="ioActions">
      <button
        disabled={measuring}
        onClick={() => {
          suggest(undefined)
          measure(true)
        }}
      >
        {measuring ? 'Play firmly for 5 s…' : 'Measure input'}
      </button>
      {target !== undefined && (
        <button
          className="pill"
          onClick={async () => {
            try {
              await api.monitor({ ...opts, inputGain: target })
              opts.inputGain = target
              suggest(undefined)
              refresh()
            } catch (e) {
              notice(e)
            }
          }}
        >
          Apply {target} dB
        </button>
      )}
    </div>
  )
}
let pendingOutput: ((ready: boolean) => void) | undefined
export function requestOutput() {
  if (running?.output && !busy) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    pendingOutput?.(false)
    pendingOutput = resolve
    openAudio()
  })
}
export function AudioSettings() {
  const [opened, open] = useState(false)
  useEffect(() => {
    function show() {
      open(true)
    }
    window.addEventListener('phrase:audio', show)
    return () => window.removeEventListener('phrase:audio', show)
  }, [])
  return (
    <>
      <button
        id="audioV"
        title={
          'Audio settings · ' + (audioError || (running ? 'Active' : 'Offline'))
        }
        aria-label="Audio settings"
        aria-haspopup="dialog"
        aria-expanded={opened}
        data-state={audioError ? 'error' : running ? 'active' : 'idle'}
        onClick={() => open(true)}
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          aria-hidden="true"
        >
          <path d="M3 8h5m4 0h9M3 16h10m4 0h4" />
          <circle cx="10" cy="8" r="2.4" />
          <circle cx="15" cy="16" r="2.4" />
        </svg>
        <span id="outputClip" hidden>CLIP</span>
      </button>
      {opened && (
        <AudioDialog
          close={(ready) => {
            open(false)
            pendingOutput?.(ready === true)
            pendingOutput = undefined
          }}
        />
      )}
    </>
  )
}

function AudioDialog({ close }: { close: (ready?: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState({ ...opts })
  const [devices, setDevices] = useState<Device[]>([])
  const [scanning, setScanning] = useState(true)
  const [error, setError] = useState('')
  async function scan(first = false) {
    setScanning(true)
    setError('')
    try {
      const found = await api.devices()
      setDevices(found)
      setDraft((prev) =>
        fitFormat(found, prev, first && migrateFormat && !!prev.output),
      )
    } catch (e) {
      setDevices([])
      setError(String(e))
    } finally {
      setScanning(false)
    }
  }
  useLayoutEffect(() => {
    dialog.current!.showModal()
    void scan(true)
  }, [])
  const {
    input,
    rates,
    blocks,
    outputRate,
    issue: deviceIssue,
  } = available(devices, draft)
  const issue =
    deviceIssue ||
    (pendingOutput && !draft.output
      ? 'Choose an output to load the backing track.'
      : '')
  function field(
    name: string,
    key: 'input' | 'output' | 'channel' | 'rate' | 'block',
    values: (string | number)[],
  ) {
    const device = key === 'input' || key === 'output'
    return (
      <label>
        {name}
        <select
          aria-label={name}
          value={draft[key]}
          disabled={busy || scanning}
          onChange={(e) => {
            const value = e.target.value
            setDraft(
              device
                ? switchDevice(devices, draft, key, value)
                : { ...draft, [key]: Number(value) },
            )
          }}
        >
          {!values.includes(draft[key]) && (
            <option disabled value={draft[key]}>
              {draft[key] || (key === 'input' ? 'Select input' : 'Unavailable')}
            </option>
          )}
          {values.map((v) => (
            <option key={v} value={v}>
              {v || 'Meters only'}
            </option>
          ))}
        </select>
      </label>
    )
  }
  const changed =
    JSON.stringify(connection(opts)) !== JSON.stringify(connection(draft)) ||
    (running && running.outputRate !== outputRate)
  const split =
    !!draft.output && (draft.output !== draft.input || input?.separate)
  const conversionText =
    !scanning && !issue && conversion(draft.rate, outputRate)
  const activeConversion =
    running &&
    changed &&
    !scanning &&
    conversion(running.rate, running.outputRate ?? 0)
  return (
    <dialog
      ref={dialog}
      className="shellAudio"
      aria-labelledby="audioTitle"
      onCancel={() => close()}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return
        const box = e.currentTarget.getBoundingClientRect()
        if (
          e.clientX < box.left ||
          e.clientX > box.right ||
          e.clientY < box.top ||
          e.clientY > box.bottom
        )
          close()
      }}
    >
      <div className="flex">
        <h2 id="audioTitle">Audio</h2>
        <button aria-label="Close audio settings" onClick={() => close()}>
          ×
        </button>
      </div>
      <div className="flex">
        <small>ALL RIGS · {running ? 'ACTIVE' : 'OFFLINE'}</small>
        <button disabled={busy || scanning} onClick={() => scan()}>
          {scanning ? 'Scanning…' : 'Rescan'}
        </button>
      </div>
      {field(
        'Input',
        'input',
        devices.filter((x) => x.inputs).map((x) => x.name),
      )}
      {field('Output', 'output', [
        '',
        ...devices.filter((x) => x.outputs).map((x) => x.name),
      ])}
      {field(
        'Input channel',
        'channel',
        Array.from({ length: input?.inputs ?? 0 }, (_, i) => i + 1),
      )}
      {field(split ? 'Input buffer' : 'Buffer', 'block', blocks)}
      {field(split ? 'Input rate (Hz)' : 'Rate (Hz)', 'rate', rates)}
      {activeConversion && activeConversion !== conversionText && (
        <small>Active · {activeConversion}</small>
      )}
      {conversionText && (
        <span className="audioConversion" aria-live="polite">
          {running && changed ? 'Selected · ' : ''}
          {conversionText}
        </span>
      )}
      {draft.input === 'NUX NGA-8BT' && (
        <label>
          Dry out · mute direct
          <input
            type="checkbox"
            disabled={busy}
            checked={draft.pedal}
            onChange={(e) => setDraft({ ...draft, pedal: e.target.checked })}
          />
        </label>
      )}
      <div role="status">
        <strong id="clipInfo" />
        {error ||
          (!scanning && issue) ||
          audioError ||
          ui.error ||
          ui.pathWarning ||
          (running
            ? 'Changing devices restarts audio and clears playback.'
            : 'Lower speaker volume before starting.')}
      </div>
      <div className="flex">
        {running && (
          <button className="pill" disabled={busy} onClick={() => audio(null)}>
            Stop audio
          </button>
        )}
        <button
          className="pill dark"
          disabled={
            busy || scanning || !!issue || !!ui.error || (!!running && !changed)
          }
          onClick={async () => {
            if (await audio({ ...opts, ...connection(draft), outputRate }))
              close(!!draft.output)
          }}
        >
          {busy
            ? 'Connecting…'
            : running
              ? 'Apply devices'
              : draft.output
                ? 'Start audio'
                : 'Start meters'}
        </button>
      </div>
    </dialog>
  )
}

function IO({ n }: { n: Block }) {
  const input = n.id === 'input',
    gain = input ? 'inputGain' : 'outputGain',
    max = input ? 12 : 0
  return (
    <>
      <div>
        <small>AUDIO · {running ? 'ACTIVE' : 'OFFLINE'}</small>
        <h2>{models[n.model].name}</h2>
        <span className="ioNote" id="actual">
          {running ? 'Waiting for input…' : 'Open Audio settings to connect.'}
        </span>
      </div>
      <div className="ioMeter">
        <div className="label">
          Peak <output id="peak">—</output>
        </div>
        <div className="meter">
          <i id="bar" style={{ width: 0 }} />
        </div>
        <div className="params">
          <label>
            <div>
              {input ? 'Input' : 'Output'} gain{' '}
              <output>{display(opts[gain], 'dB')}</output>
            </div>
            <input
              type="range"
              disabled={busy}
              min={-60}
              max={max}
              value={opts[gain]}
              style={
                {
                  '--v': (100 * (opts[gain] + 60)) / (max + 60) + '%',
                } as React.CSSProperties
              }
              onChange={(e) => {
                opts[gain] = +e.target.value
                if (running) api.monitor(opts).catch(notice)
                refresh()
              }}
            />
          </label>
        </div>
        {input && running && <Calibrate key={requestId} />}
      </div>
    </>
  )
}
function Trace({ n }: { n: Block }) {
  const [preview, set] = useState<Preview>()
  const off = n.bypass || n.mute
  const live = !off && !!running && opts.waves
  useEffect(() => {
    let current = true
    set(undefined)
    if (!off && !live && effect(n) && !ui.error)
      api
        .preview(n.id)
        .then((p) => {
          if (current) set(p)
        })
        .catch(() => {})
    return () => {
      current = false
    }
  }, [n.id, off, live, ui.revision, ui.error])
  useLayoutEffect(() => {
    if (!preview || live) return
    const lo = Math.min(-0.01, ...preview.input, ...preview.output),
      hi = Math.max(0.01, ...preview.input, ...preview.output)
    plot(document.querySelector('#dry'), preview.input, lo, hi)
    plot(document.querySelector('#wet'), preview.output, lo, hi)
  }, [preview, live])
  if (off)
    return (
      <div>
        <div className="axis">{n.mute ? 'MUTED' : 'BYPASS'}</div>
        <svg id="trace" viewBox="0 0 400 105" preserveAspectRatio="none">
          <path d="M0 52.5H400" stroke="#999" strokeDasharray="6 4" />
        </svg>
      </div>
    )
  return (
    <div>
      <div className="axis">
        {live
          ? 'LIVE OUTPUT'
          : preview
            ? preview.kind.toUpperCase() + ' RESPONSE'
            : 'SIGNAL'}
        <span id="level">{live ? '—' : preview ? 'MODEL' : 'Unavailable'}</span>
      </div>
      <svg
        id="trace"
        viewBox="0 0 400 105"
        preserveAspectRatio="none"
        fill="none"
        strokeWidth="1.8"
      >
        {live ? (
          <path id="wave" stroke="var(--c)" />
        ) : (
          preview && (
            <>
              <path id="dry" stroke="#aaa" opacity=".55" />
              <path id="wet" stroke="var(--c)" />
            </>
          )
        )}
      </svg>
      <div className="legend">
        {live && (
          <>
            <span title="Right-click the waveform to change range">
              ±{waveRange} · {1 / waveRange}×
            </span>
            <span id="rangeLimit" />
          </>
        )}
        {!live && preview && (
          <>
            Input / Output{' '}
            <span>
              {Number(preview.x[0].toFixed(2))} –{' '}
              {Number(preview.x.at(-1)!.toFixed(2))} {preview.unit}
            </span>
          </>
        )}
      </div>
    </div>
  )
}
export function Panel({ n }: { n: Block }) {
  const m = models[n.model],
    base = useRef<Rig | undefined>(undefined)
  const options = compatibleModels(n.model)
  const names = new Set<string>(),
    duplicate = new Set<string>()
  for (const { name } of options) {
    if (names.has(name)) duplicate.add(name)
    names.add(name)
  }
  const labels = options.map(({ name, id }) =>
    duplicate.has(name) ? name + ' · ' + id : name,
  )
  return (
    <div
      id="desk"
      style={
        {
          '--c': color(n) === 'var(--merged)' ? '#bec6da' : color(n),
        } as React.CSSProperties
      }
    >
      {terminal(n) ? (
        <IO n={n} />
      ) : (
        <>
          <div>
            <small>
              {m.category.toUpperCase()}
              <span id="moduleDsp" />
            </small>
            <h2>
              {options.length ? (
                <Choice
                  id="moduleModel"
                  value={labels[options.indexOf(m)]}
                  list={labels}
                  hint="Changing the model resets this module’s parameters in all snapshots."
                  onPick={(_, index) => changeModel(n.id, options[index].id)}
                />
              ) : (
                m.name
              )}
            </h2>
            <div className="actions flex">
              {effect(n) && (
                <button
                  id="bypass"
                  className={n.bypass ? 'off' : ''}
                  onClick={() =>
                    change(
                      (r) =>
                        (r.nodes.find((v) => v.id === n.id)!.bypass =
                          !n.bypass),
                    )
                  }
                >
                  {n.bypass ? 'Enable' : 'Bypass'}
                </button>
              )}
              <button
                onClick={() =>
                  change(
                    (r) => (r.nodes.find((v) => v.id === n.id)!.mute = !n.mute),
                  )
                }
              >
                {n.mute ? 'Unmute' : 'Mute'}
              </button>
              {effect(n) && (
                <button
                  id="resetModule"
                  title="Restore this module’s default parameters in the current snapshot. Bypass and mute stay unchanged."
                  disabled={
                    !m.parameters.some((p) => p.initial !== n.params[p.id])
                  }
                  onClick={() => resetModule(n.id)}
                >
                  Reset
                </button>
              )}
              <button onClick={() => remove(n)}>Remove</button>
            </div>
          </div>
          <Trace n={n} />
          <div
            className="params"
            style={
              {
                '--cols': m.parameters.length > 3 ? 2 : 1,
              } as React.CSSProperties
            }
          >
            {['parametric-eq', 'graphic-eq', 'peak-limiter'].includes(m.id) && (
              <span className="ioNote" style={{ gridColumn: '1/-1' }}>
                {m.id === 'parametric-eq'
                  ? 'Auto trim may reduce Level to keep combined boost within +18 dB. Peaks can still clip.'
                  : m.id === 'graphic-eq'
                    ? 'Band boosts add up. Lower Level if output clips.'
                    : 'Ceiling limits sample peaks only. True peaks and later effects can exceed it.'}
              </span>
            )}
            {m.parameters.map((p, i) => (
              <React.Fragment key={p.id}>
                {m.parameters.length >= 12 && i % 6 === 0 && (
                  <small style={{ gridColumn: '1/-1' }}>
                    CONTROLS {i + 1}–{Math.min(m.parameters.length, i + 6)}
                  </small>
                )}
                <label>
                  <div>
                    {p.name}
                    <output>{display(n.params[p.id], p.unit)}</output>
                  </div>
                  <input
                    type="range"
                    aria-label={p.name}
                    aria-valuetext={display(n.params[p.id], p.unit)}
                    min={p.min}
                    max={p.max}
                    step={
                      p.max - p.min > 200 ? 1 : p.max - p.min > 10 ? 0.1 : 0.01
                    }
                    value={n.params[p.id]}
                    style={
                      {
                        '--v':
                          (100 * (n.params[p.id] - p.min)) / (p.max - p.min) +
                          '%',
                      } as React.CSSProperties
                    }
                    onPointerDown={() => (base.current = d.r)}
                    onPointerUp={() => (base.current = undefined)}
                    onBlur={() => (base.current = undefined)}
                    onChange={(e) =>
                      setParam(n, p.id, +e.target.value, base.current)
                    }
                  />
                </label>
              </React.Fragment>
            ))}
            {!m.parameters.length && (
              <span className="ioNote">
                Both outputs share the same signal.
              </span>
            )}
          </div>
        </>
      )}
    </div>
  )
}
