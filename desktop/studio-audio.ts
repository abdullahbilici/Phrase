import type { Patch } from './graph.ts'

export type PCM = import('./v2.ts').Audio
export type Source = 'dry' | 'wet' | 'original' | 'mix'
export type Clip = {
  id: string
  start: number
  offset: number
  length: number
  fadeIn: number
  fadeOut: number
  head: number
  tail: number
}
export type Track = {
  name: string
  source: Source
  arm: boolean
  mute: boolean
  solo: boolean
  level: number
  pan: number
  rig?: { name: string; patch: Patch }
  takes: Clip[][]
}
export type Project = {
  version: 1
  tracks: Track[]
  take: number
  master: number
  bpm?: number
}
export const track = (name: string, source: Source, count = 1): Track => ({
  name,
  source,
  arm: source === 'wet' || source === 'dry',
  mute: source === 'dry',
  solo: false,
  level: 75,
  pan: 0,
  takes: Array.from({ length: count }, () => []),
})
export const empty = (): Project => ({
  version: 1,
  tracks: [track('Dry guitar', 'dry'), track('Wet guitar', 'wet')],
  take: 0,
  master: 80,
})
export const clip = (id: string, start: number, length: number): Clip => ({
  id,
  start,
  length,
  offset: 0,
  fadeIn: 0,
  fadeOut: 0,
  head: 0,
  tail: 0,
})
export const end = (c: Clip) => c.start + c.length
export const clamp = (x: number, a: number, b: number) =>
  Math.max(a, Math.min(b, x))
export function duration(p: Project) {
  let last = 0
  for (const t of p.tracks)
    for (const c of t.takes[p.take]) last = Math.max(last, end(c))
  return last
}
// Retain the original envelope across splits and punches.
export function slice(c: Clip, a: number, b: number): Clip {
  const left = a - c.start,
    right = end(c) - b
  return {
    ...c,
    start: a,
    length: b - a,
    offset: c.offset + left,
    head: Math.max(0, c.head + left),
    tail: Math.max(0, c.tail + right),
  }
}
export function replace(clips: Clip[], insert: Clip) {
  const next: Clip[] = []
  for (const c of clips) {
    if (end(c) <= insert.start || c.start >= end(insert)) next.push(c)
    else {
      if (c.start < insert.start) next.push(slice(c, c.start, insert.start))
      if (end(c) > end(insert)) next.push(slice(c, end(insert), end(c)))
    }
  }
  return [...next, insert].sort((a, b) => a.start - b.start)
}
export function capture(p: Project, id: string, start: number, length: number) {
  const initial =
    p.tracks.every((t) => !t.arm || !t.takes[p.take].length) &&
    p.tracks[0].takes.length === 1
  for (const t of p.tracks) {
    const prev = t.takes[p.take]
    const next = t.arm
      ? replace(prev, clip(id, start, length))
      : structuredClone(prev)
    if (initial) t.takes[0] = next
    else t.takes.push(next)
  }
  p.take = p.tracks[0].takes.length - 1
}
export function key(t: Track, id: string) {
  return JSON.stringify([id, t.source, t.rig?.patch])
}
type Read = (id: string, source?: Source) => Promise<PCM>
type Reamp = (
  patch: Patch,
  samples: Float32Array,
  rate: number,
) => Promise<Float32Array>

