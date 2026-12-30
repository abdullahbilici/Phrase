import { useEffect, useRef, useLayoutEffect } from 'react'
import { getAudio } from './v2.ts'
import {
  history,
  noteName,
  envelope,
  punchEnvelope,
  PitchView,
  pitchRows,
} from './jam-model.ts'

function surface(canvas: HTMLCanvasElement) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight
  const ratio = Math.min(2, devicePixelRatio)
  if (
    canvas.width !== Math.round(w * ratio) ||
    canvas.height !== Math.round(h * ratio)
  ) {
    canvas.width = Math.round(w * ratio)
    canvas.height = Math.round(h * ratio)
  }
  const g = canvas.getContext('2d')!
  g.setTransform(ratio, 0, 0, ratio, 0, 0)
  g.clearRect(0, 0, w, h)
  const css = getComputedStyle(canvas)
  return {
    g,
    w,
    h,
    line: css.getPropertyValue('--line'),
    accent: css.getPropertyValue('--a'),
    muted: css.getPropertyValue('--jam-muted'),
  }
}

export function Bloom({ id, scene }: { id: string; scene: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    const idx = Array.from(id).reduce(
      (n, char) => (31 * n + char.charCodeAt(0)) % 997,
      0,
    )
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let last = 0,
      ribbonClock = 0,
      level = 0,
      signature = '',
      request = 0
    function paint(now: number) {
      request = requestAnimationFrame(paint)
      if (now - last < 32) return
      const m = getAudio().meters
      const signal =
        m?.live && m.input > 0.0001 ? Math.max(m.input, m.output) : 0
      const elapsed = Math.min(64, now - last) / 1000
      last = now
      level =
        reduced.matches || !signal
          ? 0
          : Math.max(
              Math.min(1, Math.sqrt(signal) * 2),
              level * Math.exp(-elapsed * 5),
            )
      if (level > 0.02) ribbonClock += elapsed * (0.25 + level * 2)
      const dark = !!canvas.closest('.night')
      const key = [
        canvas.clientWidth,
        canvas.clientHeight,
        devicePixelRatio,
        dark,
        ribbonClock,
      ].join('/')
      if (key === signature) return
      signature = key
      const { g, w: width, h: height } = surface(canvas)
      g.translate(width / 2, height / 2)
      const { sin, cos, PI } = Math,
        rig = idx % 4,
        phase = 1.35 + ribbonClock * 0.53 + scene * 1.9 + idx * 0.79
      const drive = level
      const pulse = 1 + 0.13 * drive
      const count = width < 660 ? 38 : 52,
        steps = 360
      const radius = width * 0.374,
        high = height * 0.327
      const shape = []
      for (let k = 0; k <= steps; k++) {
        let t = (k * PI * 2) / steps,
          s = sin(t),
          c = cos(t)
        const wave = sin((3 + rig) * t + phase),
          warp = cos((2 + rig) * t - phase * 0.72)
        const twist = (2 + rig) * t + phase * 0.62 + 0.35 * wave + scene * 0.36
        const fold = 0.5 + 0.5 * cos(2 * t + phase * 0.43)
        const x =
          radius *
          (c * (1 + 0.042 * wave + 0.036 * warp) +
            0.028 * sin(2 * t - phase) +
            0.025 * rig * s)
        const y =
          high *
          (s * (1 + 0.085 * warp) +
            0.098 * sin((3 + rig) * t + phase) +
            [0.15, -0.22, 0.06, -0.1][rig] * c)
        const thickness = (0.84 + 0.16 * fold) * pulse
        shape.push({ x, y, c, s, thickness, twist })
      }
      for (let i = 0; i < count; i++) {
        const v = (2 * i) / (count - 1) - 1
        g.beginPath()
        for (let k = 0; k <= steps; k++) {
          const { x, y, c, s, thickness, twist } = shape[k]
          const z = twist + v * 0.48,
            curve = sin(z) * v + 0.32 * (v * v - 0.3) * cos(z)
          const dx = thickness * (curve * 0.2 * c + 0.06 * v * cos(z) * s)
          const dy =
            thickness * ((curve * 0.23 + 0.055 * v) * s + 0.34 * v * cos(z) * c)
          g.lineTo(x + radius * dx, y + high * dy)
        }
        g.closePath()
        g.strokeStyle = dark
          ? 'rgba(255,' +
            Math.round(114 + (v + 1) * 25) +
            ',' +
            Math.round(69 + (v + 1) * 29) +
            ',' +
            (0.48 + 0.24 * Math.abs(v)) +
            ')'
          : 'rgba(210,69,20,' + (0.38 + 0.2 * Math.abs(v)) + ')'
        g.lineWidth = width < 680 ? 0.72 : 0.86
        g.stroke()
      }
    }
    request = requestAnimationFrame(paint)
    return () => cancelAnimationFrame(request)
  }, [id, scene])
  return <canvas className="jam-bloom" aria-hidden ref={ref} />
}

