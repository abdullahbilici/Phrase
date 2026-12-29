import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  available,
  fitFormat,
  conversion,
  formatArgs,
  safeStart,
  connection,
  remembered,
  switchDevice,
} from './shell-audio.ts'

const options = {
  input: 'NUX NGA-8BT',
  output: 'Headphones',
  channel: 2,
  block: 64,
  rate: 48000,
  pedal: true,
  outputGain: -6,
  inputGain: 7,
  waves: false,
}
const devices = [
  {
    name: options.input,
    inputs: 2,
    outputs: 0,
    rates: [44100, 48000],
    blocks: [64, 128],
  },
  { name: 'Headphones', inputs: 0, outputs: 2, rates: [48000], blocks: [64] },
  { name: 'Speakers', inputs: 0, outputs: 2, rates: [44100], blocks: [128] },
]
test('Remember connection only, never levels or unrelated settings', () => {
  const saved = remembered(JSON.stringify({ ...options, autostart: true }))
  assert.deepEqual(saved, connection(options))
  assert.equal(saved.outputGain, undefined)
  assert.equal(saved.autostart, undefined)
  for (const invalid of [
    null,
    '{',
    '{}',
    JSON.stringify({ ...options, channel: 0 }),
    JSON.stringify({ ...options, input: 'Other' }),
  ])
    assert.equal(remembered(invalid), undefined)
})
test('Switching outputs keeps input format and pedal routing across split clocks', () => {
  const next = switchDevice(devices, options, 'output', 'Speakers')
  assert.deepEqual(next, {
    ...options,
    output: 'Speakers',
    rate: 48000,
    block: 64,
  })
  assert.equal(available(devices, next).issue, '')
  assert.equal(available(devices, next).outputRate, 44100)
  assert.equal(conversion(next.rate, 44100), 'Resampling · 48 → 44.1 kHz')
  assert.deepEqual(formatArgs(devices, next).args, [
    '--rate',
    '48000',
    '--block',
    '64',
    '--output',
    'Speakers',
    '--output-rate',
    '44100',
  ])
  assert.throws(
    () => formatArgs(devices, { ...next, outputRate: 48000 }),
    /Rescan/,
  )
  assert.equal(available(devices, options).issue, '')
})
test('Missing or incompatible devices block startup without changing the saved output', () => {
  assert.match(available([], options).issue, /Input unavailable/)
  assert.match(
    available(devices.slice(0, 1), options).issue,
    /Output unavailable/,
  )
  assert.match(available(devices, { ...options, channel: 3 }).issue, /channel/)
  assert.match(
    available(devices, { ...options, rate: 96000 }).issue,
    /sample rate/,
  )
  assert.equal(available(devices, { ...options, output: '' }).issue, '')
  assert.equal(options.output, 'Headphones')
})
test('Output changes cap monitor gain without raising quieter levels', () => {
  const next = switchDevice(devices, options, 'output', 'Speakers')
  assert.equal(safeStart(options, next).outputGain, -16)
  assert.equal(safeStart(options, { ...next, outputGain: -38 }).outputGain, -38)
  assert.equal(safeStart(options, options).outputGain, -6)
  assert.equal(next.outputGain, -6)
})

test('Module search retains category headings, filters favorites by ID and excludes terminals', async () => {
  const { groupedModules } = await import('./shell-catalog.ts')
  const { register, models } = await import('./graph.ts')
  register([
    { id: 'clean-amp', category: 'amp', name: 'Clean Amp', parameters: [] },
    { id: 'open-1x12', category: 'cabinet', name: 'Open 1x12', parameters: [] },
    {
      id: 'noise-gate',
      category: 'dynamics',
      name: 'Noise Gate',
      parameters: [],
    },
  ])
  const search = (q, stars) =>
    groupedModules(Object.values(models), q, stars).map(([category, items]) => [
      category,
      items.map((m) => m.id),
    ])
  assert.deepEqual(search('  aMps '), [
    ['Amps & Cabs', ['clean-amp', 'open-1x12']],
  ])
  assert.deepEqual(search('routing'), [['Routing', ['splitter', 'mixer']]])
  assert.deepEqual(search('', new Set(['noise-gate', 'input'])), [
    ['Dynamics & EQ', ['noise-gate']],
  ])
  assert.deepEqual(search('cabinet', new Set(['clean-amp'])), [])
})

