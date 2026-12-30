// Input meter readings already include the current software trim.
// Reserve 12 dB for harder attacks. Never boost from silence or idle noise.
export function suggestedTrim(peak: number, trim: number) {
  if (!Number.isFinite(peak) || peak <= 0) return null
  const raw = 20 * Math.log10(peak) - trim
  if (raw < -48 || raw >= -0.1) return null
  return Math.max(-60, Math.min(12, Math.round(-12 - raw)))
}
