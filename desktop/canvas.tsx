import {
  descriptions,
  favoriteModuleIds,
  groupedModules,
} from './shell-catalog.ts'
import React, { memo, useLayoutEffect, useRef, useState } from 'react'
import {
  type Point,
  type Block,
  type Edge,
  models,
  terminal,
  effect,
  connect,
  detach,
  insert,
  block,
  arrange,
} from './graph.ts'
import {
  api,
  notice,
  d,
  ui,
  refresh,
  change,
  find,
  setParam,
  clone,
} from './state.ts'
import { wave } from './art.ts'
const icons: Record<string, string> = {
  input: 'M3 12H7L10 4L14 20L17 12H21',
  output: 'M3 9H7L13 4V20L7 15H3ZM17 8Q21 12 17 16',
  splitter: 'M2 12H8L15 5H22M8 12L15 19H22',
  mixer: 'M3 7H21M3 17H21M8 4V10M16 14V20',
}
export function color(n: Block, i = 0): string {
  if (n.model === 'input') return 'var(--a)'
  if (n.model === 'mixer') return 'var(--merged)'
  const edge = d.r.edges.find((e) => e[2] === n.id)
  if (n.model === 'splitter' && i) {
    let source = edge
    while (source) {
      const parent = find(source[0])
      if (parent.model === 'mixer') break
      if (parent.model === 'splitter')
        return color(parent, source[1]) === 'var(--third)'
          ? 'var(--b)'
          : 'var(--third)'
      source = d.r.edges.find((e) => e[2] === parent.id)
    }
    return 'var(--b)'
  }
  return edge ? color(find(edge[0]), edge[1]) : 'var(--idle)'
}
const Art = memo(function Art({
  model,
  values,
}: {
  model: string
  values: string
}) {
  const m = models[model],
    p: number[] = JSON.parse(values)
  const t =
    ({ amp: 'Amp', cabinet: 'Cabinet' } as Record<string, string>)[
      m.category
    ] || m.name.replace(/^(Soft |Hard )/, '')
  if (t === 'Amp') p.splice(1, 0, 50)
  while (p.length < 6) p.push(50)
  // Only numeric path coordinates and fixed SVG markup come from the drawing functions.
  return (
    <div className="art" dangerouslySetInnerHTML={{ __html: wave({ t, p }) }} />
  )
})

function Shape({ n }: { n: Block }) {
  if (effect(n))
    return (
      <Art
        model={n.model}
        values={JSON.stringify(
          models[n.model].parameters.map(
            (p) => (100 * (n.params[p.id] - p.min)) / (p.max - p.min),
          ),
        )}
      />
    )
  return (
    <div className="glyph">
      <svg viewBox="0 0 158 148" strokeWidth="2">
        <circle cx="79" cy="74" r="22" />
        <path
          transform="translate(67 62)"
          stroke="white"
          fill="none"
          d={icons[n.model]}
        />
      </svg>
    </div>
  )
}
// Keep all signal segments in board coordinates. Artwork can animate independently.
function Conductor({ n }: { n: Block }) {
  const off = n.mute || n.bypass
  const stroke = off ? 'var(--inactive)' : color(n)
  const category = models[n.model].category
  const inset = category === 'amp' ? 21 : category === 'cabinet' ? 39 : 0
  const mixer = n.model === 'mixer'
  function branch(i: number) {
    if (off) return stroke
    if (!mixer) return color(n, i)
    const upstream = d.r.edges.find((e) => e[2] === n.id && e[3] === i)
    return upstream ? color(find(upstream[0]), upstream[1]) : 'var(--idle)'
  }
  return (
    <g
      className="conductor"
      data-for={n.id}
      stroke={stroke}
      transform={
        `translate(${n.x} ${n.y})` +
        (mixer ? ' translate(158 0) scale(-1 1)' : '')
      }
    >
      {terminal(n) ? (
        <path d={n.id === 'input' ? 'M79 74H158' : 'M0 74H79'} />
      ) : effect(n) ? (
        <path
          d={inset ? `M0 74H${inset}M${158 - inset} 74H158` : 'M0 74H158'}
        />
      ) : (
        <>
          <path d="M0 74H79" />
          <path d="M79 74C110 74 107 45 158 45" stroke={branch(0)} />
          <path d="M79 74C110 74 107 103 158 103" stroke={branch(1)} />
        </>
      )}
    </g>
  )
}
const port = (n: Block, out: boolean, i: number) => ({
  x: n.x + (out ? 158 : 0),
  y: n.y + (n.model === (out ? 'splitter' : 'mixer') ? 45 + 58 * i : 74),
})
function curve(a: Point, b: Point) {
  const k = Math.max(28, Math.abs(a.x - b.x) * 0.48)
  return 'M' + [a.x, a.y] + ' C' + [a.x + k, a.y, b.x - k, b.y, b.x, b.y]
}
function ports(n: Block, out: boolean) {
  return n.model === (out ? 'input' : 'output')
    ? [0]
    : terminal(n)
      ? []
      : n.model === (out ? 'splitter' : 'mixer')
        ? [0, 1]
        : [0]
}
export const display = (v: number, u: string) =>
  (u === 'dB' && v > 0 ? '+' : '') +
  Number(v.toFixed(2)) +
  (['%', ':1', ''].includes(u) ? '' : ' ') +
  u