// The renderer and the media service use the same source keys and edits.
// A split, punch, or alternate take can reuse audio without a second render.
export async function load(
  pool: Map<string, PCM>,
  t: Track,
  id: string,
  readAudio: Read,
  reamp: Reamp,
) {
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
export async function hydrate(
  pool: Map<string, PCM>,
  t: Track,
  readAudio: Read,
  reamp: Reamp,
  activeTake?: number,
) {
  const takes = activeTake === undefined ? t.takes : [t.takes[activeTake]]
  for (const take of takes)
    for (const c of take) {
      const length = await load(pool, t, c.id, readAudio, reamp)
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
export function gains(p: Project, t: Track) {
  const gain =
    t.mute || (!t.solo && p.tracks.some((x) => x.solo)) ? 0 : t.level / 100
  return [
    gain * Math.min(1, 1 - t.pan / 50),
    gain * Math.min(1, 1 + t.pan / 50),
  ]
}
const maxFrames = Math.floor((512 * 1024 * 1024 - 44) / 8)

// Zero-phase Blackman-windowed sinc. Build only the fractional phases used by
// this conversion. The common 96 → 48 kHz path needs just one kernel.
function lowPass(ratio: number) {
  const half = Math.ceil(24 * ratio)
  const cutoff = 0.94 / ratio
  const phases: Float64Array[] = []
  function phase(index: number) {
    if (phases[index]) return phases[index]
    const kernel = new Float64Array(2 * half)
    let sum = 0
    for (let i = 0; i < kernel.length; i++) {
      const x = Math.PI * (i - half + 1 - index / 1024)
      const sinc = x === 0 ? cutoff : Math.sin(cutoff * x) / x
      kernel[i] =
        sinc *
        (0.42 + 0.5 * Math.cos(x / half) + 0.08 * Math.cos((2 * x) / half))
      sum += kernel[i]
    }
    for (let i = 0; i < kernel.length; i++) kernel[i] /= sum
    phases[index] = kernel
    return kernel
  }
  return { half, phase }
}
export function samplePeak(ch: Float32Array) {
  let peak = 0
  for (let j = 0; j < ch.length; j++) peak = Math.max(peak, Math.abs(ch[j]))
  return peak
}
export function clipWarning(peak: number) {
  return peak > 1
    ? 'Mix clips at +' +
        (20 * Math.log10(peak)).toFixed(1) +
        ' dBFS. Lower Master.'
    : ''
}

export function renderTrack(
  p: Project,
  t: Track,
  pool: Map<string, PCM>,
  rate: number,
  a: number,
  b: number,
  destination?: Float32Array[],
): PCM {
  const n = Math.round(b * rate) - Math.round(a * rate)
  if (n > maxFrames) throw Error('Mix exceeds the 512 MiB WAV limit.')
  const channels = destination ?? [new Float32Array(n), new Float32Array(n)]
  const clips = t.takes[p.take]
  const tables = new Map<number, ReturnType<typeof lowPass>>()
  // Keep contiguous splits phase-coherent, but never borrow audio from
  // outside trimmed boundaries, even when rendering a partial block.
  let firstClip = 0,
    lastClip = -1
  for (let ix = 0; ix < clips.length; ix++) {
    const c = clips[ix]
    const src = pool.get(key(t, c.id))
    if (!src) throw Error('Missing audio for ' + t.name)
    const start = Math.round(c.start * rate),
      first = Math.max(Math.round(a * rate), start),
      last = Math.min(Math.round(b * rate), Math.round(end(c) * rate))
    if (first >= last) continue
    const ratio = src.rate / rate
    let filter = tables.get(src.rate)
    let lower = 0,
      upper = 0
    if (ratio > 1) {
      if (!filter) {
        filter = lowPass(ratio)
        tables.set(src.rate, filter)
      }
      if (ix > lastClip) {
        firstClip = lastClip = ix
        const joined = (i: number) =>
          clips[i].id === clips[i + 1].id &&
          Math.abs(end(clips[i]) - clips[i + 1].start) < 1e-9 &&
          Math.abs(clips[i].offset + clips[i].length - clips[i + 1].offset) <
            1e-9
        while (firstClip > 0 && joined(firstClip - 1)) firstClip--
        while (lastClip + 1 < clips.length && joined(lastClip)) lastClip++
      }
      lower = Math.max(0, Math.round(clips[firstClip].offset * src.rate))
      upper = Math.min(
        src.channels[0].length,
        Math.round(
          (clips[lastClip].offset + clips[lastClip].length) * src.rate,
        ),
      )
      if (upper <= lower) continue
    }
    const origin = (c.offset - c.start) * src.rate
    const l = src.channels[0],
      r = src.channels[1] ?? l
    for (let i = first, j = first - Math.round(a * rate); i < last; i++, j++) {
      const time = (i - start) / rate
      const factor = Math.min(
        1,
        c.fadeIn ? (time + c.head) / c.fadeIn : 1,
        c.fadeOut
          ? Math.max(0, c.length - time + c.tail - 1 / rate) / c.fadeOut
          : 1,
      )
      if (filter) {
        const x = i * ratio + origin
        const k = Math.floor(x)
        const taps = filter.phase(Math.round((x - k) * 1024))
        const base = k - filter.half + 1
        let left = 0,
          right = 0
        if (base >= lower && base + taps.length <= upper) {
          for (let n = 0; n < taps.length; n++) {
            left += l[base + n] * taps[n]
            right += r[base + n] * taps[n]
          }
        } else {
          for (let n = 0; n < taps.length; n++) {
            const q = clamp(base + n, lower, upper - 1)
            left += l[q] * taps[n]
            right += r[q] * taps[n]
          }
        }
        channels[0][j] += factor * left
        channels[1][j] += factor * right
        continue
      }
      const x = (c.offset + time) * src.rate,
        k = Math.floor(x),
        f = x - k
      if (k >= l.length) break
      const h = Math.min(l.length - 1, k + 1)
      channels[0][j] += factor * (l[k] + (l[h] - l[k]) * f)
      channels[1][j] += factor * (r[k] + (r[h] - r[k]) * f)
    }
  }
  return { rate, channels }
}
export function mix(
  p: Project,
  pool: Map<string, PCM>,
  rate = 48000,
  onPeak?: (peak: number) => void,
): PCM {
  const b = duration(p),
    n = Math.round(b * rate)
  if (!n) throw Error('Record or open audio first.')
  if (n > maxFrames) throw Error('Mix exceeds the 512 MiB WAV limit.')
  const channels = [new Float32Array(n), new Float32Array(n)]
  for (const t of p.tracks) {
    const g = gains(p, t)
    if (!g.some(Boolean)) continue
    // Bound scratch space even for ten-minute sections.
    const block = rate * 8
    for (let i = 0; i < n; i += block) {
      const buffer = renderTrack(
        p,
        t,
        pool,
        rate,
        i / rate,
        Math.min(n, i + block) / rate,
      )
      channels.forEach((ch, k) => {
        const gain = (g[k] * p.master) / 100
        const src = buffer.channels[k]
        for (let j = 0; j < src.length; j++) ch[i + j] += gain * src[j]
      })
    }
  }
  let peak = 0
  for (const ch of channels)
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(ch[i])) throw Error('Invalid audio sample.')
      peak = Math.max(peak, Math.abs(ch[i]))
      ch[i] = clamp(ch[i], -1, 1)
    }
  onPeak?.(peak)
  return { rate, channels }
}

// The media service already applies sourceOffset when reading a section.
// Only the backing still uses absolute song coordinates.
export function alignJam(
  p: Project,
  t: Track | undefined,
  data: {
    start?: number
    sourceOffset?: number
    backingPlaying?: boolean
    backingLoop?: boolean
  } = {},
) {
  const pos = Number.isFinite(data.start) ? Math.max(0, data.start!) : 0
  const length = duration(p)
  const song = t?.takes[0][0].length ?? 0
  const section =
    data.sourceOffset !== undefined ||
    Math.max(pos + length, song) * 48000 > maxFrames
  if (!section)
    for (const lane of p.tracks) for (const c of lane.takes[0]) c.start += pos
  if (!t) return
  arrangeBacking(
    t,
    duration(p),
    data.backingPlaying,
    data.backingLoop,
    section ? pos : undefined,
  )
  p.tracks.push(t)
}
export function arrangeBacking(
  t: Track,
  until: number,
  playing = true,
  loop = false,
  offset?: number,
) {
  t.mute = !playing
  const first = t.takes[0][0]
  if (offset === undefined && (!playing || !loop || until <= first.length))
    return
  const size = first.length
  let skip = offset ?? 0
  if (loop) skip %= size
  const clips: Clip[] = []
  for (let start = 0; start < until;) {
    const length = Math.min(size - skip, until - start)
    if (length <= 0) break
    if (clips.length >= 10000) throw Error('Too many backing repeats.')
    if (length > 1e-8)
      clips.push({ ...clip(first.id, start, length), offset: skip })
    if (!loop || !playing) break
    start += length
    skip = 0
  }
  t.takes[0] = clips
}
export function recording(p: Project, name: string, folder?: string) {
  return {
    kind: 'recording' as const,
    name: name.trim(),
    folder,
    bpm: p.bpm,
    duration: duration(p),
    data: { project: structuredClone(p) },
  }
}
