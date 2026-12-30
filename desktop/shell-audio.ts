import type { Device, Options } from './state.ts'

type Connection = Omit<
  Options,
  'inputGain' | 'outputGain' | 'waves' | 'outputRate'
>

export function connection({
  input,
  output,
  channel,
  rate,
  block,
  pedal,
}: Options): Connection {
  return { input, output, channel, rate, block, pedal }
}

export function remembered(raw: string | null) {
  if (!raw) return
  try {
    const value = JSON.parse(raw)
    if (
      typeof value.input === 'string' &&
      value.input &&
      typeof value.output === 'string' &&
      typeof value.pedal === 'boolean' &&
      (!value.pedal || value.input === 'NUX NGA-8BT') &&
      [value.channel, value.rate, value.block].every(
        (n) => Number.isSafeInteger(n) && n > 0,
      )
    )
      return connection(value)
  } catch {
    // Corrupt preferences must never prevent an offline launch.
  }
}

function valid(list: number[] = []) {
  return list.filter((n) => Number.isSafeInteger(n) && n > 0)
}

function closest(list: number[], target: number) {
  return list.reduce(
    (best, n) =>
      !best || Math.abs(n - target) < Math.abs(best - target) ? n : best,
    0,
  )
}

// Shared between the renderer and Electron preflight. A single physical
// device must use one duplex format. Separate devices run their own clocks.
export function available(devices: Device[], opts: Connection) {
  const input = devices.find((x) => x.name === opts.input && x.inputs > 0)
  const output = devices.find((x) => x.name === opts.output && x.outputs > 0)
  const shared = !!output && opts.input === opts.output && !input?.separate
  const outputRates = valid(output?.outputRates ?? output?.rates)
  const outputBlocks = valid(output?.outputBlocks ?? output?.blocks)
  const rates = valid(input?.inputRates ?? input?.rates).filter(
    (n) => !shared || outputRates.includes(n),
  )
  const blocks = valid(input?.inputBlocks ?? input?.blocks).filter(
    (n) => !shared || outputBlocks.includes(n),
  )
  const outputRate = shared ? opts.rate : closest(outputRates, 48000)
  const issue = !input
    ? opts.input
      ? 'Input unavailable. Reconnect it or choose another input.'
      : 'Choose an input to start.'
    : opts.output && !output
      ? 'Output unavailable. Reconnect it or choose another output.'
      : opts.channel > input.inputs || opts.channel < 1
        ? 'Choose an available input channel.'
        : output && !outputRates.length
          ? 'No supported output format.'
          : !rates.includes(opts.rate) || !blocks.includes(opts.block)
            ? 'Choose a supported input sample rate and buffer.'
            : ''
  return { input, rates, blocks, outputRate, issue }
}

export function fitFormat(devices: Device[], opts: Options, prefer48 = false) {
  const { input, rates, blocks } = available(devices, opts)
  if (!input) return opts
  return {
    ...opts,
    rate:
      (prefer48 || !rates.includes(opts.rate)) && rates.length
        ? closest(rates, 48000)
        : opts.rate,
    block:
      !blocks.includes(opts.block) && blocks.length
        ? closest(blocks, opts.block || 64)
        : opts.block,
  }
}

export function formatArgs(devices: Device[], opts: Options) {
  const { issue, outputRate } = available(devices, opts)
  if (issue) throw Error(issue)
  if (opts.outputRate !== undefined && opts.outputRate !== outputRate)
    throw Error('Output format changed. Rescan devices.')
  const args = ['--rate', String(opts.rate), '--block', String(opts.block)]
  if (opts.output)
    args.push('--output', opts.output, '--output-rate', String(outputRate))
  return { args, outputRate }
}

export function conversion(rate: number, outputRate: number) {
  return outputRate && rate !== outputRate
    ? `Resampling · ${rate / 1000} → ${outputRate / 1000} kHz`
    : ''
}

export function switchDevice(
  devices: Device[],
  opts: Options,
  key: 'input' | 'output',
  name: string,
) {
  const next = { ...opts, [key]: name }
  if (key === 'input' && name !== opts.input) {
    next.channel = 1
    next.pedal = false
  }
  return fitFormat(devices, next, name !== opts[key])
}

// A different physical output may be much louder at the same monitor gain.
export function safeStart(previous: Options, selected: Options): Options {
  return {
    ...selected,
    outputGain:
      selected.output === previous.output
        ? selected.outputGain
        : Math.min(selected.outputGain, -16),
  }
}

export async function outputId(output: string) {
  if (!output) return ''
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
    (d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default',
  )
  const normalize = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/, '')
  const matches = devices.filter(
    (d) => normalize(d.label) === normalize(output),
  )
  if (matches.length !== 1 || !('setSinkId' in AudioContext.prototype))
    throw Error('Check the selected output in Audio settings.')
  return matches[0].deviceId
}
