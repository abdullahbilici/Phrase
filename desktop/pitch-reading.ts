export type PitchReading = {
  hz: number | null
  confidence: number
  uncertain?: boolean
  candidates?: { hz: number; confidence: number }[]
}

// The header tuner only accepts a single, unambiguous voice.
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

export function midiPitch(hz: number) {
  return 69 + 12 * Math.log2(hz / 440)
}
