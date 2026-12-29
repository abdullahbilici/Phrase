import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtemp,
  open,
  rm,
  writeFile,
  readFile,
  readdir,
  symlink,
  unlink,
  mkdir,
  rename,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'
import { createMedia } from './media.mjs'
import { written, restore } from './practice-source.ts'
import { encodeWav, decodeWav } from './media-wav.mjs'

async function setup(t) {
  const temp = await mkdtemp(join(tmpdir(), 'phrase-media-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const root = join(temp, 'profile'),
    dir = join(root, 'Media')
  const media = createMedia(root)
  return { root, dir, temp, ...media }
}
const mono = { rate: 48000, channels: [Float32Array.of(0, -0.25, 0.5, 1)] }
const stereo = {
  rate: 48000,
  channels: [...mono.channels, Float32Array.of(-1, 0.3, 0, 0)],
}

test('WAV validates boundaries, floats, PCM16 and channel order', async () => {
  const bytes = await encodeWav(stereo)
  assert.deepEqual(await decodeWav(bytes), stereo)
  await assert.rejects(decodeWav(bytes.subarray(0, -1)))
  await assert.rejects(
    encodeWav({ rate: 44100, channels: [Float32Array.of(NaN)] }),
  )
  bytes.writeFloatLE(Infinity, 44)
  await assert.rejects(decodeWav(bytes))
  const pcm = await encodeWav(mono)
  pcm.writeUInt16LE(1, 20)
  pcm.writeUInt16LE(2, 32)
  pcm.writeUInt16LE(16, 34)
  pcm.writeInt16LE(-32768, 44)
  assert.equal((await decodeWav(pcm)).channels[0][0], -1)
})

function starterLessons() {
  return ['Pulse', 'Pitch gate'].map((name, i) => ({
    skill: 'Solo',
    bpm: 60 + i * 15,
    piece: written(name, i ? 'A3+1:2' : 'C4 C4'),
  }))
}
test('First launch installs valid exercises once and preserves their IDs on reopen', async (t) => {
  const { root, seedExercises, library } = await setup(t)
  const lessons = starterLessons()
  await Promise.all([seedExercises(lessons), seedExercises(lessons)])
  const items = await library({ action: 'list' })
  const { folders, locations } = await library({ action: 'state' })
  assert.equal(folders.length, 1)
  assert.equal(folders[0].name, 'Exercises')
  assert.equal(items.length, lessons.length)
  for (const [i, item] of items.entries()) {
    assert.equal(item.kind, 'exercise')
    assert.equal(item.name, lessons[i].piece.title)
    assert.equal(item.bpm, lessons[i].bpm)
    assert.equal(item.folder, folders[0].id)
    assert.equal(locations[item.id], item.folder)
    assert.deepEqual(item.data, lessons[i])
    assert.equal(restore(item.data, item.name).piece.title, item.name)
  }
  const again = createMedia(root)
  await again.seedExercises(lessons)
  assert.deepEqual(await again.library({ action: 'list' }), items)
})

test('Starter setup respects an existing title and later edits, moves and favorites', async (t) => {
  const { root, seedExercises, library, saveAsset } = await setup(t)
  const folder = await library({ action: 'folder', name: 'My own' })
  const original = await saveAsset({
    asset: {
      kind: 'exercise',
      name: 'PULSE',
      bpm: 90,
      folder: folder.id,
      data: { skill: 'Solo', bpm: 90, piece: written('PULSE', 'B2') },
    },
  })
  await seedExercises(starterLessons())
  const items = await library({ action: 'list' })
  assert.equal(items.length, 2)
  assert.deepEqual(items[0], original)
  const id = items[1].id
  const updated = await saveAsset({
    asset: {
      id,
      kind: 'exercise',
      name: 'Retitled',
      bpm: 100,
      data: { skill: 'Solo', bpm: 100, piece: written('Retitled', 'E3') },
    },
  })
  await library({ action: 'move', id, folder: folder.id })
  await library({ action: 'favorite', id, value: true })
  const again = createMedia(root)
  await again.seedExercises(starterLessons())
  assert.deepEqual(await again.library({ action: 'list' }), [
    original,
    { ...updated, folder: folder.id },
  ])
  assert.deepEqual((await again.library({ action: 'state' })).favorites, [id])
})

test('An empty catalog after removal does not reinstall starter exercises', async (t) => {
  const { root, dir, seedExercises } = await setup(t)
  await seedExercises(starterLessons())
  // There is no general delete IPC yet. Simulate removal in the disposable profile.
  const path = join(dir, 'library.json')
  const db = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(db.assets.length, 2)
  db.assets = []
  db.locations = {}
  db.folders = []
  await writeFile(path, JSON.stringify(db))
  const again = createMedia(root)
  await again.seedExercises(starterLessons())
  assert.deepEqual(await again.library({ action: 'list' }), [])
  assert.deepEqual((await again.library({ action: 'state' })).folders, [])
})

test('A malformed seed leaves no partial entries and allows retry', async (t) => {
  const { seedExercises, library } = await setup(t)
  await assert.rejects(
    seedExercises([starterLessons()[0], { piece: { title: '' } }]),
  )
  assert.deepEqual(await library({ action: 'list' }), [])
  await seedExercises(starterLessons())
  assert.equal((await library({ action: 'list' })).length, 2)
})

test('nested folders and rig associations survive reload without touching rig files', async (t) => {
  const { root, library, saveAsset } = await setup(t)
  const parent = await library({ action: 'folder', name: 'Songs' })
  const { id: folder } = await library({
    action: 'folder',
    parent: parent.id,
    name: 'Song',
  })
  const rig = 'My Rig'
  await mkdir(join(root, 'Rigs'))
  const file = join(root, 'Rigs', rig + '.json')
  await writeFile(file, JSON.stringify({ id: rig }))
  const { id } = await saveAsset({
    asset: { kind: 'exercise', name: 'Timing', data: { rig } },
  })
  await Promise.all([
    library({ action: 'move', id, folder }),
    library({ action: 'favorite', id: rig, value: true }),
    library({ action: 'move', id: rig, folder }),
    library({ action: 'recent', id }),
    library({ action: 'recent', id: rig }),
  ])
  const reload = createMedia(root)
  const state = await reload.library({ action: 'state' })
  assert.equal(state.folders[1].parent, parent.id)
  assert.deepEqual(state.locations, { [id]: folder, [rig]: folder })
  assert.deepEqual(state.favorites, [rig])
  assert.deepEqual(state.recent, [rig, id])
  assert.equal((await reload.library({ action: 'list' }))[0].folder, folder)
  assert.equal(await readFile(file, 'utf8'), JSON.stringify({ id: rig }))
  await assert.rejects(library({ action: 'move', id, folder: 'unknown' }))
  await assert.rejects(library({ action: 'move', id: '__proto__', folder }))
})

test('import copies the selected file and export round trips it', async (t) => {
  const { root, temp } = await setup(t)
  const source = join(temp, 'Song.wav'),
    dest = join(temp, 'Export.wav')
  await writeFile(source, await encodeWav(stereo))
  const media = createMedia(root, async () => ({
    showOpenDialog: () => ({ filePaths: [source] }),
    showSaveDialog: () => ({ filePath: dest }),
  }))
  const item = await media.library({ action: 'import', path: '/ignored' })
  await unlink(source)
  assert.deepEqual(item.peaks, [1, Math.fround(0.3), 0.5, 1])
  assert.equal(item.name, 'Song')
  const audio = await createMedia(root).readAudio({ id: item.id })
  assert.deepEqual(audio, stereo)
  await media.exportAudio({ name: 'Song', audio })
  assert.deepEqual(await decodeWav(await readFile(dest)), stereo)
})

test(
  'macOS imports compressed audio through afconvert',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { root, temp } = await setup(t)
    const formats = spawnSync('/usr/bin/afconvert', ['-hf'], {
      encoding: 'utf8',
    })
    if (!(formats.stdout + formats.stderr).includes("'aac '"))
      return t.skip('AAC encoder unavailable')
    const source = join(temp, 'Track.m4a'),
      input = join(temp, 'Input.wav')
    await writeFile(
      input,
      await encodeWav({ rate: 48000, channels: [new Float32Array(48000)] }),
    )
    execFileSync('/usr/bin/afconvert', [
      '-f',
      'm4af',
      '-d',
      'aac',
      input,
      source,
    ])
    const media = createMedia(root, async () => ({
      showOpenDialog: () => ({ filePaths: [source] }),
    }))
    const item = await media.library({ action: 'import' })
    assert.ok(Math.abs(item.duration - 1) < 0.1)
  },
)

test('mix edits keep original tracks and fail atomically', async (t) => {
  const { root, dir, saveAsset } = await setup(t)
  const asset = await saveAsset({
    asset: { name: 'Session', kind: 'recording' },
    audio: { dry: mono, wet: mono },
  })
  await saveAsset({
    asset: { ...asset, data: { project: { version: 1 } } },
    audio: { mix: stereo },
  })
  await assert.rejects(saveAsset({ asset, audio: { mix: mono, wet: mono } }))
  const reload = createMedia(root)
  assert.deepEqual(await reload.readAudio(asset), stereo)
  assert.deepEqual(await reload.readAudio({ ...asset, track: 'dry' }), mono)
  assert.equal((await readdir(dir)).length, 4)
  await assert.rejects(reload.readAudio({ ...asset, track: '../library.json' }))
})

test('symlinks cannot redirect catalog or audio reads', async (t) => {
  const { dir, temp, saveAsset, readAudio, library } = await setup(t)
  const asset = await saveAsset({
    asset: { name: 'Audio', kind: 'backing' },
    audio: { original: mono },
  })
  const external = join(temp, 'external.wav')
  const file = join(
    dir,
    (await readdir(dir)).find((n) => n.endsWith('.wav')),
  )
  await rename(file, external)
  await symlink(external, file)
  await assert.rejects(readAudio(asset))
  const index = join(dir, 'library.json')
  await rename(index, external)
  await symlink(external, index)
  await assert.rejects(library({ action: 'list' }))
})

test('shutdown seals both tracks once, even if publication needs recovery', async (t) => {
  const { root, dir, transport, close, saveAsset } = await setup(t)
  const backing = await saveAsset({
    asset: { kind: 'backing', name: 'Track' },
    audio: { original: stereo },
  })
  let finishes = 0,
    paths
  async function request(command) {
    assert.equal(command.op, 'transport')
    if (command.action === 'load') {
      assert.deepEqual(await decodeWav(await readFile(command.path)), stereo)
    } else if (command.action === 'record') {
      assert.ok(command.dryPath.startsWith(dir))
      assert.ok(command.wetPath.startsWith(dir))
      paths = command
    } else if (command.action === 'finish') {
      finishes++
      await writeFile(paths.dryPath, await encodeWav(mono))
      await writeFile(paths.wetPath, await encodeWav(mono))
    } else assert.fail(command.action)
    return { transport: { recordStart: 2, bpm: 92, recordSeconds: 4 / 48000 } }
  }
  await transport({ action: 'load', id: backing.id, path: 'ignored' }, request)
  await transport(
    { action: 'record', rigId: 'rig', scene: 'Clean', dryPath: 'ignored' },
    request,
  )
  const index = join(dir, 'library.json')
  await rename(index, index + '.bak')
  await mkdir(index)
  await assert.rejects(close(request))
  await rm(index, { recursive: true })
  await rename(index + '.bak', index)
  const media = createMedia(root)
  const [, take] = await media.library({ action: 'list' })
  assert.equal(finishes, 1)
  assert.deepEqual(take.data, {
    rigId: 'rig',
    scene: 'Clean',
    start: 2,
    backingId: backing.id,
    backingLoop: false,
    backingPlaying: false,
  })
  assert.equal(take.bpm, 92)
  assert.deepEqual(take.tracks, ['dry', 'wet'])
  assert.deepEqual(await media.readAudio(take), mono)
  assert.deepEqual(await media.readAudio({ ...take, track: 'dry' }), mono)
  assert.equal((await media.library({ action: 'list' })).length, 2)
})

test('closing while the writer starts waits for it and reset retains the saved take', async (t) => {
  const { root, transport, close, reset } = await setup(t)
  let paths,
    finished = 0
  async function request(command) {
    if (command.action === 'record') paths = command
    if (command.action === 'finish') {
      finished++
      const audio = await encodeWav(mono)
      await Promise.all([
        writeFile(paths.dryPath, audio),
        writeFile(paths.wetPath, audio),
      ])
    }
    return { transport: { recordStart: 0, bpm: 120, recordSeconds: 4 / 48000 } }
  }
  await Promise.all([
    transport({ action: 'record', rigId: 'rig', scene: 'Lead' }, request),
    close(request),
    close(request),
    reset(),
  ])
  assert.equal(finished, 1)
  assert.equal((await createMedia(root).library({ action: 'list' })).length, 1)
})

test('a dead engine leaves aligned playable frames and the next engine can record', async (t) => {
  const { root, transport, close, reset, library, readAudio } = await setup(t)
  let paths
  const record = { action: 'record', rigId: 'my-rig', scene: 'Intro' }
  await transport(record, async (command) => {
    paths = command
    return {
      transport: { recordStart: 3, bpm: 95, playing: true, repeat: true },
    }
  })
  const unfinished = await encodeWav(mono)
  unfinished.writeUInt32LE(36, 4)
  unfinished.writeUInt32LE(0, 40)
  await writeFile(paths.dryPath, unfinished)
  await writeFile(paths.wetPath, unfinished.subarray(0, -3))
  await assert.rejects(
    close(async () => {
      throw Error('Audio host closed')
    }),
  )
  await reset()
  const [take] = await library({ action: 'list' })
  assert.equal(take.data.recovered, true)
  assert.equal(take.data.backingLoop, true)
  assert.equal(take.data.backingPlaying, true)
  assert.equal(take.data.start, 3)
  for (const track of ['dry', 'wet']) {
    const audio = await readAudio({ id: take.id, track })
    assert.deepEqual(audio.channels[0], mono.channels[0].slice(0, 3))
  }
  assert.deepEqual(await readFile(paths.dryPath), unfinished)
  await transport(record, async (command) => {
    await writeFile(command.dryPath, await encodeWav(mono))
    await writeFile(command.wetPath, await encodeWav(mono))
    return { transport: { recordStart: 0, bpm: 90 } }
  })
  await close(async () => ({ transport: { recordSeconds: 4 / 48000 } }))
  assert.equal((await createMedia(root).library({ action: 'list' })).length, 2)
})

test('restart recovers a take even when shutdown never ran', async (t) => {
  const { root, transport } = await setup(t)
  await transport(
    { action: 'record', rigId: 'rig', scene: 'Lead' },
    async (cmd) => {
      await writeFile(cmd.dryPath, await encodeWav(mono))
      await writeFile(cmd.wetPath, await encodeWav(mono))
      return { transport: { recordStart: 1, bpm: 120 } }
    },
  )
  const media = createMedia(root)
  const [take] = await media.library({ action: 'list' })
  assert.equal(take.data.recovered, true)
  assert.deepEqual(await media.readAudio(take), mono)
})

test('a legacy take over 512 MiB opens in contiguous sections without duplicating audio', async (t) => {
  const { root, dir, transport, close } = await setup(t)
  let paths
  await transport(
    { action: 'record', rigId: 'rig', scene: 'Lead' },
    async (command) => {
      paths = command
      await writeFile(command.dryPath, await encodeWav(mono))
      await writeFile(command.wetPath, await encodeWav(mono))
      return { transport: { recordStart: 10, bpm: 120 } }
    },
  )
  const { take } = await close(async () => ({
    transport: { recordSeconds: 4 / 48000 },
  }))
  const file = join(dir, 'library.json')
  const db = JSON.parse(await readFile(file, 'utf8'))
  const frames = 50 * 60 * 48000
  delete db.assets[0].range
  db.assets[0].duration = frames / 48000
  await writeFile(file, JSON.stringify(db))
  await writeLongTake(paths, frames)
  const media = createMedia(root)
  const parts = await media.library({ action: 'list' })
  assert.equal(parts[0].id, take.id)
  assert.equal(parts.length, 5)
  assert.equal(parts.at(-1).data.sourceOffset, 2400)
  let offset = 0
  for (const item of parts) {
    assert.equal(item.data.sourceOffset, offset / 48000)
    assert.equal(item.data.start, 0)
    const { channels } = await media.readAudio(item)
    if (!offset) assert.deepEqual(channels[0].slice(0, 4), mono.channels[0])
    offset += channels[0].length
    if (offset === frames)
      assert.deepEqual(channels[0].slice(-4), mono.channels[0])
  }
  assert.equal(offset, frames)
  assert.equal((await readdir(dir)).length, 3)
  await checkLastMix(media, parts.at(-1))
})

async function writeLongTake(paths, frames) {
  for (const path of [paths.dryPath, paths.wetPath]) {
    const handle = await open(path, 'w+')
    try {
      const header = await encodeWav(mono)
      header.writeUInt32LE(36 + frames * 4, 4)
      header.writeUInt32LE(frames * 4, 40)
      await handle.write(header, 0, header.length, 0)
      await handle.write(header, 44, 16, 44 + (frames - 4) * 4)
    } finally {
      await handle.close()
    }
  }
}

test('24 minutes of mono input becomes three sections safe for a 48 kHz stereo mix', async (t) => {
  const { root, transport, close, saveAsset } = await setup(t)
  const backing = await saveAsset({
    asset: { kind: 'backing', name: 'Loop' },
    audio: {
      original: { rate: 48000, channels: [new Float32Array(7 * 48000)] },
    },
  })
  await transport({ action: 'load', id: backing.id }, async () => ({
    transport: {},
  }))
  await transport(
    { action: 'record', rigId: 'rig', scene: 'Lead' },
    async (paths) => {
      await writeLongTake(paths, 24 * 60 * 48000)
      return {
        transport: { recordStart: 3, repeat: true, playing: true, bpm: 100 },
      }
    },
  )
  const { take } = await close(async () => ({
    transport: { recordSeconds: 1440 },
  }))
  const media = createMedia(root)
  const parts = (await media.library({ action: 'list' })).filter(
    (a) => a.kind === 'recording',
  )
  assert.deepEqual(
    parts.map((a) => a.duration),
    [600, 600, 240],
  )
  assert.deepEqual(
    parts.map((a) => a.data.sourceOffset),
    [0, 600, 1200],
  )
  assert.deepEqual(
    parts.map((a) => a.data.start),
    [3, 1, 6],
  )
  await checkLastMix(media, parts.at(-1))
  for (const part of parts) {
    assert.equal(part.data.sourceId, take.id)
    const {
      channels: [channel],
    } = await media.readAudio(part)
    assert.equal(channel.length, part.duration * 48000)
    assert.ok(44 + channel.length * 8 <= 512 * 1024 ** 2)
  }
})

// Opt in to rendering full-length stereo buffers on machines with enough RAM.
async function checkLastMix(media, item) {
  if (process.env.PHRASE_LONG_MIX_TEST !== '1') return
  const { empty, key, clip, mix } = await import('./studio-audio.ts')
  const p = empty(),
    t = p.tracks[1]
  t.takes[0] = [clip(item.id, 0, item.duration)]
  const audio = await media.readAudio(item)
  const output = mix(p, new Map([[key(t, item.id), audio]]))
  const saved = await media.saveAsset({
    asset: { kind: 'recording', name: 'Mix', data: { project: p } },
    audio: { mix: output },
  })
  assert.equal(saved.duration, item.duration)
  const reopened = await media.readAudio(saved)
  assert.equal(reopened.channels.length, 2)
  assert.equal(reopened.channels[0].length, item.duration * 48000)
}

const jamCommand = (offset) => ({
  action: 'record',
  jam: true,
  offset,
  rigId: 'rig',
  scene: 'Lead',
})
const draftOf = (media) => media.library({ action: 'jamDraft' })
async function startPass(
  media,
  offset,
  values,
  {
    rate = 48000,
    deviceRate = rate,
    start = 0,
    wet = values.map((x) => -x),
    jam = true,
  } = {},
) {
  const request = async (cmd) => {
    if (cmd.op === 'meters') return { rate: deviceRate }
    if (cmd.action === 'record') {
      const encode = (v) =>
        encodeWav({ rate, channels: [Float32Array.from(v)] })
      await writeFile(cmd.dryPath, await encode(values))
      await writeFile(cmd.wetPath, await encode(wet))
      return {
        transport: {
          recordStart: start,
          bpm: 105,
          playing: true,
          repeat: false,
        },
      }
    }
    assert.equal(cmd.action, 'finish')
    return { transport: { recordSeconds: values.length / rate } }
  }
  await media.transport(
    jam
      ? jamCommand(offset)
      : { action: 'record', rigId: 'rig', scene: 'Lead' },
    request,
  )
  return request
}
async function pass(media, offset, values, options) {
  const request = await startPass(media, offset, values, options)
  return (await media.transport({ action: 'finish' }, request)).take
}
async function assertAudio(media, item, values) {
  for (const track of ['dry', 'wet']) {
    const { channels, rate } = await media.readAudio({ id: item.id, track })
    assert.equal(rate, 48000)
    assert.deepEqual(channels, [
      Float32Array.from(values, (x) => (track === 'dry' ? x : -x)),
    ])
  }
}

test('Jam punch preserves both tails, appends and saves once in a nested folder', async (t) => {
  const media = await setup(t)
  const { root, dir } = media
  assert.equal(await draftOf(media), null)
  const backing = await media.saveAsset({
    asset: { name: 'Track', kind: 'backing' },
    audio: { original: stereo },
  })
  await media.transport({ action: 'load', id: backing.id }, async () => ({
    transport: {},
  }))
  await pass(media, 0, [1, 2, 3, 4, 5], { start: 1 / 48000 })
  const second = await pass(media, 1 / 48000, [0, 9], { start: 2 / 48000 })
  assert.deepEqual(second.peaks, [1, 0, 9, 4, 5])
  assert.equal(second.data.start, 1 / 48000)
  assert.equal(second.data.backingId, backing.id)
  await assertAudio(media, second, [1, 0, 9, 4, 5])
  const third = await pass(media, second.duration, [6, 7])
  const reopened = createMedia(root)
  assert.deepEqual(await draftOf(reopened), third)
  await assertAudio(reopened, third, [1, 0, 9, 4, 5, 6, 7])
  assert.equal(third.duration, 7 / 48000)
  assert.deepEqual(await reopened.library({ action: 'list' }), [backing])
  assert.deepEqual((await reopened.library({ action: 'state' })).recent, [])
  await assert.rejects(
    reopened.library({ action: 'jamSave', name: 'Song', folder: 'missing' }),
  )
  assert.deepEqual(await draftOf(reopened), third)
  const parent = await reopened.library({ action: 'folder', name: 'Albums' })
  const folder = await reopened.library({
    action: 'folder',
    name: 'Tracks',
    parent: parent.id,
  })
  const saved = await reopened.library({
    action: 'jamSave',
    name: 'Song',
    folder: folder.id,
  })
  assert.equal(saved.folder, folder.id)
  assert.equal(saved.name, 'Song')
  assert.equal(await draftOf(reopened), null)
  await assert.rejects(
    reopened.library({ action: 'jamSave', name: 'Duplicate', folder: '' }),
  )
  await pass(reopened, 0, [8, 9])
  await reopened.library({ action: 'jamDiscard' })
  assert.equal(await draftOf(createMedia(root)), null)
  await assertAudio(reopened, saved, [1, 0, 9, 4, 5, 6, 7])
  assert.deepEqual(await reopened.library({ action: 'list' }), [backing, saved])
  assert.equal((await readdir(dir)).filter((n) => n.endsWith('.wav')).length, 3)
})

test('Jam rejects invalid offsets, device rate changes and destructive edits while recording', async (t) => {
  const media = await setup(t)
  const first = await pass(media, 0, [1, 2, 3], { start: 10 })
  assert.equal(first.data.start, 0)
  for (const offset of [NaN, -1, 1, Infinity])
    await assert.rejects(startPass(media, offset, [9]), /offset/)
  await assert.rejects(startPass(media, 0, [9], { rate: 44100 }), /sample rate/)
  assert.deepEqual(await draftOf(media), first)
  const request = await startPass(media, 1 / 48000, [5, 6, 7])
  await assert.rejects(media.library({ action: 'jamDiscard' }))
  await assert.rejects(media.library({ action: 'jamSave', name: 'During' }))
  await media.close(request)
  await assertAudio(media, await draftOf(media), [1, 5, 6, 7])
  assert.deepEqual(await media.library({ action: 'list' }), [])
})

test('interrupted Jam punch recovers common frames only and Studio still publishes immediately', async (t) => {
  const media = await setup(t)
  await pass(media, 0, [1, 2, 3, 4])
  await startPass(media, 1 / 48000, [8, 9], { wet: [-8] })
  const reopened = createMedia(media.root)
  const recovered = await draftOf(reopened)
  assert.equal(recovered.data.recovered, true)
  await assertAudio(reopened, recovered, [1, 8, 3, 4])
  const studio = await pass(reopened, 0, [3, 5], { jam: false })
  assert.deepEqual(await reopened.library({ action: 'list' }), [studio])
  assert.deepEqual(await draftOf(reopened), recovered)
  await assertAudio(reopened, studio, [3, 5])
})

test('Jam never replaces an existing draft with a failed or incompatible punch', async (t) => {
  const media = await setup(t)
  const original = await pass(media, 0, [1, 2, 3])
  await assert.rejects(
    pass(media, 0, [7], { deviceRate: 48000, rate: 44100 }),
    /sample rate/,
  )
  assert.deepEqual(await draftOf(media), original)
  await assert.rejects(
    pass(media, 0, [7, 8], { wet: [9] }),
    /tracks do not match/,
  )
  await startPass(media, 0, [8])
  await assert.rejects(
    media.transport({ action: 'finish' }, async () => {
      throw Error('Recording failed. Check disk speed and free space.')
    }),
  )
  const restored = createMedia(media.root)
  assert.deepEqual(await draftOf(restored), original)
  await assertAudio(restored, original, [1, 2, 3])
  assert.deepEqual(await restored.library({ action: 'list' }), [])
})

test('Jam retries a failed catalog write without merging an append twice', async (t) => {
  const media = await setup(t)
  const original = await pass(media, 0, [1, 2, 3])
  const request = await startPass(media, original.duration, [4])
  const index = join(media.dir, 'library.json')
  await rename(index, index + '.bak')
  await mkdir(index)
  await assert.rejects(media.close(request))
  await rm(index, { recursive: true })
  await rename(index + '.bak', index)
  const restored = createMedia(media.root)
  const merged = await draftOf(restored)
  await assertAudio(restored, merged, [1, 2, 3, 4])
  assert.deepEqual(await draftOf(restored), merged)
  assert.equal(
    (await readdir(media.dir)).filter((n) => n.endsWith('.wav')).length,
    2,
  )
})

test('Saved loop owns a separate WAV after the Jam source is discarded', async (t) => {
  const media = await setup(t)
  const draft = await pass(media, 0, [0.2, 0.4, 0.1, 0.8])
  const wet = await media.readAudio({ id: draft.id, track: 'wet' })
  const original = {
    rate: wet.rate,
    channels: wet.channels.map((c) => c.slice(1, 3)),
  }
  const folder = (await media.library({ action: 'folder', name: 'Ideas' })).id
  const asset = {
    kind: 'loop',
    name: 'Take',
    folder,
    bpm: 100,
    data: { bars: 2 },
  }
  const item = await media.saveAsset({ asset, audio: { original } })
  await media.library({ action: 'jamDiscard' })
  const reopened = createMedia(media.root)
  assert.deepEqual(await reopened.readAudio({ id: item.id }), original)
  assert.deepEqual(await reopened.library({ action: 'list' }), [item])
  assert.equal(
    (await readdir(media.dir)).filter((n) => n.endsWith('.wav')).length,
    1,
  )
  await assert.rejects(
    reopened.saveAsset({
      asset: { ...asset, id: item.id },
      audio: { original },
    }),
    /read-only/,
  )
  await assert.rejects(
    reopened.saveAsset({
      asset,
      audio: { original: { rate: 8000, channels: [new Float32Array(960001)] } },
    }),
    /120 seconds/,
  )
  await assert.rejects(reopened.saveAsset({ asset, audio: { mix: stereo } }))
  await assert.rejects(
    reopened.saveAsset({ asset: { ...asset, bpm: 10 }, audio: { original } }),
  )
})

test('Counted capture, live save and reload use managed files and preserve tempo', async (t) => {
  const media = await setup(t)
  const run = (command, data, callback) =>
    media.transport({ action: 'loop', command, path: 'bad', ...data }, callback)
  const transport = { loopState: 'playing', loopBpm: 95, loopBars: 4 }
  await run('record', { bars: 4 }, async (cmd) => {
    assert.deepEqual(cmd, {
      op: 'transport',
      action: 'loop',
      command: 'record',
      bars: 4,
    })
    return { transport }
  })
  let staging
  await run('save', { name: 'Blues', folder: '' }, async (cmd) => {
    staging = cmd.path
    assert.ok(staging.startsWith(media.dir + '/'))
    await writeFile(cmd.path, await encodeWav(mono))
    return { transport }
  })
  await assert.rejects(readFile(staging), { code: 'ENOENT' })
  const [item] = await media.library({ action: 'list' })
  assert.equal(item.kind, 'loop')
  assert.equal(item.bpm, 95)
  assert.equal(item.data.bars, 4)
  await run('load', { id: item.id }, async (cmd) => {
    assert.notEqual(cmd.path, staging)
    assert.deepEqual(await decodeWav(await readFile(cmd.path)), mono)
    assert.equal(cmd.loopBpm, 95)
    assert.equal(cmd.bars, 4)
    return { transport }
  })
  await assert.rejects(
    run('save', { name: 'Failed', folder: '' }, async (cmd) => {
      await writeFile(cmd.path, 'incomplete')
      throw Error('writer failed')
    }),
    /writer failed/,
  )
  assert.equal(
    (await readdir(media.dir)).filter((n) => n.endsWith('.wav')).length,
    1,
  )
  const wrong = await media.saveAsset({
    asset: { kind: 'backing', name: 'Music' },
    audio: { original: stereo },
  })
  await assert.rejects(
    run('load', { id: wrong.id }, () => assert.fail()),
    /Expected a loop/,
  )
})

test('Save destination reuses root folders and never moves existing items', async (t) => {
  const { library, saveAsset } = await setup(t)
  const custom = await library({ action: 'folder', name: 'My set' })
  const existing = await library({ action: 'folder', name: 'RECORDINGS' })
  const asset = await saveAsset({
    asset: { name: 'Pinned', kind: 'recording', folder: custom.id },
    audio: { dry: mono },
  })
  const pick = (name) => library({ action: 'destination', name })
  assert.equal(await pick('recording'), existing.id)
  const [a, b] = await Promise.all([pick('loop'), pick('loop')])
  assert.equal(a, b)
  for (const kind of ['exercise', 'backing', 'rig']) await pick(kind)
  assert.deepEqual(
    (await library({ action: 'state' })).folders.map((f) => f.name),
    ['My set', 'RECORDINGS', 'Loops', 'Exercises', 'Backing tracks', 'Rigs'],
  )
  assert.equal((await library({ action: 'list' }))[0].folder, custom.id)
  await assert.rejects(pick('wrong'))
})

test('Backing reads a saved recording mix first, then wet, then dry', async (t) => {
  const media = await setup(t)
  const wet = { ...mono, channels: [Float32Array.of(0.3, 0.4, 0.2, 0.1)] }
  for (const audio of [
    { dry: mono },
    { dry: mono, wet },
    { dry: mono, wet, mix: stereo },
  ]) {
    const take = await media.saveAsset({
      asset: { name: 'Recorded', kind: 'recording' },
      audio,
    })
    const expected = audio.mix ?? audio.wet ?? audio.dry
    assert.deepEqual(await media.readAudio({ id: take.id }), expected)
    await media.transport({ action: 'load', id: take.id }, async (cmd) => {
      assert.deepEqual(await decodeWav(await readFile(cmd.path)), expected)
      return { transport: { playing: false } }
    })
  }
})

test('Jam backing loads only the selected section and removes its temporary WAV', async (t) => {
  const media = await setup(t)
  await pass(media, 0, [1, 2, 3, 4])
  const item = await media.library({
    action: 'jamSave',
    folder: '',
    name: 'Jam pass',
  })
  const file = join(media.dir, 'library.json')
  const db = JSON.parse(await readFile(file))
  db.assets[0].range = { start: 1, count: 2 }
  await writeFile(file, JSON.stringify(db))
  let staging
  const request = async (cmd) => {
    staging = cmd.path
    const part = await decodeWav(await readFile(staging))
    assert.deepEqual(part.channels[0], Float32Array.of(-2, -3))
    return { transport: {} }
  }
  await media.transport({ action: 'load', id: item.id }, request)
  await assert.rejects(readFile(staging), { code: 'ENOENT' })
  await assert.rejects(
    media.transport({ action: 'load', id: item.id }, async (cmd) => {
      await request(cmd)
      throw Error('Decoder failed')
    }),
    /Decoder failed/,
  )
  await assert.rejects(readFile(staging), { code: 'ENOENT' })
  assert.equal(
    (await readdir(media.dir)).filter((n) => n.endsWith('.wav')).length,
    2,
  )
})

const snap = (gain = 0) => ({
  patch: { version: 1, nodes: [], output: 'input' },
  inputGain: gain,
  block: 64,
  events: [],
  modelHashes: {},
  initialLevel: 10 ** (gain / 20),
})
async function recordDry(media, offset, values, snapshot, interrupted = false) {
  const request = async (cmd) => {
    if (cmd.op === 'meters') return { rate: 48000 }
    if (cmd.action === 'record') {
      assert.equal(cmd.wetPath, undefined)
      await writeFile(
        cmd.dryPath,
        await encodeWav({ rate: 48000, channels: [Float32Array.from(values)] }),
      )
      return {
        transport: {
          snapshot: { ...snapshot, events: [] },
          recordStart: 0,
          bpm: 120,
        },
      }
    }
    return { transport: { snapshot, recordSeconds: values.length / 48000 } }
  }
  await media.transport(jamCommand(offset / 48000), request)
  if (!interrupted)
    return (await media.transport({ action: 'finish' }, request)).take
}
const applyTestGain = async ({ inputGain, events, samples }) =>
  Float32Array.from(samples, (v, i) => {
    for (const e of events)
      if (e.frame <= i && e.inputGain !== undefined) inputGain = e.inputGain
    return v * 10 ** (inputGain / 20)
  })
test('Dry punch preserves outer automation, interrupted pass and private legacy audio', async (t) => {
  const { root, dir, ...legacy } = await setup(t)
  await pass(legacy, 0, [1, 2, 3, 4, 5, 6, 7, 8])
  const reopen = () => createMedia(root, undefined, applyTestGain)
  const media = reopen()
  const s = snap()
  s.events = [
    { frame: 2, inputGain: -20 },
    { frame: 4, inputGain: 0 },
  ]
  const draft = await recordDry(media, 1, [8, 7, 6, 5, 4, 3], s)
  assert.deepEqual(
    (await media.readAudio(draft)).channels[0],
    Float32Array.of(-1, 8, 7, 0.6, 0.5, 4, 3, -8),
  )
  await recordDry(media, 2, [9, 9], snap(), true)
  const recovered = reopen()
  const item = await draftOf(recovered)
  assert.ok(item.data.recovered)
  assert.deepEqual(
    (await recovered.readAudio(item)).channels[0],
    Float32Array.of(-1, 8, 9, 9, 0.5, 4, 3, -8),
  )
  const next = await recordDry(recovered, 0, [1, 2, 3, 4, 5, 6, 7, 8], snap())
  assert.deepEqual(
    (await recovered.readAudio(next)).channels[0],
    Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8),
  )
  assert.equal((await readdir(dir)).filter((n) => n.endsWith('.wav')).length, 1)
  await recovered.library({ action: 'jamDiscard' })
  assert.equal((await readdir(dir)).filter((n) => n.endsWith('.wav')).length, 0)
})

