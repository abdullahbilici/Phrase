import type { AudioBridge, PitchPoint, TransportState } from './v2.ts'
import {
  type Rig,
  type Tone,
  type Block,
  type Point,
  type Patch,
  type Model,
  register,
  compatibleModels,
  defaultParams,
  factoryRig,
  validDraft,
  livePatch,
  silentPatch,
  terminal,
  detach,
  capture,
  recall,
} from './graph.ts'
export type Device = {
  name: string
  inputs: number
  outputs: number
  separate?: boolean
  inputRates?: number[]
  outputRates?: number[]
  inputBlocks?: number[]
  outputBlocks?: number[]
  rates: number[]
  blocks: number[]
}
export type Options = {
  outputRate?: number
  input: string
  output: string
  rate: number
  block: number
  channel: number
  inputGain: number
  outputGain: number
  pedal: boolean
  waves: boolean
}
export type Meters = {
  outputRate?: number
  outputBlock?: number
  pitches?: PitchPoint[]
  transport?: TransportState
  live: boolean
  rate: number
  block: number
  frames: number
  input: number
  output: number
  hz: number | null
  dsp: number
  cpu: number
  appCPU: number
  preClip?: number
  clipPeak?: number
  clippedFrames?: number
  xruns: number
  nodes: { id: string; peak: number; dsp: number; wave: number[] }[]
}
export type Preview = {
  kind: string
  input: number[]
  output: number[]
  x: number[]
  unit: string
}
declare global {
  interface Window {
    phrase: AudioBridge & {
      init(): Promise<{
        models: Model[]
        factory: Record<string, Patch>
        saved: Rig[]
        errors: string[]
      }>
      modelsFolder(): Promise<void>
      save(r: Rig): Promise<void>
      dirty(v: boolean): Promise<void>
      apply(p: Patch): Promise<void>
      set(data: { id: string; param: string; value: number }): Promise<void>
      preview(id: string): Promise<Preview>
      devices(): Promise<Device[]>
      audio(opts: Options | null): Promise<void>
      meters(): Promise<Meters>
      monitor(o: Options): Promise<void>
    }
  }
}
export const api = window.phrase,
  json = JSON.stringify,
  clone = structuredClone
// Model choice belongs to the rig. Snapshot and comparison tones keep their
// own switches, but parameters from another model are never interchangeable.
function forModel(tone: Tone, model: string): Tone {
  return tone.model === model
    ? tone
    : { ...tone, model, params: defaultParams(model) }
}
function syncSnapshots(r: Rig) {
  const current = capture(r)
  for (const [i, scene] of r.scenes.entries()) {
    scene.id ??= crypto.randomUUID()
    if (i === r.active) scene.tone = current
    else {
      const prior = new Map(scene.tone.map((t) => [t.id, t]))
      scene.tone = current.map((t) => {
        const previous = prior.get(t.id)
        return previous ? forModel(previous, t.model) : clone(t)
      })
    }
  }
}
function fingerprint(r: Rig) {
  return json({ ...r, edges: [...r.edges].sort() })
}
export class Draft {
  r: Rig
  past: Rig[] = []
  future: Rig[] = []
  bank = 0
  other: ReturnType<typeof capture>
  selected: string
  saved?: Rig
  private signature = ''
  // A module added after Save has no settings in the saved snapshot yet.
  private added = new Map<string, Tone>()
  trackAdded(next: Rig) {
    const known = new Set(this.r.nodes.map((n) => n.id))
    for (const t of next.scenes[next.active].tone) {
      if (!known.has(t.id) && !this.added.has(t.id))
        this.added.set(t.id, clone(t))
    }
  }
  remember(r: Rig) {
    this.saved = clone(r)
    this.signature = fingerprint(r)
  }
  view?: Point & { scale: number }
  constructor(r: Rig, saved = true) {
    this.r = r
    // Older files can contain a newer audible tone than their active snapshot.
    syncSnapshots(r)
    if (saved) this.remember(r)
    this.selected = 'input'
    this.other = capture(r)
  }
  replace(next: Rig) {
    const byId = new Map(next.nodes.map((n) => [n.id, n.model]))
    this.other = this.other.map((tone) =>
      forModel(tone, byId.get(tone.id) ?? tone.model),
    )
    this.r = next
  }
  savedScene(i: number) {
    const scene = this.r.scenes[i]
    const saved = this.saved?.scenes.find((s) => s.id === scene?.id)
    if (!saved) return
    const previous = new Map(saved.tone.map((t) => [t.id, t]))
    return {
      ...saved,
      tone: scene.tone.map((t) =>
        forModel(previous.get(t.id) ?? this.added.get(t.id) ?? t, t.model),
      ),
    }
  }
  modified(i: number) {
    const saved = this.savedScene(i)
    const scene = this.r.scenes[i]
    return (
      !saved ||
      saved.name !== scene.name ||
      json(saved.tone) !== json(scene.tone)
    )
  }
  get dirty() {
    return fingerprint(this.r) !== this.signature
  }
}
export const library = new Map<string, Draft>()
export let d: Draft
const builtins = new Map<string, Rig>()
let scan = 0

