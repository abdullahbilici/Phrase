type Drawing = { t: string; p: number[] }
function equipment(n: Drawing) {
  const amp = n.t === 'Amp'
  let drawing = ''
  if (amp) {
    drawing +=
      '<path d="M60 43l4-6h30l4 6" stroke-width="3"/><rect x="21" y="43" width="116" height="62" rx="9"/><path d="M31 105v3h12v-3m72 0v3h12v-3"/>'
    drawing += '<g class="amp-wave">'
    for (let i = -5; i <= 5; i++) {
      let line = ''
      for (let j = 0; j <= 100; j++) {
        const u = j / 100
        const y =
          63 +
          i * 1.6 +
          Math.sin(Math.PI * u) *
            Math.sin(4 * Math.PI * u + i * 0.21 + n.p[1] / 40) *
            (2 + n.p[0] * 0.055)
        line += (j ? 'L' : 'M') + (29 + j) + ' ' + y.toFixed(1)
      }
      drawing += '<path d="' + line + '" stroke-width=".9"/>'
    }
    drawing +=
      '</g><rect x="28" y="81" width="102" height="17" rx="4" fill="currentColor" stroke="none"/>'
    ;[0, 3, 4, 5, 2].forEach((k, i) => {
      const cx = 40 + 16 * i
      drawing +=
        '<g transform="translate(' +
        cx +
        ' 89.5) rotate(' +
        (n.p[k] * 2.7 - 135) +
        ')"><circle r="5" fill="var(--paper)" stroke="none"/><path d="M0 -4V-1.5"/></g>'
    })
    drawing +=
      '<circle cx="119" cy="89.5" r="2.5" fill="var(--paper)" stroke="none"/>'
  } else {
    drawing +=
      '<rect x="39" y="34" width="80" height="80" rx="9"/><rect x="44" y="39" width="70" height="70" rx="6" opacity=".55"/>'
    drawing += '<g class="cab-rings">'
    for (let i = 0; i < 10; i++) {
      if (i === 9) drawing += '</g>'
      const r = 10 + i * 2.32
      drawing +=
        '<circle cx="' +
        (79 + (n.p[0] - 50) * 0.06 * (1 - i / 9)) +
        '" cy="74" r="' +
        r +
        '" stroke-width="' +
        (i === 9 ? 2 : 1) +
        '" opacity="' +
        (0.45 + n.p[2] / 200) +
        '"/>'
    }
    drawing +=
      '<circle cx="' +
      (79 + (n.p[0] - 50) * 0.06) +
      '" cy="74" r="' +
      (8 - n.p[1] * 0.03) +
      '" fill="currentColor"/>'
  }
  return (
    '<svg class="equipment" viewBox="0 0 158 148" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2">' +
    drawing +
    '</svg>'
  )
}
export function wave(n: Drawing) {
  if (n.t === 'Amp' || n.t === 'Cabinet') return equipment(n)
  const { sin, cos, PI, exp, pow, tanh } = Math
  const [a, b, c = 0.5] = n.p.map((v) => v / 100)
  const phase =
    n.p.length +
    n.t.charCodeAt(0) * 0.13 +
    n.p.slice(3).reduce((s, x) => s + x / 95, 0)
  let svg = ''
  for (let j = -12; j <= 12; j++) {
    const z = j / 12
    let d = ''
    for (let i = 0; i <= 112; i++) {
      const u = i / 112,
        x = PI * u,
        w = pow(sin(x), 1.5),
        v = (3 + a * 3) * x + phase
      let y = sin(v + z * 1.8) * 0.63 + z * 0.34
      switch (n.t) {
        case 'Wah':
        case 'Auto Wah':
          y =
            (0.22 + 0.8 * exp(-30 * (u - 0.22 - a * 0.55) ** 2)) *
              sin(v + z * 2.4) +
            z * 0.18
          break
        case 'Parametric EQ':
        case 'Graphic EQ':
          y =
            sin((n.t === 'Graphic EQ' ? 14 : 6) * x + z * 1.3) *
              (0.26 + 0.32 * b) +
            z * 0.42
          break
        case 'Phaser':
        case 'Flanger':
          y =
            sin(v + z * 1.8) *
              cos(x * (n.t === 'Flanger' ? 5 : 2) + z * b) *
              0.74 +
            z * 0.25
          break
        case 'Vibrato':
          y = sin(x * 4 + sin(v * 2) * b + z * 1.7) * 0.65 + z * 0.28
          break
        case 'Harmonic Tremolo':
          y = z * (0.62 + b * 0.36 * cos(v * 2 + z * 2))
          break
        case 'Peak Limiter':
          y = Math.max(-0.56, Math.min(0.56, sin(v + z) * (0.6 + a))) + z * 0.31
          break
        case 'Clean Boost':
        case 'Treble Booster':
          y =
            sin((n.t === 'Clean Boost' ? 3 : 7) * x + z * 1.7) *
              (0.48 + a * 0.35) +
            z * 0.25
          break
        case 'Bias Fuzz':
          y = tanh((3 + 8 * a) * (sin(v + z) + b - 0.5)) * 0.68 + z * 0.26
          break
        case 'Overdrive':
          y = tanh((1 + a * 3) * sin(3 * x + z * 1.45 + b)) * 0.77 + z * 0.21
          break
        case 'Distortion':
          y = tanh(6 * sin(v + z)) * 0.7 + z * 0.24
          break
        case 'Compressor':
          y = sin(x * (6 + a * 3) + z * 0.8) * 0.48 + z * (0.26 + b * 0.6)
          break
        case 'Chorus':
          y = sin(4 * x + z * 2.6 + a) * 0.65 + sin(z * 3 + b * 6 * x) * 0.38
          break
        case 'Tremolo':
          y = z * (0.58 + b * 0.4 * cos(v * 2))
          break
        default:
          if (n.t.includes('Delay'))
            y = sin(x * (10 - 5 * a) + z * 1.3) * (0.9 - u * 0.65) + z * b * 0.4
          if (n.t.includes('Reverb'))
            y =
              (sin(v + z * 3) * 0.36 + z * 0.65) * (1.45 - u * (1.4 - b * 0.6))
      }
      const height = 43 * (0.58 + c * 0.43 + b * 0.12)
      d +=
        (i ? 'L' : 'M') +
        (u * 240).toFixed(1) +
        ' ' +
        (50 - y * w * height).toFixed(1)
    }
    svg += '<path d="' + d + '"/>'
  }
  return (
    '<svg viewBox="0 0 240 100" preserveAspectRatio="none" stroke="currentColor" stroke-width="1.15" fill="none" opacity=".88">' +
    svg +
    '</svg>'
  )
}
