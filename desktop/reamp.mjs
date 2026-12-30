import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'

const maxBytes = 512 * 1024 ** 2
let pending = Promise.resolve()

// Only the main process supplies paths. Never pass renderer data as CLI options.
export function reamp(exe, assets, options) {
  const result = pending.then(() => render(exe, assets, options))
  pending = result.then(
    () => {},
    () => {},
  )
  return result
}

async function render(exe, assets, { patch, samples, rate, ...snapshot }) {
  if (!isAbsolute(exe) || !isAbsolute(assets) || assets.includes('\0'))
    throw Error('Invalid audio engine path')
  if (
    !(samples instanceof Float32Array) ||
    !samples.length ||
    samples.byteLength > maxBytes
  )
    throw Error('Expected a non-empty mono recording up to 512 MiB')
  if (!Number.isInteger(rate) || rate < 44100 || rate > 96000)
    throw Error('Reamping requires a sample rate between 44100 and 96000 Hz')
  if (
    patch?.version !== 1 ||
    !Array.isArray(patch.nodes) ||
    patch.nodes.length > 256
  )
    throw Error('Invalid rig')
  const header =
    JSON.stringify({
      ...snapshot,
      assets,
      patch,
      rate,
      frames: samples.length,
    }) + '\n'
  if (Buffer.byteLength(header) > 16 * 1024 * 1024) throw Error('Rig too large')

  const wet = new Float32Array(samples.length)
  const output = Buffer.from(wet.buffer)
  const input = Buffer.from(
    samples.buffer,
    samples.byteOffset,
    samples.byteLength,
  )
  const child = spawn(exe, ['--reamp'], { windowsHide: true })
  await new Promise((resolve, reject) => {
    let offset = 0
    let diagnostic = ''
    let failure
    function stop(error) {
      failure ??= error
      child.kill('SIGKILL')
    }
    const timeout = setTimeout(() => stop(Error('Reamping timed out')), 120000)
    child.once('error', (error) => {
      failure ??= error
    })
    // An invalid rig can close stdin early. Wait for the engine's diagnostic.
    child.stdin.on('error', (error) => {
      failure ??= error
    })
    child.stdout.on('error', stop)
    child.stderr.on('error', stop)
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      diagnostic = (diagnostic + chunk).slice(-2048)
    })
    child.stdout.on('data', (chunk) => {
      timeout.refresh()
      if (chunk.length > output.length - offset)
        return stop(Error('Unexpected rig output'))
      offset += chunk.copy(output, offset)
    })
    child.once('close', (code) => {
      clearTimeout(timeout)
      if (code && diagnostic.trim())
        reject(Error(diagnostic.trim().split('\n').at(-1)))
      else if (failure) reject(failure)
      else if (code !== 0 || offset !== output.length)
        reject(Error('Incomplete rig output'))
      else resolve()
    })
    child.stdin.write(header)
    child.stdin.end(input)
  })
  return wet
}