export function Pitch({ wide, toggle }: { wide: boolean; toggle: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null),
    readout = useRef<HTMLSpanElement>(null)
  const view = useRef(new PitchView())
  useLayoutEffect(() => {
    const canvas = ref.current!
    let request = 0,
      idleKey = ''
    function draw(now: number) {
      request = requestAnimationFrame(draw)
      const { meters: m, pitches } = getAudio()
      if (!m?.live) {
        const key = [
          canvas.clientWidth,
          canvas.clientHeight,
          devicePixelRatio,
          !!canvas.closest('.night'),
        ].join('/')
        if (key === idleKey) return
        idleKey = key
      } else idleKey = ''
      const { g, w, h, line, accent, muted } = surface(canvas)
      const rate = m?.rate || 1
      const frame = view.current.advance(
        now,
        m?.frames ?? 0,
        m?.live ? rate : 0,
      )
      const { trace, current, tips, latest } = history(
        m?.live ? pitches : [],
        frame,
        rate,
      )
      const voices = latest.map((p) => p.midi)
      const top = wide ? 54 : 0
      const height = Math.max(1, h - top)
      const { center, spacing, columns } = view.current.layout(
        voices,
        height,
        wide,
      )
      const gutter = 42 + 34 * (columns - 1)
      const y = (midi: number) => top + height / 2 + (center - midi) * spacing
      g.save()
      g.beginPath()
      g.rect(0, top, w, height)
      g.clip()
      const x = (age: number) => 42 + (w - 49) * (1 - Math.max(0, age) / 8)
      g.font = (wide ? 14 : 11) + 'px monospace'
      g.textBaseline = 'middle'
      g.fillStyle = muted
      g.strokeStyle = line
      for (const n of pitchRows(center, height, spacing)) {
        const label = noteName(n)
        const row = y(n)
        const bounds = g.measureText(label)
        const margin = Math.min(
          row - top - bounds.actualBoundingBoxAscent,
          h - row - bounds.actualBoundingBoxDescent,
        )
        if (margin < 1) continue
        const fade = Math.min(1, margin / 4)
        g.globalAlpha = fade * (2 - fade)
        g.fillText(label, (n % columns) * 34, row)
        g.beginPath()
        g.moveTo(gutter, row)
        g.lineTo(w, row)
        g.stroke()
      }
      // Wider label gutters must never change the horizontal time scale.
      g.globalAlpha = 1
      g.beginPath()
      g.rect(gutter, top, Math.max(0, w - gutter), height)
      g.clip()
      g.beginPath()
      g.setLineDash([3, 5])
      for (let i = 0; i <= 8; i++) {
        g.moveTo(x(i), top)
        g.lineTo(x(i), h)
      }
      g.stroke()
      g.setLineDash([])
      g.beginPath()
      g.strokeStyle = accent
      g.lineWidth = 2.5
      g.lineCap = 'round'
      for (const p of trace) {
        const start = p.from ?? p
        g.moveTo(x(start.age), y(start.midi))
        g.lineTo(x(p.age), y(p.midi))
      }
      g.stroke()
      for (const tip of tips) {
        g.beginPath()
        g.arc(x(tip.age), y(tip.midi), 4, 0, 2 * Math.PI)
        g.fillStyle = accent
        g.fill()
      }
      g.restore()
      const note = current === null ? null : Math.round(current)
      const cents =
        current === null ? 0 : Math.round((current - Math.round(current)) * 100)
      const label =
        tips.length > 1
          ? tips.map((p) => noteName(Math.round(p.midi))).join(' · ')
          : note === null
            ? ''
            : noteName(note) + '  ' + (cents > 0 ? '+' : '') + cents + ' cents'
      if (readout.current)
        readout.current.classList.toggle('jam-hidden', !wide && tips.length < 2)
      if (readout.current && readout.current.textContent !== label)
        readout.current.textContent = label
      if (wide) {
        g.strokeStyle = muted
        g.lineWidth = 1
        g.beginPath()
        for (let i = -25; i <= 25; i++) {
          const size = i === 0 ? 19 : i % 5 ? 5 : 11
          g.moveTo(w / 2 + i * 6, 24 - size)
          g.lineTo(w / 2 + i * 6, 24 + size)
        }
        g.stroke()
        if (note !== null) {
          g.fillStyle = accent
          g.fillRect(w / 2 + 3 * cents - 2, 3, 4, 42)
        }
      }
    }
    request = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(request)
  }, [wide])
  return (
    <button
      className="jam-monitor"
      aria-expanded={wide}
      title={wide ? 'Exit full screen · Esc' : 'Expand live pitch'}
      onClick={toggle}
    >
      <span>
        <b>Live pitch</b>
        <small>8 s</small>
        <span ref={readout} className={wide ? '' : 'jam-hidden'} />
        <svg
          aria-hidden
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path
            d={
              wide
                ? 'M9 3v6H3m18 0h-6V3M3 15h6v6m6 0v-6h6'
                : 'M3 9V3h6M15 3h6v6M3 15v6h6M15 21h6v-6'
            }
          />
        </svg>
      </span>
      <canvas ref={ref} aria-hidden />
    </button>
  )
}