test('A single dry WAV renders wet and two Studio projects after restart without persisting mixes', async (t) => {
  const { root, dir } = await setup(t)
  const { empty, capture, recording } = await import('./studio-audio.ts')
  const reopen = () => createMedia(root, undefined, applyTestGain)
  const media = reopen()
  const take = await recordDry(media, 0, [0.125, 0.125, 0.125, 0.125], {
    ...snap(),
    events: [{ frame: 2, inputGain: -20 }],
  })
  assert.deepEqual(take.tracks, ['dry', 'wet'])
  assert.equal(take.hasRig, true)
  const saved = await media.library({
    action: 'jamSave',
    name: 'One pass',
    folder: '',
  })
  assert.deepEqual(
    (await reopen().readAudio(saved)).channels[0],
    Float32Array.of(0.125, 0.125, 0.0125, 0.0125),
  )
  const p = empty()
  capture(p, saved.id, 0, 4 / 48000)
  const first = await media.saveAsset({ asset: recording(p, 'First') })
  p.master = 40
  const second = await media.saveAsset({ asset: recording(p, 'Second') })
  const a = await reopen().readAudio(first),
    b = await reopen().readAudio(second)
  assert.ok(a.channels[0][0] > 0)
  assert.equal(a.channels[0][0], b.channels[0][0] * 2)
  await media.transport({ action: 'load', id: second.id }, async (cmd) => {
    assert.deepEqual(await decodeWav(await readFile(cmd.path)), b)
    return { transport: {} }
  })
  const db = JSON.parse(await readFile(join(dir, 'library.json')))
  assert.deepEqual(Object.keys(db.assets[0].files), ['dry'])
  assert.equal(db.assets[0].regions[0].snapshot.events[0].frame, 2)
  assert.deepEqual(
    (await readdir(dir)).filter((n) => n.endsWith('.wav')),
    [db.assets[0].files.dry + '.wav'],
  )
})

