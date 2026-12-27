import { fileURLToPath } from 'node:url'
import { rhythm } from './practice-source.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMedia } from './media.mjs'
import { startEngine } from '../bridge/host.mjs'
import { rig, register } from './graph.ts'
import { catalog, mergeAssets, describe, kinds } from './library-model.ts'

test('Mixed library, nested destinations and compatible searches survive reopening', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phrase-library-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { library, saveAsset } = createMedia(root)
  const parent = await library({ action: 'folder', name: 'Songs' })
  const child = await library({
    action: 'folder',
    parent: parent.id,
    name: 'Set',
  })
  const other = await library({ action: 'folder', name: 'Practice' })
  const engine = startEngine(
    process.env.PHRASE_ENGINE ||
      fileURLToPath(new URL('../build/phrase_live', import.meta.url)),
  )
  try {
    register(await engine.catalog())
  } finally {
    await engine.close()
  }
  const r = rig('Clean')
  const drafts = new Map([[r.id, { r }]])
  const exercise = await saveAsset({
    asset: {
      kind: 'exercise',
      name: 'Timing',
      bpm: 90,
      data: { skill: 'Timing', bpm: 90, piece: rhythm(2) },
      folder: other.id,
    },
  })
  await library({ action: 'move', id: r.id, folder: child.id })
  for (const id of [r.id, exercise.id]) {
    await library({ action: 'favorite', id, value: true })
    await library({ action: 'recent', id })
  }
  async function reopen(allowed) {
    const { library } = createMedia(root)
    const state = await library({ action: 'state' })
    return catalog(
      mergeAssets(await library({ action: 'list' }), state, drafts),
      state,
      allowed,
    )
  }
  const mixed = await reopen(kinds)
  assert.deepEqual(
    mixed.results({ section: 'recent' }, '').map((a) => a.id),
    [exercise.id, r.id],
  )
  assert.deepEqual(
    mixed
      .results({ section: 'favorites', kind: 'exercise' }, '')
      .map((a) => a.id),
    [exercise.id],
  )
  assert.equal(
    mixed.results({ section: 'skill', skill: 'Timing' }, '90 BPM')[0].id,
    exercise.id,
  )
  assert.deepEqual(mixed.results({ section: 'all', kind: 'rig' }, 'Timing'), [])
  const rigs = await reopen(['rig'])
  assert.deepEqual(rigs.children(false).get(''), [parent])
  assert.deepEqual(rigs.children(true).get(''), [parent, other])
  assert.equal(rigs.results({ section: 'favorites' }, '').length, 1)
  const [item] = rigs.results({ section: 'all', kind: 'rig' }, '')
  assert.equal(describe(item), 'Rig · 1 scene')
  assert.deepEqual(
    rigs.path(item.folder).map((f) => f.name),
    ['My library', 'Songs', 'Set'],
  )
  const home = { section: 'folder', id: '' }
  assert.deepEqual(rigs.results(home, 'SongS'), [item])
  assert.deepEqual(rigs.results(home, 'Timing'), [])
  await library({ action: 'move', id: r.id, folder: '' })
  await library({ action: 'favorite', id: r.id, value: false })
  const moved = await reopen(['rig'])
  assert.equal(moved.results(home, '')[0].id, r.id)
  assert.deepEqual(moved.results({ section: 'favorites' }, ''), [])
  assert.equal(moved.results({ section: 'recent' }, '')[0].folder, '')
})

test('All Loops filters across folders without exposing other assets', () => {
  const item = {
    kind: 'loop',
    name: 'Jam',
    folder: 'a',
    id: 'l',
    duration: 8,
    bpm: 120,
    data: { bars: 4 },
  }
  const source = { kind: 'recording', name: 'Jam', id: 'r' }
  const state = {
    folders: [{ id: 'a', parent: '', name: 'Blues' }],
    favorites: ['l'],
    recent: ['r', 'l'],
  }
  const mixed = catalog([item, source], state, kinds)
  assert.deepEqual(mixed.results({ section: 'all', kind: 'loop' }, 'Blues'), [
    item,
  ])
  assert.equal(describe(item), 'Loop · 0:08 · 4 bars · 120 BPM')
  const filtered = catalog([item, source], state, ['loop'])
  assert.deepEqual(filtered.results({ section: 'recent' }, ''), [item])
  assert.deepEqual(filtered.results({ section: 'favorites' }, ''), [item])
})
