// The catalog keeps source audio immutable. A region is relative to its take,
// while native automation is always relative to the first sample of that region.
function levelAt(snapshot, frame, rate) {
  const gain = (db) => 10 ** (db / 20)
  let target = gain(snapshot.inputGain),
    level = snapshot.initialLevel ?? target,
    at = 0
  const advance = (end) => {
    level = target + (level - target) * (1 - 1 / (0.003 * rate)) ** (end - at)
    at = end
  }
  for (const event of snapshot.events ?? []) {
    if (event.frame >= frame) break
    if (event.inputGain !== undefined) {
      advance(event.frame)
      target = gain(event.inputGain)
    }
  }
  advance(frame)
  return level
}

export function crop(regions, first, length, rate) {
  const result = []
  for (const r of regions) {
    const a = Math.max(r.start, first)
    const b = Math.min(r.start + r.count, first + length)
    if (b <= a) continue
    const skip = a - r.start
    const part = { start: a - first, count: b - a }
    if (r.legacyOffset !== undefined) {
      result.push({ ...part, legacyOffset: r.legacyOffset + skip })
      continue
    }
    const snapshot = { ...r.snapshot, events: [] }
    for (const event of r.snapshot.events ?? []) {
      if (event.frame >= skip + part.count) break
      if (event.frame < skip) {
        if (event.patch) snapshot.patch = event.patch
        if (event.inputGain !== undefined) snapshot.inputGain = event.inputGain
      } else snapshot.events.push({ ...event, frame: event.frame - skip })
    }
    if (skip) snapshot.initialLevel = levelAt(r.snapshot, skip, rate)
    result.push({ ...part, snapshot })
  }
  return result
}

export function punch(previous, at, count, snapshot, rate) {
  const n = previous?.range.count ?? 0
  const regions = previous?.regions ?? [{ start: 0, count: n, legacyOffset: 0 }]
  const end = at + count
  const after = crop(regions, end, n, rate)
  for (const part of after) part.start += end
  return [
    ...crop(regions, 0, at, rate),
    { start: at, count, snapshot },
    ...after,
  ]
}

export async function renderRegions(regions, dry, legacy, reamp) {
  const {
    rate,
    channels: [input],
  } = dry
  const output = regions.length === 1 ? null : new Float32Array(input.length)
  let next = 0
  for (const { start, count, snapshot, legacyOffset } of regions) {
    if (start !== next || !(count > 0) || start + count > input.length)
      throw Error('Invalid recording region')
    const samples = input.subarray(start, start + count)
    const wet = snapshot
      ? await reamp({ ...snapshot, samples, rate })
      : await legacy(legacyOffset, count, rate)
    if (wet.length !== count) throw Error('Invalid rendered length')
    if (!output && count === input.length) return { rate, channels: [wet] }
    if (!output) throw Error('Incomplete recording')
    output.set(wet, start)
    next += count
  }
  if (!output || next !== input.length) throw Error('Incomplete recording')
  return { rate, channels: [output] }
}

export async function renderProject(project, read, reamp) {
  const { hydrate, mix } = await import('./studio-audio.ts')
  const pool = new Map()
  for (const t of project.tracks) {
    await hydrate(
      pool,
      t,
      read,
      (patch, samples, rate) => reamp({ patch, samples, rate }),
      project.take,
    )
  }
  return mix(project, pool, 48000)
}
