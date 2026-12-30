export type Param = {
  id: string
  name: string
  min: number
  max: number
  initial: number
  unit: string
}
export type Model = {
  id: string
  name: string
  category: string
  parameters: Param[]
}
export const models: Record<string, Model> = {}
export function register(list: Model[]) {
  for (const m of list) models[m.id] = m
  for (const [id, name] of Object.entries({
    input: 'Guitar In',
    output: 'Output',
    splitter: 'Splitter',
    mixer: 'Mixer',
  }))
    models[id] = {
      id,
      name,
      category: 'routing',
      parameters:
        id === 'mixer'
          ? [
              {
                id: 'balance',
                name: 'Balance',
                min: 0,
                max: 1,
                initial: 0.5,
                unit: '',
              },
            ]
          : [],
    }
}
export type Point = { x: number; y: number }
export type Tone = {
  id: string
  model: string
  params: Record<string, number>
  mute: boolean
  bypass: boolean
}
export type Block = Point & Tone
export type Edge = [string, number, string, number]
export type Rig = {
  version: 1
  id: string
  name: string
  nodes: Block[]
  edges: Edge[]
  active: number
  scenes: { id?: string; name: string; tone: Tone[] }[]
}
export type Patch = {
  version: number
  output: string
  nodes: {
    id: string
    model: string
    a: string
    b?: string
    params?: Record<string, number>
    balance?: number
    bypass?: boolean
    mute?: boolean
  }[]
}
export const terminal = (n: Block) => ['input', 'output'].includes(n.model)
export const effect = (n: Block) => models[n.model].category !== 'routing'
export function compatibleModels(model: string): Model[] {
  const category = models[model]?.category
  if (category !== 'amp' && category !== 'cabinet') return []
  return Object.values(models).filter((m) => m.category === category)
}
export function defaultParams(model: string) {
  return Object.fromEntries(
    models[model].parameters.map((p) => [p.id, p.initial]),
  )
}
export function block(model: string, id: string = crypto.randomUUID()): Block {
  return {
    model,
    id,
    x: 0,
    y: 0,
    mute: false,
    bypass: false,
    params: defaultParams(model),
  }
}
export function capture(r: Rig) {
  return r.nodes
    .filter((n) => !terminal(n))
    .map(({ x, y, ...t }) => structuredClone(t))
}
export function recall(r: Rig, tone: Tone[]) {
  for (const n of r.nodes) {
    const t = tone.find((t) => t.id === n.id && t.model === n.model)
    if (t) Object.assign(n, structuredClone(t))
  }
}
export function connect(r: Rig, e: Edge) {
  const [a, i, b, j] = e
  const edges = r.edges.filter(
    (f) => !((a === f[0] && i === f[1]) || (b === f[2] && j === f[3])),
  )
  const seen = new Set([b])
  for (const id of seen) for (const f of edges) if (f[0] === id) seen.add(f[2])
  if (seen.has(a)) throw Error('Feedback loop blocked')
  r.edges = [...edges, e]
}
export function detach(r: Rig, id: string) {
  const before = r.edges.filter((e) => e[2] === id),
    after = r.edges.filter((e) => e[0] === id)
  r.edges = r.edges.filter((e) => e[0] !== id && e[2] !== id)
  if (before.length === 1 && after.length === 1)
    connect(r, [before[0][0], before[0][1], after[0][2], after[0][3]])
}
export function insert(r: Rig, id: string, [a, i, b, j]: Edge) {
  if (a === id || b === id) return
  detach(r, id)
  connect(r, [a, i, id, 0])
  connect(r, [id, 0, b, j])
}
export function patch(r: Rig): Patch {
  const source = (id: string, i = 0) => {
    const edge = r.edges.find((e) => e[2] === id && e[3] === i)
    if (!edge) throw Error('Incomplete path')
    return edge[0]
  }
  const output = source('output')
  const nodes = r.nodes
    .filter((n) => !terminal(n))
    .map((n) => {
      const { id, model, mute, bypass, params } = n
      const a = source(id)
      if (!r.edges.some((e) => e[0] === id)) throw Error('Disconnected module')
      return {
        id,
        model,
        a,
        mute,
        ...(effect(n)
          ? { params, bypass }
          : model === 'mixer'
            ? { b: source(id, 1), balance: params.balance }
            : {}),
      }
    })
  return { version: 1, nodes, output }
}
// An unfinished branch outside the Output path belongs in the saved document,
// but must not prevent the connected part from playing.
export function livePatch(r: Rig): { doc?: Patch; warning: string } {
  const connected = new Set(['output'])
  const visit = (id: string): boolean => {
    if (id === 'input') return true
    const node = r.nodes.find((n) => n.id === id)
    if (!node) return false
    for (let port = 0; port < (node.model === 'mixer' ? 2 : 1); port++) {
      const source = r.edges.find((e) => e[2] === id && e[3] === port)?.[0]
      if (!source) return false
      if (connected.has(source)) continue
      connected.add(source)
      if (!visit(source)) return false
    }
    return true
  }
  if (!visit('output')) return { warning: 'Incomplete path · Guitar muted' }
  const nodes = r.nodes.filter((n) => connected.has(n.id))
  return {
    doc: patch({ ...r, nodes }),
    warning:
      nodes.length === r.nodes.length
        ? ''
        : 'Incomplete path · Unconnected modules ignored',
  }
}

