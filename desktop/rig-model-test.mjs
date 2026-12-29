import assert from 'node:assert/strict'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { startEngine } from '../bridge/host.mjs'
import { builtHost } from './native.mjs'
import {
  register,
  rig,
  capture,
  patch,
  validDraft,
  compatibleModels,
  defaultParams,
} from './graph.ts'

test('Amp and cabinet swaps survive snapshots, history, comparison and reopening', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'phrase-model-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const stock = join(dirname(builtHost()), 'Models')
  await copyFile(join(stock, 'A2.nam'), join(dir, 'Test.nam'))
  await copyFile(join(stock, 'guitar_amp.wav'), join(dir, 'Test.wav'))
  const host = startEngine(builtHost(), ['--offline', '--assets', dir])
  t.after(() => host.close())
  const catalog = await host.catalog()
  register(catalog)
  const r = rig('Clean', await host.preset('clean'))
  const category = (kind) =>
    r.nodes.find((n) =>
      catalog.some((m) => m.id === n.model && m.category === kind),
    )
  const amp = category('amp'),
    cab = category('cabinet')
  const user = (node) =>
    compatibleModels(node.model).find((m) => m.id.startsWith('user-')).id
  const nam = user(amp),
    ir = user(cab)
  assert.deepEqual(compatibleModels('input'), [])
  assert.deepEqual(compatibleModels('delay'), [])
  const tone = capture(r)
  const second = tone.find((n) => n.id === amp.id)
  second.bypass = true
  second.mute = true
  r.scenes.push({ name: 'Second', tone })
  let saved
  globalThis.window = {
    phrase: {
      dirty() {},
      save(doc) {
        saved = JSON.stringify(doc)
      },
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: {},
    configurable: true,
  })
  globalThis.requestAnimationFrame = () => 0
  const s = await import('./state.ts')
  s.choose(new s.Draft(r))
  s.changeModel(amp.id, ir)
  s.changeModel(cab.id, nam)
  s.changeModel(amp.id, amp.model)
  assert.equal(s.d.past.length, 0)
  s.changeModel(amp.id, nam)
  const changed = s.d.r
  s.setParam(amp, Object.keys(amp.params)[0], 99)
  assert.equal(s.d.r, changed)
  assert.deepEqual(changed.edges, r.edges)
  assert.deepEqual(s.find(amp.id), {
    ...amp,
    model: nam,
    params: defaultParams(nam),
  })
  for (const [i, scene] of changed.scenes.entries()) {
    assert.deepEqual(
      scene.tone,
      r.scenes[i].tone.map((n) =>
        n.id === amp.id ? { ...n, model: nam, params: defaultParams(nam) } : n,
      ),
    )
  }
  s.history()
  assert.deepEqual(s.d.r, r)
  s.history(true)
  assert.deepEqual(s.d.r, changed)
  s.changeModel(cab.id, ir)
  s.swap()
  assert.equal(s.find(amp.id).model, nam)
  assert.equal(s.find(cab.id).model, ir)
  s.swap()
  const param = catalog.find((m) => m.id === nam).parameters[0]
  const value = param.max === param.initial ? param.min : param.max
  s.setParam(s.find(amp.id), param.id, value)
  const first = structuredClone(s.d.r.scenes[0])
  s.scene(1)
  s.setParam(s.find(amp.id), param.id, value)
  s.resetModule(amp.id)
  assert.deepEqual(s.find(amp.id).params, defaultParams(nam))
  assert.equal(s.find(amp.id).bypass, true)
  assert.equal(s.find(amp.id).mute, true)
  assert.deepEqual(s.d.r.scenes[0], first)
  s.resetScene(1)
  assert.equal(s.find(amp.id).model, nam)
  await s.save()
  const reopened = JSON.parse(saved)
  assert.ok(validDraft(reopened))
  s.choose(new s.Draft(reopened))
  for (const i of [0, 1]) {
    s.scene(i)
    assert.equal(s.find(amp.id).params[param.id], i ? param.initial : value)
    assert.equal(s.find(cab.id).model, ir)
    await host.apply(patch(s.d.r))
  }
})
