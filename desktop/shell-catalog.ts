import type { Model } from './graph.ts'

// User imports can have the same display names as the factory files.
export function hasMonoRig(models: Model[]) {
  return ['nam-a2', 'cab-ir'].every((id) => models.some((m) => m.id === id))
}

const categories: Record<string, string> = {
  drive: 'Drive',
  dynamics: 'Dynamics & EQ',
  eq: 'Dynamics & EQ',
  filter: 'Filters',
  amp: 'Amps & Cabs',
  cabinet: 'Amps & Cabs',
  routing: 'Routing',
  modulation: 'Modulation',
  delay: 'Delay',
  reverb: 'Reverb',
}

export const descriptions: Record<string, string> = {
  'parametric-eq':
    'Two bells. Higher Q narrows the band. Combined boost is capped at +18 dB. Check output peaks.',
  'graphic-eq': 'Seven octave bands. Use Level to match the bypassed volume.',
  'peak-limiter':
    'Sample peak limiter with 1 ms lookahead. Set the ceiling, then adjust input gain.',
  wah: 'Sweep Position by hand or leave it parked to emphasize a fixed frequency.',
  'auto-wah':
    'Pick harder for a wider sweep. Use negative Depth to sweep down.',
  'clean-boost':
    'Add gain before the amp. Raise the low cut to tighten the bass.',
  'treble-booster': 'Focus the upper frequencies before driving the amp.',
  'bias-fuzz':
    'Shape asymmetric clipping with Bias and tame the highs with Tone.',
  phaser:
    'Sweep phase notches around Center. Mix the dry signal back in to hear the notches.',
  flanger:
    'Blend a short moving delay with the guitar. Feedback changes the comb resonance.',
  vibrato:
    'Modulate pitch in cents without blending dry guitar. Nominal delay is 3 ms.',
  'harmonic-tremolo':
    'Alternate the volume above and below the crossover frequency.',
}

export function groupedModules(
  models: Model[],
  search: string,
  stars?: ReadonlySet<string>,
) {
  const query = search.trim().toLowerCase()
  const groups = new Map<string, Model[]>()
  for (const title of Object.values(categories)) groups.set(title, [])
  for (const model of models) {
    if (
      ['input', 'output'].includes(model.id) ||
      (stars && !stars.has(model.id))
    )
      continue
    const title = categories[model.category] ?? model.category
    if (
      !(title + ' ' + model.category + ' ' + model.name + ' ' + model.id)
        .toLowerCase()
        .includes(query)
    )
      continue
    if (!groups.has(title)) groups.set(title, [])
    groups.get(title)!.push(model)
  }
  return [...groups].filter(([, items]) => items.length)
}