// Only reconcile the picker. Never choose, reapply audio, or replace edits
// that were saved while the library was reading the filesystem.
export function beginRigRefresh() {
  const ticket = ++scan
  const before = new Map([...library].map(([id, draft]) => [id, draft.saved]))
  return ({ saved, errors }: { saved: Rig[]; errors: string[] }) => {
    if (ticket !== scan) return
    if (!Array.isArray(saved) || !Array.isArray(errors))
      throw Error('Incomplete library scan')
    const warnings = [...errors]
    const available = new Map(builtins)
    for (const r of saved) {
      if (r?.id && validDraft(r)) available.set(r.id, r)
      else warnings.push(r?.id || 'Invalid rig')
    }
    for (const id of new Set([...library.keys(), ...available.keys()])) {
      const current = library.get(id)
      if (
        current &&
        (current === d || current.saved !== before.get(id) || current.dirty)
      )
        continue
      const source = available.get(id)
      if (!source) {
        library.delete(id)
        continue
      }
      if (current && fingerprint(source) === fingerprint(current.r)) continue
      const next = clone(source)
      // Preserve undo, compare and viewport for unchanged legacy files
      // whose scene IDs were first assigned by this session.
      next.scenes.forEach((scene, i) => {
        scene.id ??= current?.saved?.scenes[i]?.id
      })
      const updated = new Draft(next)
      if (!current || fingerprint(next) !== fingerprint(current.r))
        library.set(id, updated)
    }
    if (warnings.length)
      notice('Unavailable library items: ' + warnings.join(', '))
  }
}
export const ui = {
  compare: false,
  live: false,
  ports: false,
  lib: null as Point | null,
  modal: '',
  message: '',
  error: '',
  pathWarning: '',
  saving: false,
  revision: 0,
}
let draw = () => {},
  timer = 0,
  previousDirty = false
export function refresh() {
  draw()
}
export function notice(msg: unknown) {
  ui.message = String(msg).replace(/^.*Error: /, '')
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    ui.message = ''
    draw()
  }, 4200)
  draw()
}
export async function init(render: () => void) {
  draw = render
  window.addEventListener('phrase-studio-dirty', onStudioEdits)
  const data = await api.init()
  register(data.models)
  for (const [name, patch] of Object.entries(data.factory)) {
    const r = factoryRig(name, patch)
    if (validDraft(r)) {
      const draft = new Draft(r)
      builtins.set(r.id, clone(r))
      library.set(r.id, draft)
    } else data.errors.push(r.id)
  }
  for (const r of data.saved) {
    if (validDraft(r)) library.set(r.id, new Draft(r))
    else data.errors.push(r.id)
  }
  choose(library.get(localStorage.current) || library.values().next().value!)
  if (data.errors.length)
    notice('Unavailable rigs: ' + data.errors.join(', '))
}
export function choose(next: Draft) {
  d = next
  localStorage.current = d.r.id
  ui.lib = null
  sync()
}
export const find = (id: string) => d.r.nodes.find((n) => n.id === id)!
type Change = { id: string; param: string; value: number }
let pending: { doc?: Patch; one?: Change; token: number } | undefined,
  sending: Promise<void> | undefined,
  serial = 0,
  disconnected = false,
  accepted = ''