export const silentPatch: Patch = {
  version: 1,
  output: 'silent',
  nodes: [{ id: 'silent', model: 'splitter', a: 'input', mute: true }],
}

export function arrange(r: Rig) {
  const done = new Set<string>(),
    columns = new Map<number, Block[]>()
  function rank(n: Block): number {
    if (done.has(n.id)) return n.x
    const parents = r.edges.filter((e) => e[2] === n.id)
    const x = Math.max(
      0,
      ...parents.map((e) => rank(r.nodes.find((v) => v.id === e[0])!) + 216),
    )
    done.add(n.id)
    n.x = x
    if (!columns.has(x)) columns.set(x, [])
    columns.get(x)!.push(n)
    return x
  }
  r.nodes.forEach(rank)
  for (const [, group] of [...columns].sort(([a], [b]) => a - b)) {
    for (const n of group) {
      const sources = r.edges.filter((e) => e[2] === n.id)
      if (sources.length)
        n.y =
          sources.reduce((sum, [id, i]) => {
            const p = r.nodes.find((v) => v.id === id)!
            return sum + p.y + (p.model === 'splitter' ? (i - 0.5) * 200 : 0)
          }, 0) / sources.length
    }
    group
      .sort((a, b) => a.y - b.y)
      .forEach((n, i) => (n.y = (i - (group.length - 1) / 2) * 200))
  }
}
export function rig(
  name: string,
  p: Patch = { version: 1, output: 'input', nodes: [] },
): Rig {
  const r: Rig = {
    version: 1,
    id: name.toLowerCase().replaceAll(' ', '-'),
    name,
    active: 0,
    scenes: [],
    nodes: [block('input', 'input')],
    edges: [],
  }
  function link(a: string, b: string, j = 0) {
    r.edges.push([a, r.edges.some((e) => e[0] === a) ? 1 : 0, b, j])
  }
  for (const v of p.nodes) {
    const n = block(v.model, v.id)
    Object.assign(n.params, v.params)
    if (v.balance != null) n.params.balance = v.balance
    n.bypass = !!v.bypass
    n.mute = !!v.mute
    r.nodes.push(n)
    link(v.a, v.id)
    if (v.b) link(v.b, v.id, 1)
  }
  r.nodes.push(block('output', 'output'))
  link(p.output, 'output')
  arrange(r)
  r.scenes.push({ name: 'Default', tone: capture(r) })
  return r
}
// Each snapshot drives the same capture at a different level. Compensate
// after the model so a loud chord stays comparable when switching.
export function factoryRig(name: string, p: Patch) {
  const r = rig(name, p)
  if (name === 'Mono') {
    r.scenes[0].name = 'Touch'
    for (const [name, gain, master] of [
      ['Edge', -9, 6],
      ['Sustain', 0, 5],
    ] as const) {
      const tone = capture(r)
      const amp = tone.find((n) => n.id === 'amp')!
      Object.assign(amp.params, { gain, master })
      r.scenes.push({ name, tone })
    }
  }
  return r
}
export function parallel(triple = false) {
  const nodes: Patch['nodes'] = []
  function chain(a: string, ...list: string[]) {
    for (const model of list) {
      const id = 'n' + nodes.length
      nodes.push({ id, a, model })
      a = id
    }
    return a
  }
  function mix(a: string, b: string) {
    const id = chain(a, 'mixer')
    nodes.at(-1)!.b = b
    return id
  }
  const fork = chain(
    'input',
    triple ? 'noise-gate' : 'soft-overdrive',
    'splitter',
  )
  let output: string
  if (triple) {
    const top = chain(
      fork,
      'soft-overdrive',
      'clean-amp',
      'open-1x12',
      'chorus',
      'room-reverb',
    )
    const second = chain(fork, 'splitter')
    const mid = chain(
      second,
      'hard-distortion',
      'crunch-amp',
      'closed-4x12',
      'three-band-eq',
      'tape-delay',
    )
    const bottom = chain(
      second,
      'compressor',
      'tremolo',
      'clean-amp',
      'open-1x12',
      'hall-reverb',
    )
    output = mix(top, mix(mid, bottom))
  } else
    output = chain(
      mix(chain(fork, 'chorus'), chain(fork, 'tape-delay')),
      'clean-amp',
      'open-1x12',
    )
  const r = rig(triple ? 'Triple Current' : 'Parallel Bloom', {
    version: 1,
    nodes,
    output,
  })
  if (triple) {
    for (const n of r.nodes) {
      const i = Number(n.id.slice(1))
      if (i >= 2 && i <= 6) {
        n.x += 216
        n.y = -200
      }
      if (i === 7 || i === 18) n.y = 100
      if (i >= 8 && i < 18) n.y = i < 13 ? 0 : 200
    }
  }
  r.scenes[0].name = 'Bloom'
  const rhythm = capture(r)
  for (const n of rhythm)
    if (['delay', 'reverb', 'modulation'].includes(models[n.model].category))
      n.bypass = true
  r.scenes.push({ name: 'Rhythm', tone: rhythm })
  return r
}

