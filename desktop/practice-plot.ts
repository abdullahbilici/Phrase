import type { ExerciseNote } from './tablature.ts'
import { pathFor } from './practice.ts'

// Interpolate overlapping score windows. Every visible target belongs to
// both windows, including the high point of a bend or a descending slide.
export function pitchWindow(notes: ExerciseNote[], beat: number, span: number) {
  const step = span / 4
  const start = Math.floor(beat / step) * step
  function bounds(center: number) {
    let low = Infinity,
      high = -Infinity
    for (const n of notes) {
      if (n.t + n.d < center - span / 2 - step) continue
      if (n.t > center + span / 2 + step) break
      for (const [, delta] of pathFor(n)) {
        low = Math.min(low, n.m + delta)
        high = Math.max(high, n.m + delta)
      }
    }
    return low === Infinity ? [60, 60] : [low, high]
  }
  const a = bounds(start),
    b = bounds(start + step)
  const u = (beat - start) / step
  const w = u * u * (3 - 2 * u)
  const low = a[0] + (b[0] - a[0]) * w
  const high = a[1] + (b[1] - a[1]) * w
  return { mid: (low + high) / 2, range: Math.max(7, high - low) }
}

export function plotLabels(
  notes: ExerciseNote[],
  x: (t: number) => number,
  y: (m: number) => number,
  height: number,
) {
  const occupied = notes.map((n) => {
    const ys = pathFor(n).map(([, delta]) => y(n.m + delta))
    return {
      left: x(n.t) - 3,
      right: x(n.t + n.d) + 3,
      top: Math.min(...ys) - 6,
      bottom: Math.max(...ys) + 6,
    }
  })
  const labels: { x: number; y: number; m: number }[] = []
  function place(left: number, m: number) {
    const right = left + 36
    for (const offset of [-18, 18, -37, 37, -56, 56]) {
      const cy = y(m) + offset
      if (cy < 10 || cy > height - 34) continue
      const top = cy - 9,
        bottom = cy + 9
      if (
        occupied.some(
          (r) =>
            left < r.right &&
            right > r.left &&
            top < r.bottom &&
            bottom > r.top,
        )
      )
        continue
      occupied.push({ left, right, top, bottom })
      labels.push({ x: left, y: cy, m })
      return
    }
  }
  for (const n of notes) {
    place(x(n.t), n.m)
    if (n.b) place(x(n.t + n.d * 0.5), n.m + n.b)
  }
  return labels
}
