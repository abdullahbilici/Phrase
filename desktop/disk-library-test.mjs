import assert from 'node:assert/strict'
import {
  mkdtemp,
  rm,
  readdir,
  readFile,
  writeFile,
  mkdir,
  symlink,
  unlink,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createMedia } from './media.mjs'
import { encodeWav } from './media-wav.mjs'
import { sourceFolder } from './disk-library.mjs'

const pcm = { channels: [Float32Array.of(0, 0.1, 0.25, -0.1)], rate: 48000 }
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'phrase-sources-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = createMedia(root)
  const refresh = () => store.library({ action: 'refresh' })
  assert.deepEqual((await refresh()).media, [])
  return { root, refresh, ...store }
}

test('Refreshing reads current rigs, isolates bad entries and skips symlinks', async (t) => {
  const { root, refresh, library } = await setup(t)
  const rig = join(root, 'Rigs', 'amp.json')
  const valid = {
    id: 'amp',
    version: 1,
    nodes: [{}],
    scenes: [{}],
    active: 0,
    name: 'First',
  }
  await writeFile(rig, JSON.stringify(valid))
  await writeFile(join(root, 'Rigs', 'other.json'), JSON.stringify(valid))
  await writeFile(join(root, 'Rigs', 'corrupt.json'), '{')
  const backing = join(root, 'Backing tracks', 'Guide.wav')
  await writeFile(backing, await encodeWav(pcm))
  if (process.platform !== 'win32')
    await symlink(backing, join(root, 'Backing tracks', 'Alias.wav'))
  await assert.rejects(sourceFolder(root, '../Media'))
  const a = await refresh()
  assert.deepEqual(a.saved, [valid])
  assert.deepEqual(a.errors, ['corrupt.json', 'other.json'])
  assert.equal(a.media.length, 1)
  assert.equal(a.media[0].name, 'Guide')
  const id = a.media[0].id
  await library({ action: 'favorite', id, value: true })
  await writeFile(rig, JSON.stringify({ ...valid, name: 'Updated' }))
  const b = await refresh()
  assert.equal(b.saved[0].name, 'Updated')
  assert.equal(b.media[0].id, id)
  assert.deepEqual(b.state.favorites, [id])
  await unlink(rig)
  await unlink(backing)
  const c = await refresh()
  assert.deepEqual(c.saved, [])
  assert.deepEqual(c.media, [])
})

test('A selected revision remains readable after external edits; browsing makes no audio copies', async (t) => {
  const { root, refresh, readAudio, library } = await setup(t)
  const parent = join(root, 'Backing tracks', 'Songs')
  await mkdir(parent)
  const path = join(parent, 'Piece.wav')
  const audio = await encodeWav(pcm)
  await writeFile(path, audio)
  await writeFile(join(root, 'Media', 'draft.wav'), audio)
  await writeFile(join(parent, 'broken.wav'), 'bad')
  await writeFile(join(parent, '.hidden.wav'), audio)
  if (process.platform !== 'win32')
    await symlink(join(root, 'Media'), join(parent, 'Alias'))
  const first = await refresh()
  assert.equal(first.media.length, 1)
  assert.deepEqual(first.errors, ['Backing tracks/Songs/broken.wav'])
  assert.equal(
    first.state.folders.find((x) => x.id === first.media[0].folder).name,
    'Songs',
  )
  const id = first.media[0].id
  assert.deepEqual((await refresh()).media, first.media)
  const copies = async () =>
    (await readdir(join(root, 'Media'))).filter(
      (f) => f.endsWith('.wav') && f !== 'draft.wav',
    )
  assert.deepEqual(await copies(), [])
  await Promise.all([readAudio({ id }), readAudio({ id })])
  assert.equal((await copies()).length, 1)
  const updated = { ...pcm, rate: 44100 }
  await writeFile(path, await encodeWav(updated))
  const next = await refresh()
  assert.equal(next.media.length, 1)
  assert.notEqual(next.media[0].id, id)
  assert.deepEqual(await readAudio({ id: next.media[0].id }), updated)
  await unlink(path)
  assert.equal((await refresh()).media.length, 0)
  assert.deepEqual(await createMedia(root).readAudio({ id }), pcm)
  assert.deepEqual(await readFile(join(root, 'Media', 'draft.wav')), audio)
  const other = createMedia(root)
  await other.saveAsset({
    asset: { name: 'Externally added', kind: 'backing' },
    audio: { original: pcm },
  })
  assert.equal((await refresh()).media[0].name, 'Externally added')
  assert.equal((await library({ action: 'state' })).folders.length, 2)
})

test('Loop, mix and backing playback use managed copies and reject a stale selection', async (t) => {
  const { root, refresh, transport } = await setup(t)
  const bytes = await encodeWav(pcm)
  for (const dir of ['Loops', 'Recordings', 'Backing tracks'])
    await writeFile(join(root, dir, 'Test.WAV'), bytes)
  const { media } = await refresh()
  assert.equal(media.length, 3)
  const request = async (command) => {
    assert.equal(command.path.startsWith(join(root, 'Media')), true)
    assert.deepEqual(await readFile(command.path), bytes)
    return { transport: {} }
  }
  for (const item of media) {
    if (item.kind === 'backing') {
      await unlink(join(root, 'Backing tracks', 'Test.WAV'))
      await assert.rejects(transport({ action: 'load', id: item.id }, request))
      continue
    }
    if (item.kind === 'recording') assert.deepEqual(item.tracks, ['mix'])
    await transport(
      item.kind === 'loop'
        ? { action: 'loop', command: 'load', id: item.id }
        : { action: 'load', id: item.id },
      request,
    )
  }
})