test('Large automation survives catalog failure, retry and save without enlarging the library', async (t) => {
  const { root, dir } = await setup(t)
  const open = () => createMedia(root, undefined, applyTestGain)
  const media = open()
  const first = await recordDry(media, 0, [1, 2, 3], snap())
  const index = join(dir, 'library.json')
  const s = snap()
  s.events = Array.from({ length: 3000 }, (_, frame) => ({
    frame,
    inputGain: -20,
  }))
  await media.transport(jamCommand(first.duration), async (cmd) => {
    if (cmd.op === 'meters') return { rate: 48000 }
    await writeFile(
      cmd.dryPath,
      await encodeWav({
        rate: 48000,
        channels: [new Float32Array(3000).fill(1)],
      }),
    )
    return { transport: { snapshot: snap(), recordStart: 0 } }
  })
  await rename(index, index + '.bak')
  await mkdir(index)
  await assert.rejects(
    media.close(async () => ({
      transport: { snapshot: s, recordSeconds: 3000 / 48000 },
    })),
  )
  await rm(index, { recursive: true })
  await rename(index + '.bak', index)
  assert.ok((await readFile(join(dir, 'finished.json'))).length > 65536)
  const recovered = open()
  const draft = await draftOf(recovered)
  assert.equal(draft.duration, 3003 / 48000)
  assert.deepEqual(await draftOf(recovered), draft)
  const saved = await recovered.library({ action: 'jamSave', name: 'Saved' })
  const files = await readdir(dir)
  assert.equal(files.filter((n) => n.startsWith('automation-')).length, 1)
  assert.equal(files.filter((n) => n.endsWith('.wav')).length, 1)
  assert.ok((await readFile(index)).length < 65536)
  const wet = await open().readAudio(saved)
  assert.deepEqual(
    wet.channels[0].slice(0, 5),
    Float32Array.of(1, 2, 3, 0.1, 0.1),
  )
})