test('Module picker groups models by family while keeping imported names searchable and old favorites usable', async () => {
  const { groupedModules, favoriteModuleIds } =
    await import('./shell-catalog.ts')
  const catalog = [
    { id: 'custom-nam', name: 'Fireball', category: 'amp' },
    { id: 'clean-amp', name: 'Clean Amp', category: 'amp' },
    { id: 'open-1x12', name: 'Open 1x12', category: 'cabinet' },
    { id: 'studio-ir', name: 'Wood Room', category: 'cabinet' },
  ]
  const items = (query, stars) =>
    groupedModules(catalog, query, stars).flatMap(([, group]) =>
      group.map(({ id, name }) => [id, name]),
    )
  const amp = ['clean-amp', 'Amp'],
    cabinet = ['open-1x12', 'Cabinet']
  assert.deepEqual(items(''), [amp, cabinet])
  assert.deepEqual(items(' FireBall '), [amp])
  assert.deepEqual(items('wood room'), [cabinet])
  const favorites = favoriteModuleIds(catalog, ['custom-nam', 'clean-amp'])
  assert.deepEqual(favorites, ['clean-amp'])
  assert.deepEqual(items('custom-nam', new Set(favorites)), [amp])
})

test('Directional capabilities override stale shared rates and migrate forced preferences', () => {
  const split = [
    {
      ...devices[0],
      rates: [],
      blocks: [],
      inputRates: [44100, 48000],
      inputBlocks: [64],
    },
    {
      ...devices[1],
      rates: [32000],
      outputRates: [44100, 48000],
      outputBlocks: [512],
    },
  ]
  const old = { ...options, rate: 44100, block: 128 }
  const initial = fitFormat(split, old, true)
  assert.equal(initial.rate, 48000)
  assert.equal(initial.block, 64)
  assert.equal(formatArgs(split, initial).outputRate, 48000)
  assert.equal(conversion(initial.rate, 48000), '')
  assert.equal(fitFormat(split, old).rate, 44100)
  assert.equal(available(split, old).issue.length > 0, true)
  const usb = [{ ...split[0], inputRates: [44100] }, split[1]]
  const next = fitFormat(usb, initial)
  assert.equal(next.rate, 44100)
  assert.equal(
    conversion(next.rate, formatArgs(usb, next).outputRate),
    'Resampling · 44.1 → 48 kHz',
  )
  assert.equal(available(usb, { ...next, output: '' }).outputRate, 0)
  assert.throws(
    () => formatArgs([usb[0], { ...usb[1], outputRates: [] }], next),
    /output format/,
  )
})
test('One duplex device needs a common physical format', () => {
  const usb = [
    { ...devices[0], outputs: 2, outputRates: [44100], outputBlocks: [128] },
  ]
  const next = switchDevice(usb, options, 'output', options.input)
  assert.equal(next.rate, 44100)
  assert.equal(next.block, 128)
  assert.equal(formatArgs(usb, next).outputRate, 44100)
  assert.throws(
    () => formatArgs([{ ...usb[0], outputRates: [96000] }], next),
    /sample rate/,
  )
})

test('A shared display name may represent two independent clocks', () => {
  const devices = [
    {
      name: 'Wireless',
      inputs: 1,
      outputs: 2,
      separate: true,
      rates: [],
      blocks: [],
      inputRates: [44100],
      outputRates: [48000],
      inputBlocks: [128],
      outputBlocks: [512],
    },
  ]
  const selected = fitFormat(devices, {
    ...options,
    input: 'Wireless',
    output: 'Wireless',
    channel: 1,
    pedal: false,
  })
  assert.equal(selected.rate, 44100)
  assert.equal(selected.block, 128)
  assert.equal(formatArgs(devices, selected).outputRate, 48000)
})

test('An independent output with no advertised buffers can use its driver default', () => {
  const output = { ...devices[1], outputBlocks: [] }
  assert.equal(formatArgs([devices[0], output], options).outputRate, 48000)
})
