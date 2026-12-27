import { saveDestination } from './library.tsx'
import { patch } from './graph.ts'
import { library } from './state.ts'
import {
  getAudio,
  pick,
  transport,
  readAudio,
  reamp,
  saveAsset,
  exportAudio,
  type Asset,
} from './v2.ts'
import {
  empty,
  clip,
  track,
  key,
  duration,
  mix,
  clipWarning,
  samplePeak,
  capture,
  alignJam,
  recording,
  type PCM,
  type Project,
  type Track,
} from './studio-audio.ts'
import { Playback } from './studio-player.ts'

const listeners = new Set<() => void>()
let revision = 0
export const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export const snapshot = () => revision
let lastDirty = false
export function refresh() {
  const dirty = s.dirty || !!s.rec
  if (lastDirty !== dirty) {
    lastDirty = dirty
    window.dispatchEvent(
      new CustomEvent<boolean>('phrase-studio-dirty', { detail: dirty }),
    )
  }
  revision++
  listeners.forEach((fn) => fn())
}
export const s = {
  p: empty(),
  name: 'Untitled',
  folder: undefined as string | undefined,
  pool: new Map<string, PCM>(),
  past: [] as Project[],
  dirty: false,
  cursor: 0,
  range: null as [number, number] | null,
  loop: false,
  active: 0,
  zoom: 1,
  select: false,
  player: null as Playback | null,
  system: false,
  busy: false,
  message: '',
  warning: '',
  mounted: false,
  rec: null as { start: number; until?: number } | null,
}
let animation = 0
export function stop() {
  cancelAnimationFrame(animation)
  s.player?.close()
  s.player = null
  refresh()
}
export function remember() {
  stop()
  s.past.push(structuredClone(s.p))
  if (s.past.length > 30) s.past.shift()
  s.dirty = true
  s.message = ''
}
export function undo() {
  const prev = s.past.pop()
  if (!prev) return
  stop()
  s.p = prev
  prune()
  s.active = Math.min(s.active, prev.tracks.length - 1)
  s.dirty = true
  s.message = 'Edit undone'
  refresh()
}
export async function run(action: () => Promise<void>) {
  if (s.busy) return
  s.busy = true
  s.message = ''
  refresh()
  try {
    await action()
  } catch (e) {
    s.message = e instanceof Error ? e.message : String(e)
  } finally {
    prune()
    s.busy = false
    refresh()
    if (!s.mounted && s.rec && action !== finish) void run(finish)
  }
}
// Undo holds metadata only. Release audio no longer referenced by any version.
function prune() {
  const keep = new Set<string>()
  for (const p of [s.p, ...s.past])
    for (const t of p.tracks)
      for (const take of t.takes)
        for (const c of take) {
          keep.add(key(t, c.id))
          if (t.rig) keep.add(key({ ...t, rig: undefined }, c.id))
        }
  for (const id of s.pool.keys()) if (!keep.has(id)) s.pool.delete(id)
}
async function load(pool: Map<string, PCM>, t: Track, id: string) {
  const k = key(t, id)
  if (!pool.has(k)) {
    const base = { ...t, rig: undefined }
    const raw =
      pool.get(key(base, id)) ??
      (await readAudio(id, t.source === 'original' ? undefined : t.source))
    if (!raw.rate || !raw.channels[0]?.length)
      throw Error('Empty audio source.')
    pool.set(key(base, id), raw)
    if (t.rig) {
      const rendered = await reamp(t.rig.patch, raw.channels[0], raw.rate)
      if (rendered.length !== raw.channels[0].length)
        throw Error('Unexpected reamp length.')
      pool.set(k, { rate: raw.rate, channels: [rendered] })
    }
  }
  const pcm = pool.get(k)!
  return pcm.channels[0].length / pcm.rate
}
async function hydrate(pool: Map<string, PCM>, t: Track) {
  for (const take of t.takes)
    for (const c of take) {
      const length = await load(pool, t, c.id)
      if (!(
        c.start >= 0 &&
        c.offset >= 0 &&
        c.length > 0 &&
        c.offset + c.length <= length + 0.001 &&
        Number.isFinite(c.start)
      ))
        throw Error('Invalid clip bounds.')
    }
}
export async function applyRig(t: Track) {
  const asset = await pick(['rig'])
  if (!asset) return
  const rig = library.get(asset.id)?.r
  if (!rig) throw Error('Rig unavailable.')
  const next = {
    ...t,
    rig: { name: rig.name, patch: structuredClone(patch(rig)) },
  }
  await hydrate(s.pool, next)
  remember()
  t.rig = next.rig
  t.mute = false
  for (const other of s.p.tracks)
    if (
      other.source === 'wet' &&
      other.takes[s.p.take].some((c) =>
        t.takes[s.p.take].some((d) => c.id === d.id),
      )
    )
      other.mute = true
}
async function backing(
  pool: Map<string, PCM>,
  asset: Pick<Asset, 'id' | 'name'>,
  count: number,
) {
  const t = track(asset.name, 'original', count)
  const length = await load(pool, t, asset.id)
  t.takes.forEach((take) => take.push(clip(asset.id, 0, length)))
  return t
}
function reset(
  p: Project,
  pool: Map<string, PCM>,
  name: string,
  folder?: string,
) {
  Object.assign(s, {
    p,
    pool,
    name,
    folder,
    past: [],
    warning: '',
    dirty: false,
    active: 0,
    cursor: 0,
    range: null,
    loop: false,
    zoom: 1,
  })
}
function discard() {
  return !s.dirty || window.confirm('Discard unsaved Studio changes?')
}
export function blank() {
  stop()
  if (discard()) {
    reset(empty(), new Map(), 'Untitled')
    s.message = ''
    refresh()
  }
}
// Both the shell and Studio call this directly. run publishes the loaded
// project after reset and releases the busy flag on every exit.
export function open(add = false, selected?: Asset) {
  return run(() => loadProject(add, selected))
}
async function loadProject(add: boolean, selected?: Asset) {
  if (s.rec) {
    s.message = 'Finish the Studio recording first.'
    refresh()
    return
  }
  stop()
  const asset =
    selected ??
    (await pick(add ? ['backing', 'recording'] : ['recording', 'backing']))
  if (!asset) return
  if (add) {
    const t = await backing(s.pool, asset, s.p.tracks[0].takes.length)
    remember()
    s.p.bpm ??= asset.bpm
    s.p.tracks.push(t)
    return
  }
  if (!discard()) return
  const pool = new Map<string, PCM>()
  const p: Project = structuredClone(asset.data?.project ?? empty())
  if (asset.data?.project) {
    if (p.version !== 1 || !p.tracks.length)
      throw Error('Unsupported Studio project.')
    for (const t of p.tracks) await hydrate(pool, t)
  } else if (asset.kind === 'backing')
    p.tracks.push(await backing(pool, asset, 1))
  else {
    if (asset.tracks?.includes('mix') && !asset.tracks.includes('dry'))
      p.tracks.push(track('Stereo mix', 'mix'))
    for (const t of p.tracks) {
      if (asset.tracks?.length && !asset.tracks.includes(t.source)) continue
      t.takes[0].push(clip(asset.id, 0, await load(pool, t, asset.id)))
    }
    let song: Track | undefined
    if (asset.data?.backingId) {
      try {
        song = await backing(
          pool,
          { id: asset.data.backingId, name: 'Backing' },
          1,
        )
      } catch {
        s.message = 'Backing unavailable. Add a backing track from Library.'
      }
    }
    alignJam(p, song, asset.data ?? {})
  }
  p.bpm ??= asset.bpm
  reset(
    p,
    pool,
    asset.name,
    asset.kind === 'recording' ? asset.folder || undefined : undefined,
  )
}
export function checkedMix() {
  const audio = mix(s.p, s.pool, 48000, (peak) => {
    s.warning = clipWarning(peak)
  })
  if (
    s.warning &&
    !window.confirm(s.warning + '\n\nContinue with clipped audio?')
  )
    return null
  return audio
}
export async function save(wav = false) {
  stop()
  if (!s.name.trim()) throw Error('Enter a recording name.')
  const audio = checkedMix()
  if (!audio) return
  if (wav) {
    await exportAudio(s.name.trim(), audio)
    return
  }
  const folder = await saveDestination('recording', s.folder)
  if (folder === null) return
  await saveAsset(recording(s.p, s.name, audio, folder), { mix: audio })
  s.folder = folder
  s.dirty = false
  s.message = 'Saved a new mix in Library · Open it in Practice'
}
function tick() {
  if (!s.player && !s.rec) return
  const { options, transport: state } = getAudio()
  if (s.player && !s.player.update(s.p, options)) {
    s.message = 'Audio output changed.'
    stop()
  }
  if (s.player) {
    const warning = clipWarning(s.player.peak())
    if (warning) s.warning = warning
  }
  if (s.rec) {
    if (state.peaks.some((v) => v >= 1))
      s.warning = 'Input reached full scale. Check input level.'
    s.cursor = s.rec.start + state.recordSeconds
    if (
      !state.recording ||
      (s.rec.until !== undefined && s.cursor >= s.rec.until)
    ) {
      void run(finish)
      return
    }
  } else if (s.player) {
    s.cursor = s.player.position()
    if (s.cursor >= s.player.to) {
      s.cursor = s.player.to
      stop()
      return
    }
  }
  refresh()
  animation = requestAnimationFrame(tick)
}
export async function play(record = false, punch = false) {
  stop()
  const { options, transport: state } = getAudio()
  if (!options?.output)
    throw Error('Choose an output and start audio in Audio settings first.')
  if (state.recording) throw Error('Finish the active recording first.')
  if (record && !s.p.tracks.some((t) => t.arm))
    throw Error('Arm a guitar track first.')
  if (state.playing) await transport({ action: 'pause' })
  const length = duration(s.p),
    loop = !record && s.loop
  const [a, b] = s.range ?? [0, length]
  const from = punch || loop ? a : s.cursor >= length && !record ? 0 : s.cursor
  const to = punch || loop ? Math.min(b, length) : length
  if (!record && to - from < 1 / 48000)
    throw Error('Select a range inside the recording.')
  const player = to - from >= 1 / 48000 ? new Playback(from, to, loop) : null
  try {
    if (player) await player.prepare(options, s.system, s.p, s.pool, record)
    if (getAudio().options?.output !== options.output)
      throw Error('Audio output changed.')
    if (!s.mounted) {
      player?.close()
      return
    }
    if (record) {
      await transport({ action: 'record' })
      s.rec = { start: from, until: punch ? b : undefined }
      if (!s.mounted) {
        player?.close()
        return
      }
    }
    s.warning = ''
    s.cursor = from
    s.player = player
    player?.play()
    animation = requestAnimationFrame(tick)
  } catch (e) {
    player?.close()
    throw e
  }
}
export async function finish() {
  const rec = s.rec
  if (!rec) return
  stop()
  try {
    if (!getAudio().take && getAudio().options)
      await transport({ action: 'finish' })
  } catch (error) {
    if (
      error instanceof Error &&
      /Recording failed|No active recording/.test(error.message)
    )
      s.rec = null
    throw error
  }
  s.rec = null
  const asset = getAudio().take
  if (!asset) throw Error('Recording unavailable. Check Library.')
  let length = rec.until === undefined ? Infinity : rec.until - rec.start
  const hot: string[] = []
  for (const t of s.p.tracks)
    if (t.arm) {
      length = Math.min(length, await load(s.pool, t, asset.id))
      const source = s.pool.get(key({ ...t, rig: undefined }, asset.id))!
      if (source.channels.some((ch) => samplePeak(ch) >= 1)) hot.push(t.name)
    }
  if (hot.length)
    s.warning = hot.join(', ') + ' reached full scale. Check recording levels.'
  if (!(length > 0 && Number.isFinite(length))) throw Error('Empty take.')
  remember()
  s.p.bpm ??= asset.bpm
  capture(s.p, asset.id, rec.start, length)
  s.cursor = rec.start
  s.range = [rec.start, rec.start + length]
  s.message = 'Take ' + (s.p.take + 1) + ' ready'
}
