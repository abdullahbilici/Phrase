import assert from 'node:assert/strict'
import test from 'node:test'
import { startEngine } from '../bridge/host.mjs'
import { builtHost } from './native.mjs'
import {
  block,
  livePatch,
  parallel,
  patch,
  register,
  rig,
  silentPatch,
  validDraft,
} from './graph.ts'

test('A disconnected Output mutes the engine without rewriting the saved graph', async (t) => {
  const engine = startEngine(builtHost(), ['--offline'])
  t.after(() => engine.close())
  register(await engine.catalog())
  let recording = false,
    saved
  const calls = []
  globalThis.window = {
    phrase: {
      dirty() {},
      save(r) {
        saved = JSON.stringify(r)
      },
      async apply(doc) {
        if (recording && doc.output === 'silent')
          throw Error('Finish recording before changing Rig latency.')
        calls.push(doc)
        await engine.apply(doc)
      },
      async set() {
        assert.fail('Must send the complete routing change')
      },
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: {},
    configurable: true,
  })
  // Audio startup must flush the pending patch without waiting for a paint.
  globalThis.requestAnimationFrame = () => 0
  const s = await import('./state.ts')
  const clean = rig('Clean', await engine.preset('clean'))
  const full = patch(clean)
  const output = clean.edges.pop()
  s.choose(new s.Draft(clean))
  await s.flushRig()
  assert.equal(s.ui.error, '')
  assert.match(s.ui.pathWarning, /Guitar muted/)
  assert.deepEqual(await engine.get(), silentPatch)
  await s.save()
  assert.ok(validDraft(JSON.parse(saved)))
  assert.deepEqual(JSON.parse(saved).edges, clean.edges)
  const reconnect = () => s.change((r) => r.edges.push(output))
  const disconnect = () => s.change((r) => r.edges.pop())
  reconnect()
  await s.flushRig()
  assert.deepEqual(await engine.get(), full)
  disconnect()
  await s.flushRig()
  assert.deepEqual(await engine.get(), silentPatch)
  s.history()
  await s.flushRig()
  assert.deepEqual(await engine.get(), full)
  assert.equal(s.ui.pathWarning, '')

  // Keep latency during recording. A new Output ID forces a clean Session
  // transition so reverb from the muted interval cannot return.
  recording = true
  disconnect()
  await s.flushRig()
  const muted = await engine.get()
  assert.notEqual(muted.output, full.output)
  assert.equal(muted.nodes.find((n) => n.id === muted.output).mute, true)
  assert.deepEqual(
    muted.nodes.map((n) => n.model),
    full.nodes.map((n) => n.model),
  )
  const count = calls.length
  const amp = s.d.r.nodes.find((n) => n.model === 'clean-amp')
  const param = Object.keys(amp.params)[0]
  s.setParam(amp, param, amp.params[param] === 0 ? 1 : 0)
  await s.flushRig()
  assert.equal(calls.length, count)
  reconnect()
  await s.flushRig()
  assert.deepEqual(await engine.get(), patch(s.d.r))
  assert.equal(s.ui.error, '')

  recording = false
  const fork = parallel()
  const complete = patch(fork)
  fork.nodes.push(block('chorus'))
  assert.deepEqual(livePatch(fork).doc, complete)
  const mixer = fork.nodes.find((n) => n.model === 'mixer')
  fork.edges = fork.edges.filter((e) => e[2] !== mixer.id || e[3] !== 1)
  assert.equal(livePatch(fork).doc, undefined)
  const direct = rig('Direct')
  s.choose(new s.Draft(direct))
  await s.flushRig()
  assert.deepEqual(await engine.get(), patch(direct))
  disconnect()
  await s.flushRig()
  assert.deepEqual(await engine.get(), silentPatch)
})