let studioDirty = false
function onStudioEdits(event: Event) {
  if (!(event instanceof CustomEvent) || typeof event.detail !== 'boolean')
    return
  if (studioDirty === event.detail) return
  studioDirty = event.detail
  reportEdits()
}
function reportEdits() {
  const dirty = studioDirty || [...library.values()].some((v) => v.dirty)
  if (dirty !== previousDirty) {
    previousDirty = dirty
    void api.dirty(dirty)
  }
}
function sync(one?: Change) {
  reportEdits()
  serial++
  try {
    const { doc, warning } = livePatch(d.r)
    pending = {
      doc: clone(doc),
      one: !doc || pending || ui.error || ui.pathWarning ? undefined : one,
      token: serial,
    }
    ui.pathWarning = warning
    ui.error = ''
    if (!sending) requestAnimationFrame(send)
  } catch (e) {
    pending = undefined
    ui.error = (e as Error).message
  }
  draw()
}
function send() {
  if (!pending || sending) return
  const job = pending
  pending = undefined
  sending = apply(job).finally(() => {
    sending = undefined
    draw()
    if (pending) requestAnimationFrame(send)
  })
}
// Device startup restores the last accepted patch, so flush even before the
// first animation frame when a saved draft has no path to Output.
export async function flushRig() {
  while (pending || sending) {
    send()
    await sending
  }
  if (ui.error) throw Error(ui.error)
}
async function apply({ doc, one, token }: NonNullable<typeof pending>) {
  try {
    const next = doc ?? silentPatch
    if (!doc && disconnected) return
    if (json(next) === accepted && !disconnected) return
    try {
      if (one && accepted && !disconnected) await api.set(one)
      else await api.apply(next)
      accepted = json(next)
    } catch (e) {
      // Recording pins latency. Keep the processors, but use a new terminal
      // ID so Session resets delay and reverb tails on both transitions.
      if (doc || !accepted || !String(e).includes('changing Rig latency'))
        throw e
      const muted: Patch = JSON.parse(accepted)
      const output = muted.nodes.find((n) => n.id === muted.output)
      if (!output) throw e
      muted.output = output.id = crypto.randomUUID()
      output.mute = true
      await api.apply(muted)
      accepted = json(muted)
    }
    disconnected = !doc
    ui.revision++
  } catch (e) {
    if (pending) pending.one = undefined
    if (token === serial) {
      ui.error = String(e).split('Error: ').at(-1)!
      if (ui.error.includes('changing Rig latency')) notice(ui.error)
    }
  }
}
export function change(action: (r: Rig) => void, one?: Change, base = d.r) {
  const next = clone(d.r)
  try {
    action(next)
    syncSnapshots(next)
  } catch (e) {
    notice(e)
    return
  }
  if (json(next) === json(d.r)) return
  if (d.past.at(-1) !== base) {
    d.past.push(base)
    if (d.past.length > 80) d.past.shift()
  }
  if (next.nodes.length > d.r.nodes.length) d.trackAdded(next)
  d.replace(next)
  d.future = []
  sync(one)
}
export function resetScene(i: number) {
  const saved = d.savedScene(i)
  if (!saved || ui.live || ui.saving) return
  change((r) => {
    r.scenes[i] = clone(saved)
    if (r.active === i) recall(r, saved.tone)
  })
}
export function deleteScene(i: number) {
  if (ui.live || d.r.scenes.length < 2) return
  change((r) => {
    r.scenes.splice(i, 1)
    if (i < r.active) r.active--
    else if (i === r.active) {
      r.active = Math.min(i, r.scenes.length - 1)
      recall(r, r.scenes[r.active].tone)
    }
  })
}
export function resetRig() {
  if (ui.live || ui.saving || !d.saved || !d.dirty) return
  const restored = clone(d.saved)
  if (!restored.nodes.some((n) => n.id === d.selected)) d.selected = 'input'
  change((next) => Object.assign(next, restored))
}
export function history(redo = false) {
  if (ui.live) return
  const r = (redo ? d.future : d.past).pop()
  if (r) {
    ;(redo ? d.past : d.future).push(d.r)
    d.replace(r)
    sync()
  }
}
export function remove(n: Block) {
  if (terminal(n) || ui.live) return
  change((r) => {
    detach(r, n.id)
    r.nodes = r.nodes.filter((v) => v.id !== n.id)
  })
}
export function changeModel(id: string, model: string) {
  const node = find(id)
  if (!node || ui.live || ui.saving || node.model === model) return
  if (!compatibleModels(node.model).some((m) => m.id === model)) return
  change((r) => {
    const n = r.nodes.find((v) => v.id === id)!
    n.model = model
    n.params = defaultParams(model)
  })
}
export function resetModule(id: string) {
  const node = find(id)
  if (!node || terminal(node) || ui.live || ui.saving) return
  change((r) => {
    r.nodes.find((v) => v.id === id)!.params = defaultParams(node.model)
  })
}
export function setParam(n: Block, param: string, value: number, base?: Rig) {
  if (find(n.id)?.model !== n.model) return
  change(
    (r) => (r.nodes.find((v) => v.id === n.id)!.params[param] = value),
    n.model === 'mixer' ? undefined : { id: n.id, param, value },
    base,
  )
}
export function scene(i: number) {
  if (!d.r.scenes[i]) return
  change((r) => {
    r.active = i
    recall(r, r.scenes[i].tone)
  })
}
export function swap() {
  const tone = capture(d.r)
  change((r) => recall(r, d.other))
  d.other = tone
  d.bank = 1 - d.bank
  draw()
}
export async function save(copy?: string) {
  if (ui.saving) return
  const target = d,
    doc = clone(d.r)
  if (copy) {
    doc.name = copy
    doc.id = crypto.randomUUID()
  }
  ui.saving = true
  draw()
  try {
    const destination =
      copy || !target.saved
        ? await (await import('./library.tsx')).saveDestination('rig')
        : undefined
    if (destination === null) return
    await api.save(doc)
    if (destination !== undefined)
      await api.library({ action: 'move', id: doc.id, folder: destination })
    if (copy) {
      const draft = new Draft(doc)
      library.set(doc.id, draft)
      if (target === d) choose(draft)
    } else target.remember(doc)
    sync()
  } catch (e) {
    notice(e)
  } finally {
    ui.saving = false
    draw()
  }
}
