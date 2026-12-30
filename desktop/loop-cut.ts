import type { Audio } from './v2.ts'
export type Cut = [number, number]
export function frames(a: Audio, seconds: number) {
  return Math.max(
    0,
    Math.min(a.channels[0].length, Math.round(a.rate * seconds)),
  )
}
export function cutAudio(a: Audio, [start, end]: Cut, seam = false): Audio {
  const first = frames(a, start),
    last = frames(a, end)
  if (last <= first || last - first > a.rate * 120)
    throw Error('Select up to 120 seconds.')
  const edge = Math.round(a.rate * 0.5)
  return {
    rate: a.rate,
    channels: a.channels.map((ch) => {
      if (!seam || last - first <= edge * 2) return ch.slice(first, last)
      const joined = new Float32Array(edge * 2)
      joined.set(ch.subarray(last - edge, last))
      joined.set(ch.subarray(first, first + edge), edge)
      return joined
    }),
  }
}
export function wavePath(audio: Audio) {
  const n = audio.channels[0].length
  let path = ''
  for (let i = 0; i < 1200; i++) {
    const lo = Math.floor((i * n) / 1200),
      hi = Math.floor(((i + 1) * n) / 1200)
    let peak = 0
    for (const ch of audio.channels)
      for (let j = lo; j < hi; j++) peak = Math.max(peak, Math.abs(ch[j]))
    const h = Math.min(48, Math.sqrt(peak) * 48).toFixed(2)
    path += 'M' + i + ' ' + (50 - Number(h)) + 'V' + (50 + Number(h))
  }
  return path
}