type WaveProps = {
  zoom?: number
  left?: number
  peaks?: number[]
  span: number
  start: number
  length: number
  position?: number
  wrap?: boolean
  punch?: { peaks: number[]; start: number; length: number }
}
export function Wave({
  zoom = 1,
  left = 0,
  peaks,
  span,
  start,
  length,
  position,
  wrap = false,
  punch,
}: WaveProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  const redraw = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const canvas = ref.current!
    function paint() {
      const { g, w, h, line, accent, muted } = surface(canvas)
      if (!w || !h) return
      g.strokeStyle = line
      g.beginPath()
      const divisions = 12 * 2 ** Math.floor(Math.log2(zoom))
      for (
        let i = Math.ceil(left * divisions);
        i <= (left + 1 / zoom) * divisions;
        i++
      ) {
        const x = (i / divisions - left) * zoom * w
        g.moveTo(x, 0)
        g.lineTo(x, h)
      }
      g.moveTo(0, h / 2)
      g.lineTo(w, h / 2)
      g.stroke()
      if (!peaks?.length && !punch) return
      const bins = envelope(
        peaks ?? [],
        Math.ceil(w * zoom),
        span,
        start,
        length,
        wrap,
      )
      if (punch)
        punchEnvelope(bins, punch.peaks, span, punch.start, punch.length, wrap)
      const gradient = g.createLinearGradient(0, 0, w, 0)
      const split =
        position === undefined
          ? 1
          : Math.max(0, Math.min(1, (position / span - left) * zoom))
      gradient.addColorStop(split, accent)
      gradient.addColorStop(split, muted)
      g.fillStyle = gradient
      for (let i = 0; i < w; i++) {
        const height = h * Math.sqrt(bins[i + Math.floor(left * w * zoom)])
        if (height) g.fillRect(i, (h - height) / 2, 1, height)
      }
    }
    redraw.current = paint
    paint()
  }, [peaks, span, start, length, position, wrap, punch, zoom, left])
  useLayoutEffect(() => {
    const canvas = ref.current!
    const paint = () => redraw.current()
    const resize = new ResizeObserver(paint)
    resize.observe(canvas)
    const theme = new MutationObserver(paint)
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    })
    return () => {
      resize.disconnect()
      theme.disconnect()
    }
  }, [])
  return <canvas ref={ref} aria-hidden />
}
