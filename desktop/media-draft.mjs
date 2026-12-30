import { punch } from './media-recipe.mjs'
import { open } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { inspectTake, takeRange, readBlock, floatHeader } from './media-wav.mjs'

function requireAudio(condition, message = 'Recording tracks do not match') {
  if (!condition) throw Error(message)
}

// A new file pair becomes visible together when the catalog is replaced.
// Both old files and the incoming pair survive a failed merge.
async function writeTrack(output, base, punch, at, count, frames, rate) {
  const header = floatHeader(rate, 1, frames)
  await output.writeFile(header)
  const block = Buffer.alloc(256 * 1024)
  async function copy(source, first, length) {
    for (let i = 0; i < length;) {
      const n = Math.min(length - i, block.length / 4)
      await readBlock(
        source.handle,
        block,
        source.offset + 4 * (first + i),
        n * 4,
      )
      for (let j = 0; j < n; j++)
        requireAudio(
          Number.isFinite(block.readFloatLE(j * 4)),
          'Invalid or unsupported WAV audio',
        )
      await output.writeFile(block.subarray(0, n * 4))
      i += n
    }
  }
  if (at) await copy(base, 0, at)
  await copy(punch, 0, count)
  if (at + count < frames) await copy(base, at + count, frames - at - count)
  await output.sync()
}

// Keep the file descriptors open throughout validation and copying.
export async function mergeDraft({
  entry,
  previous,
  interrupted,
  path,
  withTrack,
  created,
  obsolete,
}) {
  const { jam, snapshot, ...recording } = entry
  requireAudio((previous?.id ?? null) === jam.base, 'Jam draft has changed')
  const sources = []
  const pairs = previous ? [entry, previous] : [entry]
  const keys = pairs.flatMap((item) =>
    snapshot ? [item.files.dry] : [item.files.dry, item.files.wet],
  )
  requireAudio(new Set(keys).size === keys.length)
  async function collect(index) {
    if (index === keys.length) return merge()
    const incoming = index < (snapshot ? 1 : 2)
    return withTrack(keys[index], incoming, async (handle) => {
      sources.push({
        handle,
        ...(await inspectTake(handle, incoming && interrupted)),
      })
      return collect(index + 1)
    })
  }
  async function merge() {
    const dry = sources[0],
      wet = snapshot ? dry : sources[1]
    const oldDry = sources[snapshot ? 1 : 2],
      oldWet = snapshot ? oldDry : sources[3]
    requireAudio(dry.rate === wet.rate && (interrupted || dry.n === wet.n))
    const rate = dry.rate,
      count = Math.min(dry.n, wet.n)
    if (previous) {
      requireAudio(
        oldDry.rate === oldWet.rate &&
          oldDry.n === oldWet.n &&
          oldDry.n === previous.range.count,
      )
      requireAudio(oldDry.rate === rate, 'Jam sample rate changed')
    }
    const at = Math.round(jam.offset * rate)
    requireAudio(
      Number.isSafeInteger(at) && at >= 0 && at <= (oldDry?.n ?? 0),
      'Invalid Jam offset',
    )
    const frames = Math.max(oldDry?.n ?? 0, at + count)
    const range = { start: 0, count: frames, interrupted: false }
    const regions = snapshot && punch(previous, at, count, snapshot, rate)
    let files = entry.files,
      peaks
    if (previous || interrupted) {
      files = { dry: randomUUID() }
      if (!snapshot) files.wet = randomUUID()
      const oldWetKey = previous?.files.legacy ?? previous?.files.wet
      if (snapshot && oldWetKey) {
        if (regions.some((r) => r.legacyOffset !== undefined))
          files.legacy = oldWetKey
        else obsolete.push(path(oldWetKey))
      }
      for (const [key, base, punch] of [
        ['dry', oldDry, dry],
        ['wet', oldWet, wet],
      ]) {
        if (!files[key]) continue
        const file = path(files[key])
        const output = await open(file, 'wx+', 0o600)
        created.push(file)
        try {
          await writeTrack(output, base, punch, at, count, frames, rate)
          if (snapshot || key === 'wet')
            peaks = await takeRange(output, range, true)
        } finally {
          await output.close()
        }
      }
      obsolete.push(...keys.map(path))
    } else {
      peaks = await takeRange(wet.handle, range, true)
    }
    const data = { ...(previous ?? entry).data }
    if (interrupted) data.recovered = true
    return {
      ...recording,
      ...(regions ? { regions } : {}),
      files,
      range,
      data,
      bpm: previous?.bpm ?? entry.bpm,
      name: previous?.name ?? entry.name,
      peaks,
      duration: frames / rate,
    }
  }
  return collect(0)
}
