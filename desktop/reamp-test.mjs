import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { reamp } from './reamp.mjs'

const exe = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL('../build/phrase_live', import.meta.url))
const assets = await mkdtemp(join(tmpdir(), 'Phrase Models ü-'))
try {
  const samples = Float32Array.from({ length: 262153 }, (_, i) => Math.sin(i / 31) / 4).subarray(4)
  const original = samples.slice()
  const patch = { version: 1, nodes: [], output: 'input' }
  const render = (args = {}) => reamp(exe, assets, { patch, rate: 48000, samples, ...args })
  await assert.rejects(render({ rate: 8000 }), /sample rate/)
  await assert.rejects(render({ samples: new Uint8Array(5) }), /mono/)
  await assert.rejects(render({ samples: Float32Array.of(NaN) }), /Invalid dry audio/)
  await assert.rejects(render({ patch: { ...patch, output: 'missing' } }), /Missing source/)
  const first = render()
  await assert.rejects(render(), /Another recording/)
  assert.deepEqual(await first, original)

  const node = { id: 'fx', model: 'soft-overdrive', a: 'input', params: { drive: 24 } }
  const effect = (overrides) =>
    render({
      patch: { version: 1, nodes: [{ ...node, ...overrides }], output: 'fx' },
      samples: samples.subarray(0, 4099),
      rate: 44100,
    })
  const wet = await effect()
  assert.equal(wet.length, 4099)
  assert.ok(wet.every(Number.isFinite) && wet.some((x) => x !== 0))
  assert.notDeepEqual(wet, original.subarray(0, wet.length))
  assert.deepEqual(wet, await effect())
  assert.ok((await effect({ mute: true })).every((x) => x === 0))
  for (const rate of [44100, 48000, 96000]) {
    for (const length of [1, 17, 512, 517]) {
      const dry = new Float32Array(length)
      dry[0] = 0.125
      dry[length - 1] = -0.25
      const aligned = await render({
        patch: {
          version: 1,
          nodes: [{ id: 'lim', model: 'peak-limiter', a: 'input' }],
          output: 'lim',
        },
        rate,
        samples: dry,
      })
      assert.deepEqual(aligned, dry)
    }
  }
  const mono = await render({
    patch: {
      version: 1,
      nodes: [
        { id: 'amp', model: 'nam-a2', a: 'input' },
        { id: 'cab', model: 'cab-ir', a: 'amp' },
      ],
      output: 'cab',
    },
    rate: 96000,
    samples: samples.subarray(0, 8193),
  })
  assert.equal(mono.length, 8193)
  assert.ok(mono.every(Number.isFinite) && mono.some((x) => x !== 0))
  assert.deepEqual(samples, original)

  for (const frames of [1, 3]) {
    const header = JSON.stringify({ patch, rate: 96000, frames, assets }) + '\n'
    const input = Buffer.concat([Buffer.from(header), Buffer.alloc(8)])
    const result = spawnSync(exe, ['--reamp'], { input, timeout: 10000 })
    assert.equal(result.status, 1)
    assert.match(result.stderr.toString(), /Invalid dry audio|Invalid reamp stream/)
  }
  console.log('Offline reamp passed')
} finally {
  await rm(assets, { recursive: true, force: true })
}
