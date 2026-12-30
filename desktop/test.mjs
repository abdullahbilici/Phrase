import { builtHost } from './native.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startEngine } from '../bridge/host.mjs'
import {
  register,
  factoryRig,
  validDraft,
  patch,
  parallel,
  rig,
  connect,
  detach,
  block,
  insert,
  recall,
  capture,
} from './graph.ts'
test('Real engine, routing and scene round trips', async () => {
  const engine = startEngine(
    process.env.PHRASE_ENGINE || builtHost(),
  )
  try {
    register(await engine.catalog())
    const mono = factoryRig('Mono', await engine.preset('mono'))
    assert.ok(validDraft(mono))
    for (const [i, gain] of [-18, -9, 0].entries()) {
      recall(mono, mono.scenes[i].tone)
      const active = await engine.apply(patch(mono))
      assert.equal(active.nodes[0].params.gain, gain)
    }
    for (const r of [
      parallel(),
      parallel(true),
      rig('Empty'),
      ...(await Promise.all(
        ['lead', 'clean', 'rhythm'].map(async (name) =>
          rig(name, await engine.preset(name)),
        ),
      )),
    ]) {
      assert.ok(validDraft(r))
      const doc = patch(r)
      await engine.apply(doc)
      assert.deepEqual(await engine.get(), doc)
    }
    const r = parallel()
    assert.throws(() => connect(r, ['n3', 0, 'n0', 0]), /loop/)
    const n = block('chorus')
    r.nodes.push(n)
    assert.throws(() => patch(r), /Incomplete/)
    insert(r, n.id, r.edges[0])
    await engine.apply(patch(r))
    const tone = capture(r)
    r.nodes.find((n) => n.model === 'mixer').params.balance = 0
    n.mute = true
    recall(r, tone)
    assert.deepEqual(capture(r), tone)
    detach(r, n.id)
    r.nodes.splice(r.nodes.indexOf(n), 1)
    assert.ok(validDraft(r))
    const doc = patch(r)
    await engine.apply(doc)
    await assert.rejects(engine.apply({ ...doc, output: 'missing' }))
    assert.deepEqual(await engine.get(), doc)
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => engine.set('n2', 'mix', i)),
    )
    assert.equal(
      (await engine.get()).nodes.find((n) => n.id === 'n2').params.mix,
      99,
    )
    assert.equal((await engine.request({ op: 'meters' })).live, false)
    assert.ok((await engine.request({ op: 'preview', id: 'n0' })).output.length)
  } finally {
    await engine.close()
  }
})

test('Calibration accounts for trim, rejects clipping and ignores idle noise', async () => {
  const { suggestedTrim } = await import('./calibration.ts')
  assert.equal(suggestedTrim(0.1, 0), 8)
  assert.equal(suggestedTrim(0.1, -6), 2)
  assert.equal(suggestedTrim(0.5, 0), -6)
  assert.equal(suggestedTrim(0.01, 0), 12)
  for (const level of [0, 0.001, NaN, 1])
    assert.equal(suggestedTrim(level, 0), null)
})
