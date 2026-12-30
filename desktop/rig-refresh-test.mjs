import assert from 'node:assert/strict'
import test from 'node:test'
import { register, rig } from './graph.ts'

test('Opening a library reconciles saved rigs without switching, applying or losing drafts', async () => {
  register([])
  const initial = [
    'Active',
    'Edited',
    'Updated',
    'Removed',
    'Legacy',
    'Clean',
  ].map((name) => rig(name))
  initial.at(-1).name = 'Locally overridden factory rig'
  let scheduled = 0
  globalThis.window = {
    addEventListener() {},
    setTimeout() {
      return 0
    },
    phrase: {
      async init() {
        return {
          saved: structuredClone(initial),
          factory: { Clean: { version: 1, nodes: [], output: 'input' } },
          errors: [],
          models: [],
        }
      },
      dirty() {
        assert.fail('A library scan must not change the document dirty flag')
      },
      apply() {
        assert.fail('A library scan must not send a patch')
      },
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: { current: 'active' },
    configurable: true,
  })
  globalThis.requestAnimationFrame = () => ++scheduled
  const s = await import('./state.ts')
  await s.init(() => {})
  assert.equal(scheduled, 1)
  assert.equal(s.library.get('clean').r.name, 'Locally overridden factory rig')
  const current = s.d,
    edited = s.library.get('edited'),
    legacy = s.library.get('legacy')
  const scratch = new s.Draft(rig('Unsaved'), false)
  s.library.set('unsaved', scratch)
  current.selected = 'output'
  legacy.view = { x: 1, y: 2, scale: 1.3 }
  legacy.past.push(rig('History'))
  edited.r.name = 'My edits'
  const saved = [
    ...initial.slice(0, 3).map((r) => ({ ...r, name: r.name + ' external' })),
    initial[4],
    rig('New file'),
    { ...rig('Invalid'), nodes: [] },
  ]
  const fresh = s.beginRigRefresh()
  fresh({ saved, errors: ['broken.json'] })
  assert.equal(s.d, current)
  assert.equal(s.library.get('active'), current)
  assert.equal(current.r.name, 'Active')
  assert.equal(current.selected, 'output')
  assert.equal(s.library.get('edited'), edited)
  assert.equal(edited.r.name, 'My edits')
  assert.equal(s.library.get('unsaved'), scratch)
  assert.equal(s.library.get('legacy'), legacy)
  assert.equal(s.library.get('legacy').past.length, 1)
  assert.equal(s.library.get('updated').r.name, 'Updated external')
  assert.equal(s.library.get('new-file').dirty, false)
  assert.equal(s.library.has('removed'), false)
  assert.equal(s.library.has('invalid'), false)
  assert.match(s.ui.message, /broken.json/)
  assert.match(s.ui.message, /invalid/)
  assert.equal(s.library.get('clean').r.name, 'Clean')
  assert.equal(localStorage.current, 'active')
  assert.equal(scheduled, 1)

  const late = s.beginRigRefresh()
  const pending = s.beginRigRefresh()
  const completed = s.library.get('updated')
  completed.r.name = 'Saved during scan'
  completed.remember(completed.r)
  pending({ saved: [rig('Second')], errors: [] })
  late({ saved: [], errors: [] })
  assert.equal(s.library.get('updated'), completed)
  assert.equal(s.library.has('second'), true)
  assert.equal(s.library.get('active'), current)
  assert.equal(s.library.has('clean'), true)
  assert.equal(s.library.has('new-file'), false)
  assert.throws(() => s.beginRigRefresh()({ errors: [] }), /Incomplete/)
  assert.equal(s.library.has('second'), true)
  assert.equal(scheduled, 1)
})
