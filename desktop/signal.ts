// The fixed SVG conductor owns the zero line. Only paint excursions here.
export function drawSignal(node: HTMLElement, samples?: number[], range = 0.1) {
  const art = node.querySelector<HTMLElement>('.art')
  if (!art) return
  let canvas = art.querySelector('canvas')
  if (!samples || samples.length < 2 || node.classList.contains('off')) {
    canvas?.remove()
    return
  }
  if (art.querySelector('.equipment')) return
  if (!canvas) {
    canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 160
    canvas.setAttribute('aria-hidden', 'true')
    art.appendChild(canvas)
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, 320, 160)
  if (!samples.some((v) => Math.abs(v) > 0.00001)) return
  ctx.strokeStyle = getComputedStyle(node).color
  ctx.lineWidth = 2
  for (const band of [0.55, 0.7, 0.85, 1]) {
    ctx.globalAlpha = band === 1 ? 1 : 0.4
    ctx.beginPath()
    for (let i = 0; i < samples.length; i++) {
      const x = i / (samples.length - 1)
      const y = Math.max(-1, Math.min(1, samples[i] / range))
      ctx.lineTo(
        x * 320,
        80 -
          y *
            73 *
            band *
            Math.min(1, Math.sin(Math.PI * x) * (band === 1 ? 6 : 1)),
      )
    }
    ctx.stroke()
  }
}
