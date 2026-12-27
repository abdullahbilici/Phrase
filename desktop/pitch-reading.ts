export type PitchReading = {
  hz: number | null
  confidence: number
  uncertain?: boolean
  candidates?: { hz: number; confidence: number }[]
}

// Only the detector can declare a single voice. Never pick whichever
// component is closest to the score or the open string.
export function singleHz(p: PitchReading, minimum = 0.7) {
  return !p.uncertain &&
    !(p.candidates && p.candidates.length > 1) &&
    p.hz &&
    p.hz > 0 &&
    Number.isFinite(p.hz) &&
    p.confidence >= minimum
    ? p.hz
    : null
}

export function midiPitch(hz: number, reference = 440) {
  return 69 + 12 * Math.log2(hz / reference)
}