// Drafts may have open ports, but must be safe to lay out and recall.
export function validDraft(r: Rig): boolean {
  try {
    if (
      typeof r.name !== 'string' ||
      !r.name ||
      !Array.isArray(r.nodes) ||
      !Array.isArray(r.edges) ||
      !Array.isArray(r.scenes) ||
      !r.scenes[r.active]
    )
      return false
    const byId = new Map(r.nodes.map((n) => [n.id, n]))
    if (
      byId.size !== r.nodes.length ||
      byId.get('input')?.model !== 'input' ||
      byId.get('output')?.model !== 'output'
    )
      return false
    function sound(n: Tone) {
      return (
        typeof n.id === 'string' &&
        typeof n.bypass === 'boolean' &&
        typeof n.mute === 'boolean' &&
        models[n.model].parameters.every(
          (p) =>
            Number.isFinite(n.params[p.id]) &&
            n.params[p.id] >= p.min &&
            n.params[p.id] <= p.max,
        )
      )
    }
    if (
      !r.nodes.every(
        (n) =>
          sound(n) &&
          Number.isFinite(n.x) &&
          Number.isFinite(n.y) &&
          (!terminal(n) || n.model === n.id),
      )
    )
      return false
    if (
      !r.scenes.every(
        (s) =>
          typeof s.name === 'string' &&
          Array.isArray(s.tone) &&
          s.tone.every(sound),
      )
    )
      return false
    const check = { ...r, edges: [] as Edge[] }
    for (const e of r.edges) {
      const [a, i, b, j] = e,
        from = byId.get(a)!,
        to = byId.get(b)!
      if (
        !from ||
        !to ||
        a === 'output' ||
        b === 'input' ||
        !(i === 0 || (i === 1 && from.model === 'splitter')) ||
        !(j === 0 || (j === 1 && to.model === 'mixer'))
      )
        return false
      connect(check, e)
    }
    return check.edges.length === r.edges.length
  } catch {
    return false
  }
}