test('Native offline take keeps frame automation and dry only through a project reopen', async (t) => {
  const { fileURLToPath } = await import('node:url')
  const { startEngine } = await import('../bridge/host.mjs')
  const { reamp } = await import('./reamp.mjs')
  const { empty, capture, recording } = await import('./studio-audio.ts')
  const { root, dir } = await setup(t)
  const exe =
    process.env.PHRASE_STUDIO_ENGINE ??
    fileURLToPath(new URL('../build/phrase_live', import.meta.url))
  const open = () =>
    createMedia(root, undefined, (options) => reamp(exe, root, options))
  const media = open()
  const host = startEngine(exe, [
    '--offline',
    '--rate',
    '48000',
    '--block',
    '64',
  ])
  const request = async (cmd) => {
    const result = await host.request(cmd)
    assert.equal(result.ok, true, result.error)
    return result
  }
  try {
    await request({ op: 'preset', name: 'clean' })
    await media.transport(jamCommand(0), request)
    await request({ op: 'monitor', inputGain: -12 })
    await request({ op: 'preset', name: 'rhythm' })
    await request({ op: 'meters' })
    await media.transport({ action: 'finish' }, request)
  } finally {
    await host.close()
  }
  const item = await media.library({ action: 'jamSave', name: 'Native test' })
  const db = JSON.parse(await readFile(join(dir, 'library.json')))
  const s = db.assets[0].regions[0].snapshot
  assert.equal(s.block, 64)
  assert.ok(s.events.some((e) => Math.abs(e.inputGain + 12) < 0.01))
  assert.ok(s.events.some((e) => e.patch))
  const wet = await open().readAudio(item)
  assert.equal(wet.channels[0].length, item.duration * 48000)
  const p = empty()
  capture(p, item.id, 0, item.duration)
  for (const master of [40, 80]) {
    p.master = master
    const asset = await media.saveAsset({
      asset: recording(p, 'Mix ' + master),
    })
    const mix = await open().readAudio(asset)
    assert.equal(mix.channels.length, 2)
    assert.equal(mix.channels[0].length, wet.channels[0].length)
  }
  assert.equal((await readdir(dir)).filter((n) => n.endsWith('.wav')).length, 1)
  const samples = new Float32Array(8192).fill(0.25)
  const signal = await recordDry(media, 0, samples, {
    ...snap(),
    events: [{ frame: 2048, inputGain: -20 }],
  })
  const output = (await open().readAudio(signal)).channels[0]
  assert.equal(output[2047], 0.25)
  assert.ok(output[2048] < 0.25 && output[2048] > 0.24)
  assert.ok(Math.abs(output[8191] - 0.025) < 0.00001)
})