let cancel: (() => void) | undefined
export function stop() {
  cancel?.()
}
export function drag(
  move: (e: PointerEvent) => void,
  end: () => void,
  abort = () => {},
) {
  function clear() {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('blur', quit)
    window.removeEventListener('pointercancel', quit)
    cancel = undefined
  }
  function up() {
    clear()
    end()
  }
  function quit() {
    clear()
    abort()
  }
  cancel = quit
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('blur', quit)
  window.addEventListener('pointercancel', quit)
}
function readStars(): string[] {
  try {
    const ids = JSON.parse(localStorage.moduleFavorites || '[]')
    if (Array.isArray(ids))
      return favoriteModuleIds(
        Object.values(models),
        ids.filter((id) => typeof id === 'string'),
      )
  } catch {}
  return []
}
function Star() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 2 15 8.5 22 9.5 17 14.5 18 22 12 18.5 6 22 7 14.5 2 9.5 9 8.5Z" />
    </svg>
  )
}
function Catalog({
  place,
  moving,
}: {
  place: (
    e: React.PointerEvent<HTMLButtonElement>,
    n: Block,
    fresh: boolean,
  ) => void
  moving: boolean
}) {
  const [query, search] = useState('')
  const [stars, setStars] = useState(readStars)
  const [only, filter] = useState(false)
  const [closed, collapse] = useState<string[]>([])
  const [manage, show] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const aside = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    function dismiss(event: PointerEvent) {
      if (!aside.current?.contains(event.target as Node)) {
        ui.lib = null
        refresh()
      }
    }
    window.addEventListener('pointerdown', dismiss)
    return () => window.removeEventListener('pointerdown', dismiss)
  }, [])
  const visible = groupedModules(
    Object.values(models),
    query,
    only ? new Set(stars) : undefined,
  )
  return (
    <aside
      ref={aside}
      id="lib"
      aria-label="Modules"
      className={moving ? 'dragging' : ''}
    >
      <div className="label">
        <b>Modules</b>
        <button
          aria-label="Close modules"
          onClick={() => {
            ui.lib = null
            refresh()
          }}
        >
          ×
        </button>
      </div>
      <input
        autoFocus
        id="search"
        aria-label="Search modules"
        placeholder="Search modules"
        value={query}
        onChange={(e) => {
          search(e.target.value)
          collapse([])
          list.current!.scrollTop = 0
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter')
            list.current?.querySelector<HTMLButtonElement>('.item')?.click()
        }}
      />
      <div className="catalogActions">
        <button
          aria-pressed={only}
          onClick={() => {
            filter(!only)
            collapse([])
          }}
        >
          <Star /> Favorites
        </button>
        <button aria-expanded={manage} onClick={() => show(!manage)}>
          Manage models
        </button>
      </div>
      {manage && (
        <div className="catalogManage">
          Add trusted .nam or mono cabinet .wav files, then restart Phrase.
          <button
            className="pill"
            onClick={() => api.modelsFolder().catch(notice)}
          >
            Open models folder
          </button>
        </div>
      )}
      <div id="list" ref={list}>
        {!visible.length && <p role="status">No matching modules</p>}
        {visible.map(([title, items]) => {
          const expanded = !closed.includes(title)
          return (
            <section key={title}>
              <button
                className="category"
                aria-expanded={expanded}
                onClick={() =>
                  collapse(
                    expanded
                      ? [...closed, title]
                      : closed.filter((t) => t !== title),
                  )
                }
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 16 16"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  fill="none"
                  aria-hidden="true"
                >
                  <path d={expanded ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'} />
                </svg>
                {title}
                <small>{items.length}</small>
              </button>
              {expanded && (
                <div className="catalogCells">
                  {items.map((m) => {
                    const starred = stars.includes(m.id)
                    return (
                      <div key={m.id}>
                        <button
                          className="item"
                          title={descriptions[m.id]}
                          aria-description={descriptions[m.id]}
                          onPointerDown={(e) => {
                            if (!e.button) place(e, block(m.id), true)
                          }}
                          onClick={(e) => {
                            if (e.detail) return
                            const n = Object.assign(block(m.id), ui.lib)
                            d.selected = n.id
                            ui.lib = null
                            change((r) => r.nodes.push(n))
                          }}
                        >
                          <svg
                            width="21"
                            height="21"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            aria-hidden="true"
                          >
                            <path
                              d={
                                icons[m.id] ??
                                catalogPaths[m.category] ??
                                icons.input
                              }
                            />
                          </svg>
                          {m.name}
                        </button>
                        <button
                          className="catalogStar"
                          title={'Favorite ' + m.name}
                          aria-pressed={starred}
                          onClick={() => {
                            const next = starred
                              ? stars.filter((id) => id !== m.id)
                              : [...stars, m.id]
                            setStars(next)
                            try {
                              localStorage.moduleFavorites =
                                JSON.stringify(next)
                            } catch {
                              notice('Favorites could not be saved.')
                            }
                          }}
                        >
                          <Star />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          )
        })}
      </div>
    </aside>
  )
}
const catalogPaths: Record<string, string> = {
  amp: 'M2 5h20v15H2zM2 10h20M5 7.5h2m2 0h2m2 0h2',
  cabinet: 'M4 3h16v18H4zM12 6a6 6 0 1 1 0 12 6 6 0 1 1 0-12',
  drive: 'M1 17h6l2-10h6l2 10h6',
  filter: 'M2 18h4Q8 18 10 7T14 7Q16 18 18 18h4',
  eq: icons.mixer,
  dynamics: 'M2 20L12 10l10-4M2 10h11',
  modulation: 'M1 12Q6 0 12 12T23 12',
  delay: 'M3 2v20M9 5v14M15 8v8M21 10v4',
  reverb: 'M3 5v14M7 3v18M11 5v14M15 7v10M19 9v6',
}
export function Canvas() {
  const r = d.r,
    ref = useRef<HTMLDivElement>(null)
  const [[w, h], size] = useState([900, 300])
  const [moving, setMove] = useState<Block>(),
    [line, setLine] = useState<{ a: Point; b: Point; target?: string }>(),
    [hit, setHit] = useState(-1)
  useLayoutEffect(() => {
    const obs = new ResizeObserver(([e]) => {
      size([e.contentRect.width, e.contentRect.height])
    })
    obs.observe(ref.current!)
    return () => obs.disconnect()
  }, [])
  const xs = r.nodes.map((n) => n.x),
    ys = r.nodes.map((n) => n.y),
    l = Math.min(...xs),
    t = Math.min(...ys),
    width = Math.max(...xs) - l + 158,
    height = Math.max(...ys) - t + 148
  const z = Math.min(1.45, (w - 64) / width, (h - 42) / height)
  const view = (!ui.live && d.view) || {
    x: (w - width * z) / 2 - l * z,
    y: (h - height * z) / 2 - t * z,
    scale: z,
  }
  const { scale: s, x, y } = view
  // Use screen coordinates because labels and quick controls scale independently.
  function positionQuick(node: HTMLElement) {
    const box = node.querySelector<HTMLElement>('.quick')
    if (!box || !box.offsetWidth) return
    const view = ref.current!.getBoundingClientRect()
    const bounds = node.getBoundingClientRect()
    const label = node.querySelector('.name')!.getBoundingClientRect()
    const { width, height } = box.getBoundingClientRect()
    const clamp = (v: number, lo: number, hi: number) =>
      Math.max(lo + 6, Math.min(v, hi - 6))
    let left = (bounds.left + bounds.right - width) / 2
    let top = label.bottom + 12
    let side = 'below'
    if (top + height > view.bottom - 6) {
      top = bounds.top - 22 - height
      side = 'above'
      if (top < view.top + 6) {
        const right = view.right - bounds.right >= bounds.left - view.left
        left = right ? bounds.right + 10 : bounds.left - width - 10
        top = label.bottom - height
        side = right ? 'right' : 'left'
      }
    }
    box.dataset.side = side
    box.style.left =
      (clamp(left, view.left, view.right - width) - bounds.left) / s + 'px'
    box.style.top =
      (clamp(top, view.top, view.bottom - height) - bounds.top) / s + 'px'
  }
  useLayoutEffect(() => {
    const node = ref.current?.querySelector<HTMLElement>(
      '.node:hover, .node:has(.adjust)',
    )
    if (node) positionQuick(node)
  }, [w, h, s, x, y, r])
  function point(e: { clientX: number; clientY: number }) {
    const b = ref.current!.getBoundingClientRect()
    return { x: (e.clientX - b.left - x) / s, y: (e.clientY - b.top - y) / s }
  }
  function zoom(k: number) {
    const scale = Math.min(3, Math.max(0.03, s * k))
    d.view = {
      scale,
      x: w / 2 + ((x - w / 2) * scale) / s,
      y: h / 2 + ((y - h / 2) * scale) / s,
    }
    refresh()
  }
  function pan(e: React.PointerEvent) {
    if (ui.live) return
    drag(
      (v) => {
        d.view = {
          scale: s,
          x: x + v.clientX - e.clientX,
          y: y + v.clientY - e.clientY,
        }
        refresh()
      },
      () => {},
    )
  }
  function cable(e: React.PointerEvent, n: Block, out: boolean, i: number) {
    e.stopPropagation()
    const start = port(n, out, i)
    let edge: Edge | undefined
    drag(
      (v) => {
        const el = document.elementFromPoint(v.clientX, v.clientY),
          id = el?.closest<HTMLElement>('.node')?.dataset.id
        const dest = id && find(id),
          p = point(v)
        let end = p,
          target
        edge = undefined
        if (dest) {
          const direct = el?.closest<HTMLElement>('.port')?.dataset
          const cost = (j: number) =>
            Math.abs(port(dest, !out, j).y - p.y) +
            (r.edges.some((f) =>
              out ? f[2] === id && f[3] === j : f[0] === id && f[1] === j,
            )
              ? 1e6
              : 0)
          const j =
            direct?.out === String(!out)
              ? Number(direct.i)
              : ports(dest, !out).sort((a, b) => cost(a) - cost(b))[0]
          if (j != null) {
            end = port(dest, !out, j)
            edge = out ? [n.id, i, dest.id, j] : [dest.id, j, n.id, i]
            target = dest.id + !out + j
          }
        }
        setLine({ a: out ? start : end, b: out ? end : start, target })
      },
      () => {
        setLine(undefined)
        if (edge) change((r) => connect(r, edge!))
      },
      () => setLine(undefined),
    )
  }
  function place(e: React.PointerEvent, n: Block, fresh = false) {
    if (ui.live) return
    e.stopPropagation()
    const copy = !fresh && e.altKey && !terminal(n),
      start = point(e)
    let moved = false,
      k = -1
    const item = clone(n)
    if (copy) item.id = crypto.randomUUID()
    function clear() {
      setMove(undefined)
      setHit(-1)
    }
    drag(
      (v) => {
        const p = point(v)
        if (
          !moved &&
          Math.hypot(v.clientX - e.clientX, v.clientY - e.clientY) < 4
        )
          return
        moved = true
        item.x = fresh ? p.x - 79 : n.x + p.x - start.x
        item.y = fresh ? p.y - 74 : n.y + p.y - start.y
        k = Number(
          document
            .elementsFromPoint(v.clientX, v.clientY)
            .find((el) => el.matches('.hit'))
            ?.getAttribute('data-index') ?? -1,
        )
        setMove({ ...item })
        setHit(k)
      },
      () => {
        clear()
        if (fresh && !moved) {
          Object.assign(
            item,
            ui.lib ?? { x: (w / 2 - x) / s - 79, y: (h / 2 - y) / s - 74 },
          )
        }
        if (fresh || moved) {
          change((g) => {
            if (fresh || copy) g.nodes.push(item)
            else
              Object.assign(
                g.nodes.find((v) => v.id === item.id)!,
                item,
              )
            if (!terminal(item) && k >= 0) insert(g, item.id, r.edges[k])
            else if (!terminal(item) && e.shiftKey) detach(g, item.id)
          })
        }
        d.selected = item.id
        ui.lib = null
        refresh()
      },
      clear,
    )
  }
  function toggle(n: Block) {
    change((r) => {
      const v = r.nodes.find((v) => v.id === n.id)!
      v.bypass = !v.bypass
    })
  }
  function open(p?: Point) {
    const center = { x: (w / 2 - x) / s - 79, y: (h / 2 - y) / s - 74 }
    if (!p) {
      const candidates = [center]
      for (let dy = 1; dy < 5; dy++)
        for (const sign of [1, -1])
          for (let dx = -2; dx <= 2; dx++)
            candidates.push({
              x: center.x + dx * 190,
              y: center.y + sign * dy * 162,
            })
      p = candidates.find(
        (a) =>
          a.y * s + y > 0 &&
          (a.y + 148) * s + y < h &&
          a.x * s + x > 245 &&
          (a.x + 158) * s + x < w &&
          !r.nodes.some(
            (b) => Math.abs(a.x - b.x) < 158 && Math.abs(a.y - b.y) < 148,
          ),
      )
    }
    ui.lib = p || center
    refresh()
  }
  useLayoutEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        !ui.live &&
        !ui.modal &&
        !document.querySelector('dialog[open],.choices') &&
        e.key === '/' &&
        !(e.target instanceof HTMLInputElement)
      ) {
        e.preventDefault()
        open()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const visible = moving
    ? [...r.nodes.filter((n) => n.id !== moving.id), moving]
    : r.nodes
  const at = (id: string) => (moving?.id === id ? moving : find(id))
  return (
    <>
      <div id="stage">
        <div
          ref={ref}
          id="view"
          onPointerDown={(e) => {
            if (e.button === 0) pan(e)
          }}
          onDoubleClick={(e) => {
            if (!ui.live && e.target === ref.current) {
              const p = point(e)
              open({ x: p.x - 79, y: p.y - 74 })
            }
          }}
          onWheel={(e) => {
            if (!ui.live) zoom(Math.exp(-e.deltaY * 0.002))
          }}
        >
          <div
            id="board"
            className={[
              s < 0.75 ? 'small' : '',
              line ? 'connecting' : '',
              ui.ports ? 'pinned' : '',
            ].join(' ')}
            style={
              {
                transform:
                  'translate(' + x + 'px,' + y + 'px) scale(' + s + ')',
                '--unit': Math.min(2.15, 1 / s),
              } as React.CSSProperties
            }
          >
            <svg id="wires" width="1" height="1">
              {r.edges.map(([a, i, b, j], k) => {
                const path = curve(port(at(a), true, i), port(at(b), false, j))
                return (
                  <g key={k}>
                    <path stroke={color(find(a), i)} d={path} />
                    {!ui.live && (
                      <path
                        className={'hit ' + (k === hit ? 'dropWire' : '')}
                        data-index={k}
                        d={path}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => change((g) => g.edges.splice(k, 1))}
                      />
                    )}
                  </g>
                )
              })}
              {visible.map((n) => (
                <Conductor key={n.id} n={n} />
              ))}
              {line && (
                <path
                  className="preview"
                  stroke="var(--ink)"
                  d={curve(line.a, line.b)}
                />
              )}
            </svg>
            {visible.map((n) => {
              const m = models[n.model],
                off = n.bypass || n.mute,
                quick = m.parameters.slice(0, 3)
              return (
                <div
                  key={n.id}
                  data-id={n.id}
                  onMouseEnter={(e) => positionQuick(e.currentTarget)}
                  onPointerDown={(e) => {
                    if (e.button === 0) place(e, n)
                  }}
                  className={[
                    'node voice',
                    !ui.live && d.selected === n.id ? 'selected' : '',
                    off ? 'off' : '',
                    moving === n ? 'moving' : '',
                  ].join(' ')}
                  style={
                    {
                      left: n.x,
                      top: n.y,
                      '--path': off ? 'var(--inactive)' : color(n),
                    } as React.CSSProperties
                  }
                >
                  <Shape key={off ? 'off' : 'on'} n={n} />
                  <span className="name">{m.name}</span>
                  {ui.live ? (
                    effect(n) && (
                      <button className="liveSwitch" onClick={() => toggle(n)}>
                        <span>{n.mute ? 'MUTED' : off ? 'BYPASS' : 'ON'}</span>
                      </button>
                    )
                  ) : (
                    <>
                      {effect(n) && (
                        <button
                          className="power"
                          title="Bypass"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => toggle(n)}
                        >
                          {n.bypass ? 'BYPASS' : '⏻'}
                        </button>
                      )}
                      {quick.length > 0 && (
                        <div className="quick">
                          {quick.map((p) => (
                            <button
                              key={p.id}
                              onPointerDown={(e) => {
                                e.stopPropagation()
                                if (e.button !== 0) return
                                const box = e.currentTarget.parentElement!
                                box.classList.add('adjust')
                                const release = () =>
                                  box.classList.remove('adjust')
                                drag(
                                  (v) =>
                                    setParam(
                                      n,
                                      p.id,
                                      Math.min(
                                        p.max,
                                        Math.max(
                                          p.min,
                                          +(
                                            n.params[p.id] +
                                            ((e.clientY - v.clientY) *
                                              (p.max - p.min)) /
                                              (v.shiftKey ? 1200 : 150)
                                          ).toFixed(3),
                                        ),
                                      ),
                                      r,
                                    ),
                                  release,
                                  release,
                                )
                              }}
                            >
                              <span>{p.name}</span>
                              <span>{display(n.params[p.id], p.unit)}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      {[true, false].map((out) =>
                        ports(n, out).map((i) => {
                          const a = port(n, out, i)
                          return (
                            <button
                              key={String(out) + i}
                              data-out={out}
                              data-i={i}
                              aria-label={
                                (out ? 'Output ' : 'Input ') + (i + 1)
                              }
                              className={
                                'port ' +
                                (line?.target === n.id + out + i
                                  ? 'target'
                                  : '')
                              }
                              style={{ left: a.x - n.x, top: a.y - n.y }}
                              onPointerDown={(e) => cable(e, n, out, i)}
                            />
                          )
                        }),
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
        </div>
        {ui.lib && !ui.live && <Catalog place={place} moving={!!moving} />}
      </div>
      <div className="cap">
        <div className="flex tools">
          <button
            id="addModule"
            aria-expanded={!!ui.lib}
            className="pill dark"
            onClick={() => open()}
          >
            ＋ Module
          </button>
          <button
            id="ports"
            aria-pressed={ui.ports}
            onClick={() => {
              ui.ports = !ui.ports
              refresh()
            }}
          >
            Ports
          </button>
        </div>
        {(ui.error || ui.pathWarning) && (
          <small id="hint" className="warn" role="status">
            {ui.error || ui.pathWarning}
          </small>
        )}
        <small id="cpu" />
        <div className="flex tools" id="viewTools">
          <button id="minus" aria-label="Zoom out" onClick={() => zoom(0.84)}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 8H13" stroke="currentColor" strokeWidth="2" />
            </svg>
          </button>
          <small>{Math.round(s * 100)}%</small>
          <button id="plus" aria-label="Zoom in" onClick={() => zoom(1.19)}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 8H13M8 3V13" stroke="currentColor" strokeWidth="2" />
            </svg>
          </button>
          <button
            id="fit"
            aria-label="Fit"
            title="Fit the whole rig without moving modules"
            onClick={() => {
              d.view = undefined
              refresh()
            }}
          >
            <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
              <path
                d="M3 8V3h5m4 0h5v5m0 4v5h-5m-4 0H3v-5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              />
            </svg>
            <span>Fit</span>
          </button>
          <button
            title="Arrange modules and fit the whole rig"
            onClick={() => {
              d.view = undefined
              change(arrange)
              refresh()
            }}
          >
            Auto Layout
          </button>
        </div>
      </div>
    </>
  )
}
