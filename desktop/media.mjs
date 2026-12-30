import {
  extensions,
  folders,
  regular,
  readRigs,
  scanSources,
  verifySource,
} from './disk-library.mjs'
import { crop, renderRegions, renderProject } from './media-recipe.mjs'
import { mergeDraft } from './media-draft.mjs'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  readdir,
  realpath,
  open,
  mkdir,
  lstat,
  rename,
  unlink,
} from 'node:fs/promises'
import { sep, join, parse } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  decodeWav,
  encodeWav,
  summary,
  maxBytes,
  inspectTake,
  takeRange,
} from './media-wav.mjs'

const sectionSeconds = 600
const snapshotLimit = 16 * 1024 ** 2
const timelineLimit = 128 * 1024 ** 2
const catalogLimit = 32 * 1024 ** 2
const tracks = ['original', 'dry', 'wet', 'mix']
const kinds = ['backing', 'recording', 'loop']
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
function check(ok, message = 'Invalid library request') {
  if (!ok) throw Error(message)
}
function label(value) {
  check(
    typeof value === 'string' &&
      value.trim() &&
      value.length <= 255 &&
      !/[\x00-\x1f]/.test(value),
    'Enter a valid name',
  )
  return value.trim()
}
function identity(id) {
  check(
    typeof id === 'string' &&
      id.length > 0 &&
      id.length <= 255 &&
      !Object.hasOwn(Object.prototype, id),
  )
  return id
}
async function atomic(path, bytes, beforeRename) {
  const temp = path + '.' + randomUUID()
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    if (beforeRename) await beforeRename()
    await rename(temp, path)
    // Persist the directory entry before retiring an earlier mix.
    if (process.platform !== 'win32') {
      const directory = await open(parse(path).dir, 'r').catch(() => null)
      if (directory) {
        await directory.sync().catch(() => {})
        await directory.close().catch(() => {})
      }
    }
  } finally {
    await unlink(temp).catch(() => {})
  }
}
function serial() {
  let tail = Promise.resolve()
  return (task) => {
    const result = tail.then(task)
    tail = result.catch(() => {})
    return result
  }
}
function view({ files, range, regions, ...asset }) {
  if (regions) return { ...asset, tracks: ['dry', 'wet'], hasRig: true }
  return { ...asset, tracks: asset.virtualMix ? ['mix'] : Object.keys(files) }
}
// Project only supported media into the picker. Unknown records and their
// metadata must survive every catalog write, including moves and saves.
function visibleLibrary(db) {
  const assets = db.assets.filter((a) => kinds.includes(a.kind))
  const { folders, locations, favorites, recent } = db
  if (assets.length === db.assets.length)
    return { assets, state: { folders, locations, favorites, recent } }
  const parents = new Map(folders.map((f) => [f.id, f.parent]))
  const hidden = new Set(),
    hiddenFolders = new Set()
  function mark(set, id) {
    while (id && !set.has(id)) {
      set.add(id)
      id = parents.get(id)
    }
  }
  for (const a of db.assets) {
    if (kinds.includes(a.kind)) continue
    hidden.add(a.id)
    mark(hiddenFolders, locations[a.id] ?? a.folder)
  }
  const keep = new Set()
  const known = (id) => !hidden.has(id)
  const links = Object.entries(locations).filter(([id]) => known(id))
  for (const [, id] of links) mark(keep, id)
  for (const a of assets) mark(keep, a.folder)
  for (const f of folders) if (!hiddenFolders.has(f.id)) mark(keep, f.parent)
  return {
    assets,
    state: {
      folders: folders.filter(
        (f) => !hiddenFolders.has(f.id) || keep.has(f.id),
      ),
      locations: Object.fromEntries(links),
      recent: recent.filter(known),
      favorites: favorites.filter(known),
    },
  }
}
function folder(db, id = '') {
  check(id === '' || db.folders.some((f) => f.id === id), 'Folder not found')
  return id
}
function defaultFolder(db, name) {
  check(Object.hasOwn(folders, name))
  const target = folders[name]
  const existing = db.folders.find(
    (f) => !f.parent && f.name.toLowerCase() === target.toLowerCase(),
  )
  if (existing) return existing.id
  const item = { id: randomUUID(), name: target, parent: '' }
  db.folders.push(item)
  return item.id
}
function find(db, id) {
  const asset = db.assets.find((a) => a.id === identity(id))
  check(asset && kinds.includes(asset.kind), 'Asset not found')
  return asset
}
function select(files) {
  return files.mix ? 'mix' : files.wet ? 'wet' : files.dry ? 'dry' : 'original'
}

export function createMedia(
  root,
  dialogs = async () => (await import('electron')).dialog,
  reamp,
) {
  const dir = join(root, 'Media'),
    index = join(dir, 'library.json')
  const lock = serial(),
    engine = serial()
  async function ensure() {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    check((await lstat(dir)).isDirectory(), 'Invalid media directory')
  }
  function path(key) {
    check(typeof key === 'string' && uuid.test(key), 'Invalid audio reference')
    return join(dir, key + '.wav')
  }
  const revisions = new WeakMap()
  async function catalog() {
    await ensure()
    let bytes
    try {
      bytes = await regular(index, catalogLimit)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return {
        version: 1,
        folders: [],
        assets: [],
        locations: {},
        favorites: [],
        recent: [],
      }
    }
    const db = JSON.parse(bytes.toString())
    check(
      db.version === 1 &&
        [db.assets, db.folders, db.favorites, db.recent].every(Array.isArray) &&
        db.locations &&
        typeof db.locations === 'object' &&
        !Array.isArray(db.locations),
      'Cannot read library',
    )
    revisions.set(db, bytes)
    return db
  }
  // Large automation logs have independent, immutable sidecars. The old
  // journal, draft and backing files stay valid until the index is durable.
  function timelinePath(token) {
    check(
      typeof token === 'string' && uuid.test(token),
      'Invalid recording metadata',
    )
    return join(dir, 'automation-' + token + '.json')
  }
  async function getRegions(entry) {
    if (typeof entry.regions !== 'string') return entry.regions
    const regions = JSON.parse(
      (await regular(timelinePath(entry.regions), timelineLimit)).toString(),
    )
    check(Array.isArray(regions), 'Invalid recording metadata')
    return regions
  }
  async function retireDraft(db, obsolete) {
    if (typeof db.draft?.regions !== 'string') return
    const token = db.draft.regions
    check(
      !db.assets.some((item) => item.regions === token),
      'Recording metadata still in use',
    )
    db.draft.regions = await getRegions(db.draft)
    obsolete.push(timelinePath(token))
  }
  const unchanged = Symbol()
  // Publish audio before its references. Readers always see a complete revision.
  function update(change) {
    return lock(async () => {
      const db = await catalog(),
        created = [],
        obsolete = []
      let result
      try {
        result = await change(db, created, obsolete)
        if (result === unchanged) return
        for (const item of [...db.assets, db.draft]) {
          if (item?.kind !== 'recording' || !Array.isArray(item.regions))
            continue
          const metadata = Buffer.from(JSON.stringify(item.regions))
          if (metadata.length <= 65536) continue
          check(
            metadata.length <= timelineLimit,
            'Recording metadata too large',
          )
          const token = randomUUID(),
            file = timelinePath(token)
          await atomic(file, metadata)
          created.push(file)
          item.regions = token
        }
        const bytes = Buffer.from(JSON.stringify(db))
        check(bytes.length <= catalogLimit, 'Library metadata is too large')
        await atomic(index, bytes, async () => {
          const previous = revisions.get(db)
          const current = await regular(index, catalogLimit).catch((error) => {
            if (error.code !== 'ENOENT') throw error
          })
          check(
            previous ? current?.equals(previous) : !current,
            'Library changed on disk. Reopen it and try again.',
          )
        })
      } catch (error) {
        for (const file of created) await unlink(file).catch(() => {})
        throw error
      }
      for (const file of obsolete) await unlink(file).catch(() => {})
      return result
    })
  }

  async function clearStaging() {
    // Only our session's reserved staging names can survive a crash. The
    // desktop singleton calls this before starting playback.
    await ensure()
    for (const name of await readdir(dir)) {
      const [prefix, token, extension, temp, ...rest] = name.split('.')
      if (
        !prefix &&
        token?.startsWith('backing-') &&
        uuid.test(token.slice(8)) &&
        extension === 'wav' &&
        (temp === undefined || uuid.test(temp)) &&
        !rest.length
      )
        await unlink(join(dir, name)).catch(() => {})
    }
  }

  function saveAsset({ asset, audio = {} }, sourceId) {
    return update(async (db, created, obsolete) => {
      const { kind, name, id, bpm, data } = asset
      check(kinds.includes(kind))
      if (kind === 'loop') {
        if (audio.original)
          check(
            audio.original.channels?.[0]?.length <= audio.original.rate * 120,
            'Loops can be up to 120 seconds',
          )
        if (data?.bars !== undefined)
          check(
            Number.isSafeInteger(data.bars) && data.bars > 0 && data.bars <= 32,
            'Invalid bar count',
          )
        if (bpm !== undefined)
          check(
            Number.isFinite(bpm) && bpm >= 20 && bpm <= 400,
            'Invalid loop tempo',
          )
      }
      const prev = id === undefined ? undefined : find(db, id)
      check(!prev || prev.kind === kind, 'Cannot change asset type')
      check(
        !prev?.regions && !prev?.virtualMix,
        'Save the edited project under a new name',
      )
      if (sourceId && db.assets.some((a) => a.id === sourceId)) return unchanged
      const entry = prev ?? { id: sourceId ?? randomUUID(), kind, files: {} }
      if (sourceId) entry.external = true
      entry.name = label(name)
      if (bpm !== undefined) {
        check(Number.isFinite(bpm) && bpm > 0)
        entry.bpm = bpm
      }
      if (data !== undefined) entry.data = JSON.parse(JSON.stringify(data))
      const location = folder(
        db,
        sourceId
          ? (db.locations[sourceId] ?? asset.folder)
          : (asset.folder ?? entry.folder),
      )
      db.locations[entry.id] = entry.folder = location
      if (
        kind === 'recording' &&
        data?.project?.tracks &&
        !prev &&
        !audio.dry &&
        !audio.wet
      ) {
        const p = data.project
        check(
          p.version === 1 &&
            Number.isSafeInteger(p.take) &&
            Array.isArray(p.tracks),
        )
        for (const t of p.tracks)
          for (const take of t.takes)
            for (const clip of take) {
              find(db, clip.id)
            }
        check(
          Number.isFinite(asset.duration) && asset.duration > 0,
          'Missing project duration',
        )
        entry.virtualMix = true
        entry.duration = asset.duration
        if (audio.mix) Object.assign(entry, await summary(audio.mix))
        else if (Array.isArray(asset.peaks))
          entry.peaks = asset.peaks.slice(0, 1024)
        db.assets.push(entry)
        return view(entry)
      }
      for (const [key, input] of Object.entries(audio)) {
        check(
          kind === 'backing' || kind === 'loop'
            ? key === 'original'
            : kind === 'recording' && ['mix', 'wet', 'dry'].includes(key),
        )
        const old = entry.files[key]
        check(!old || key === 'mix', 'Source tracks are read-only')
        const token = randomUUID(),
          file = path(token)
        await atomic(file, await encodeWav(input))
        created.push(file)
        if (old) obsolete.push(path(old))
        entry.files[key] = token
      }
      const main = select(entry.files)
      check(entry.files[main], 'Missing audio')
      if (Object.hasOwn(audio, main))
        Object.assign(entry, await summary(audio[main]))
      if (!prev) db.assets.push(entry)
      return view(entry)
    })
  }

  async function readAudio({ id, track }, chain = []) {
    await materialize(id)
    check(!chain.includes(id) && chain.length < 32, 'Invalid project recursion')
    const entry = await lock(async () => {
      const db = await catalog()
      const item = db.draft?.id === id && db.draft ? db.draft : find(db, id)
      const { files, range } = item
      const key =
        track ??
        (item.virtualMix ? 'mix' : item.regions ? 'wet' : select(files))
      if (item.virtualMix && key === 'mix')
        return { project: item.data.project }
      if (item.regions && key === 'wet') {
        const regions = await getRegions(item)
        const dry = await withTrack(files.dry, false, (h) =>
          takeRange(h, range),
        )
        const legacy = new Map()
        for (const part of regions)
          if (part.legacyOffset !== undefined) {
            const audio = await withTrack(files.legacy, false, (h) =>
              takeRange(h, { start: part.legacyOffset, count: part.count }),
            )
            check(audio.rate === dry.rate, 'Legacy sample rate changed')
            legacy.set(part.legacyOffset, audio.channels[0])
          }
        return { regions, dry, legacy }
      }
      check(
        tracks.includes(key) && Object.hasOwn(files, key),
        'Track not found',
      )
      if (range && (key === 'dry' || key === 'wet'))
        return withTrack(files[key], false, (h) => takeRange(h, range))
      return regular(path(files[key]), maxBytes)
    })
    if (entry.project)
      return renderProject(
        entry.project,
        (source, track) => readAudio({ id: source, track }, [...chain, id]),
        reamp,
      )
    if (entry.regions)
      return renderRegions(
        entry.regions,
        entry.dry,
        (offset) => entry.legacy.get(offset),
        reamp,
      )
    return Buffer.isBuffer(entry) ? decodeWav(entry) : entry
  }

  async function importBacking(destination) {
    const dialog = await dialogs()
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Import backing track',
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions }],
    })
    if (canceled) return null
    const source = filePaths[0]
    const original = await decodeSource(source)
    return saveAsset({
      asset: { name: parse(source).name, kind: 'backing', folder: destination },
      audio: { original },
    })
  }
  async function decodeSource(source) {
    const { ext } = parse(source)
    check((await lstat(source)).isFile(), 'Select an audio file')
    let original
    if (ext.toLowerCase() === '.wav')
      original = await decodeWav(await regular(source, maxBytes))
    else {
      check(
        process.platform === 'darwin' &&
          extensions.includes(ext.slice(1).toLowerCase()),
      )
      await ensure()
      const temp = path(randomUUID())
      try {
        await promisify(execFile)(
          '/usr/bin/afconvert',
          ['-f', 'WAVE', '-d', 'LEF32', source, temp],
          { timeout: 120000 },
        ).catch(() => {
          throw Error('Cannot convert this audio file')
        })
        original = await decodeWav(await regular(temp, maxBytes))
      } finally {
        await unlink(temp).catch(() => {})
      }
    }
    return original
  }

  // Never store renderer-supplied paths. The first explicit use freezes this
  // revision in private storage so a saved project survives a moved source.
  let sources = new Map()
  const imports = new Map()
  async function materialize(id) {
    const entry = sources.get(id)
    if (!entry?.file) return
    if (imports.has(id)) return imports.get(id)
    const job = (async () => {
      if ((await catalog()).assets.some((a) => a.id === id)) return
      const file = await verifySource(root, entry)
      const audio = await decodeSource(file)
      await verifySource(root, entry)
      const { name, kind, folder } = entry.asset
      await saveAsset(
        { asset: { name, kind, folder }, audio: { [entry.track]: audio } },
        id,
      )
    })()
    imports.set(id, job)
    try {
      await job
    } finally {
      imports.delete(id)
    }
  }

  const refreshQueue = serial()
  function refresh() {
    return refreshQueue(async () => {
      const [{ saved, errors }, scan] = await Promise.all([
        readRigs(root),
        scanSources(root),
      ])
      const entries = scan.entries
      // Persist only missing folder IDs. A second visit is read-only.
      if (entries.size)
        await update((db) => {
          const initial = db.folders.length
          for (const entry of entries.values()) {
            let parent = defaultFolder(db, entry.kind)
            for (const name of entry.parts) {
              let item = db.folders.find(
                (f) =>
                  f.parent === parent &&
                  f.name.toLowerCase() === name.toLowerCase(),
              )
              if (!item) {
                item = { id: randomUUID(), name: label(name), parent }
                db.folders.push(item)
              }
              parent = item.id
            }
            entry.asset.folder = parent
          }
          if (db.folders.length === initial) return unchanged
        })
      const {
        assets,
        state: { folders, locations, favorites, recent },
      } = visibleLibrary(await catalog())
      const media = assets
        .filter((a) => !a.external || entries.has(a.id))
        .map(view)
      const ids = new Set(media.map((a) => a.id))
      for (const [id, entry] of entries) {
        if (ids.has(id)) continue
        locations[id] ??= entry.asset.folder
        media.push(entry.asset)
      }
      sources = entries
      return {
        media,
        state: { folders, locations, favorites, recent },
        saved,
        errors: [...errors, ...scan.errors],
      }
    })
  }

  async function exportAudio({ name, audio }) {
    const dialog = await dialogs()
    const base = label(name)
      .replace(/[\\/:]/g, '-')
      .replace(/\.wav$/i, '')
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Export audio',
      defaultPath: base + '.wav',
      filters: [{ name: 'WAV', extensions: ['wav'] }],
    })
    if (!canceled) {
      check(/\.wav$/i.test(filePath), 'Choose a WAV file')
      const parent = await realpath(parse(filePath).dir)
      const storage = await realpath(root)
      check(
        parent !== storage && !parent.startsWith(storage + sep),
        'Export outside the app storage folder',
      )
      await atomic(filePath, await encodeWav(audio))
    }
  }

  async function library({
    action,
    id,
    name,
    parent,
    folder: destination,
    value,
  }) {
    if (action === 'import') return importBacking(destination)
    if (['jamDraft', 'jamSave', 'jamDiscard'].includes(action))
      return engine(async () => {
        if (action !== 'jamDraft') check(!active, 'Finish recording first')
        await recover()
        if (action === 'jamDraft') {
          const { draft } = await catalog()
          return draft ? view(draft) : null
        }
        return update(async (db, created, obsolete) => {
          await retireDraft(db, obsolete)
          const { draft } = db
          if (action === 'jamDiscard') {
            if (!draft) return
            for (const key of Object.values(draft.files)) {
              check(
                !db.assets.some((item) =>
                  Object.values(item.files ?? {}).includes(key),
                ),
                'Draft audio is still in use',
              )
              obsolete.push(path(key))
            }
            delete db.draft
            return
          }
          check(draft, 'No Jam draft to save')
          draft.name = label(name)
          draft.folder = folder(db, destination)
          const items = await sections(db, draft)
          delete db.draft
          return publishTake(db, items)
        })
      })
    if (action === 'list' || action === 'state' || action === 'refresh') {
      await engine(async () => {
        await recover()
        await migrateLongTakes()
      })
      if (action === 'refresh') return refresh()
      const { assets, state } = visibleLibrary(await catalog())
      return action === 'list' ? assets.map(view) : state
    }
    return update((db) => {
      if (action === 'destination') {
        return defaultFolder(db, name)
      }
      if (action === 'folder') {
        const next = {
          id: randomUUID(),
          name: label(name),
          parent: folder(db, parent),
        }
        check(
          !db.folders.some(
            (f) =>
              f.parent === next.parent &&
              f.name.toLowerCase() === next.name.toLowerCase(),
          ),
          'Folder already exists',
        )
        db.folders.push(next)
        return next
      }
      identity(id)
      if (action === 'move') {
        db.locations[id] = folder(db, destination)
        const item = db.assets.find((a) => a.id === id)
        if (item) item.folder = db.locations[id]
      } else if (action === 'favorite') {
        check(typeof value === 'boolean')
        db.favorites = db.favorites.filter((k) => k !== id)
        if (value) db.favorites.push(id)
      } else if (action === 'recent') {
        db.recent = [id, ...db.recent.filter((k) => k !== id)].slice(0, 100)
      } else throw Error('Unknown library action')
    })
  }

  let backing = null,
    active = null
  const pending = join(dir, 'finished.json')
  async function withTrack(token, sync, fn) {
    if (process.platform === 'win32')
      check(!(await lstat(path(token))).isSymbolicLink(), 'Invalid audio link')
    const handle = await open(
      path(token),
      (sync ? constants.O_RDWR : constants.O_RDONLY) |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
    )
    try {
      if (sync) await handle.sync()
      return await fn(handle)
    } finally {
      await handle.close()
    }
  }

  async function sections(db, entry, interrupted = false) {
    check(uuid.test(entry.id) && entry.kind === 'recording')
    const { dry, wet } = entry.files
    check(dry !== wet && (wet || entry.regions || entry.snapshot))
    const raw = await withTrack(dry, true, (h) => inspectTake(h, interrupted))
    const { snapshot, ...base } = entry
    const regions =
      entry.regions ?? (snapshot && [{ start: 0, count: raw.n, snapshot }])
    return withTrack(wet ?? dry, true, async (handle) => {
      const processed = await inspectTake(handle, interrupted)
      check(
        raw.rate === processed.rate && (interrupted || raw.n === processed.n),
        'Recording tracks do not match',
      )
      const n = Math.min(raw.n, processed.n),
        rate = raw.rate
      // Keep each edit below both the IPC and stereo mix limits. Sections
      // share immutable originals. The first retains the original asset ID.
      const step = Math.min(sectionSeconds * rate, 32 * 1024 ** 2)
      const total = Math.ceil(n / step)
      const backingDuration = db.assets.find(
        (a) => a.id === entry.data?.backingId,
      )?.duration
      const result = []
      for (let start = 0; start < n; start += step) {
        const count = Math.min(step, n - start),
          range = { start, count, interrupted }
        const data = { ...entry.data }
        let name = entry.name
        if (interrupted) {
          if (!data.recovered) name += ' (recovered)'
          data.recovered = true
        }
        if (total > 1) {
          name += ' · ' + (result.length + 1) + ' of ' + total
          const position = (data.start ?? 0) + start / rate
          data.start = 0
          if (backingDuration > 0) {
            if (data.backingLoop) data.start = position % backingDuration
            else if (position < backingDuration) data.start = position
            else data.backingPlaying = false
          }
          data.sourceId = entry.id
          data.sourceOffset = start / rate
        }
        result.push({
          ...base,
          ...(regions ? { regions: crop(regions, start, count, rate) } : {}),
          id: start ? randomUUID() : entry.id,
          data,
          name,
          range,
          duration: count / rate,
          peaks: await takeRange(handle, range, true),
        })
      }
      return result
    })
  }

  function publishTake(db, items) {
    for (const item of items) {
      db.assets.push(item)
      db.locations[item.id] = item.folder
    }
    db.recent = [items[0].id, ...db.recent].slice(0, 100)
    return view(items[0])
  }
  async function commitTake(entry, interrupted = false) {
    const take = await update(async (db, created, obsolete) => {
      const existing = db.assets.find((a) => a.id === entry.id)
      if (existing) return view(existing)
      check(
        entry.files.wet || entry.snapshot?.patch,
        'Missing recording snapshot',
      )
      if (entry.jam) {
        if (db.draft?.id === entry.id) return view(db.draft)
        check(uuid.test(entry.id) && entry.kind === 'recording')
        const tokens = [
          entry.files.dry,
          entry.files.wet,
          ...Object.values(db.draft?.files ?? {}),
        ]
        check(
          !db.assets.some((item) =>
            Object.values(item.files ?? {}).some((key) => tokens.includes(key)),
          ),
          'Draft audio is still in use',
        )
        await retireDraft(db, obsolete)
        db.draft = await mergeDraft({
          entry,
          previous: db.draft,
          interrupted,
          path,
          withTrack,
          created,
          obsolete,
        })
        return view(db.draft)
      }
      return publishTake(db, await sections(db, entry, interrupted))
    })
    await unlink(pending).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    return take
  }
  let checkedLegacy = false
  async function migrateLongTakes() {
    if (checkedLegacy) return
    const ids = []
    for (const a of (await catalog()).assets) {
      if (
        a.kind !== 'recording' ||
        a.data?.sourceOffset !== undefined ||
        !a.files.dry ||
        !a.files.wet ||
        a.files.mix
      )
        continue
      if (a.duration <= sectionSeconds) continue
      const info = await lstat(path(a.files.wet)).catch(() => null)
      if (info?.isFile()) ids.push(a.id)
    }
    if (ids.length)
      await update(async (db) => {
        for (const id of ids) {
          const entry = find(db, id)
          if (entry.data?.sourceOffset !== undefined || entry.files.mix)
            continue
          const items = await sections(db, entry, entry.range?.interrupted)
          db.assets.splice(db.assets.indexOf(entry), 1, ...items)
          for (const item of items) db.locations[item.id] = item.folder
        }
      })
    checkedLegacy = true
  }
  async function recover() {
    if (active) return
    await ensure()
    let bytes
    try {
      bytes = await regular(pending, snapshotLimit + 65536)
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
    let journal
    try {
      journal = JSON.parse(bytes.toString())
    } catch (error) {
      if (error instanceof SyntaxError) await quarantine()
      throw error
    }
    const { interrupted, ...entry } = journal
    await publishPending(entry, interrupted === true)
  }
  function quarantine() {
    return rename(pending, join(dir, 'incomplete-' + randomUUID() + '.json'))
  }
  async function publishPending(entry, interrupted = false) {
    try {
      return await commitTake(entry, interrupted)
    } catch (error) {
      // Invalid audio cannot be retried repeatedly over a healthy draft.
      // Retain both raw inputs for recovery. Disk errors remain retryable.
      if (
        error.code === 'ENOENT' ||
        /Invalid or unsupported WAV|Missing recording snapshot|Recording tracks do not match|Jam sample rate changed|Jam draft has changed|Invalid Jam offset/.test(
          error.message,
        )
      ) {
        await quarantine()
        throw Error(error.message + '. Recording files were retained in Media.')
      }
      throw error
    }
  }
  async function finish(request) {
    check(active, 'No active recording')
    // A failed catalog write can be retried without finishing the native writer twice.
    if (!active.finished) {
      let result
      try {
        result = await request({ op: 'transport', action: 'finish' })
      } catch (error) {
        // A writer failure is reported after the native take has detached.
        // A callback timeout can instead leave it active and must be retried.
        if (/Recording failed|No active recording/.test(error.message)) {
          const failedPunch =
            active.entry.jam && /Recording failed/.test(error.message)
          active = null
          if (failedPunch) await quarantine()
        }
        throw error
      }
      const { snapshot, ...state } = result.transport
      if (snapshot) active.entry.snapshot = snapshot
      active.finished = state
      if (result.transport.recordSeconds === 0) {
        const { files, jam } = active.entry
        active = null
        await unlink(pending).catch(() => {})
        for (const key of Object.values(files))
          await unlink(path(key)).catch(() => {})
        const draft = jam && (await catalog()).draft
        return { transport: state, take: draft ? view(draft) : null }
      }
    }
    const transport = active.finished
    check(
      active.entry.files.wet || active.entry.snapshot?.patch,
      'Missing recording snapshot',
    )
    await ensure()
    const journal = Buffer.from(JSON.stringify(active.entry))
    check(
      journal.length <= snapshotLimit + 65536,
      'Recording metadata too large',
    )
    await atomic(pending, journal)
    // The pending journal now owns retries, including after an app restart.
    const entry = active.entry
    active = null
    const take = await publishPending(entry)
    return { transport, take }
  }
  function transport(data, request) {
    return engine(async () => {
      const { action } = data
      if (action === 'finish') return finish(request)
      if (active?.finished) await finish(request)
      const cmd = { op: 'transport', action }
      let next
      if (action === 'load') {
        await materialize(data.id)
        const item = find(await catalog(), data.id)
        check(
          item.kind === 'backing' || item.kind === 'recording',
          'Expected a backing track or recording',
        )
        const source = item.virtualMix
          ? 'mix'
          : item.regions
            ? 'wet'
            : select(item.files)
        // Long and recovered takes share physical files. Send only the
        // selected section. Native load has decoded the WAV before replying.
        if (
          item.virtualMix ||
          (item.range && (source === 'wet' || source === 'dry'))
        ) {
          const section = await readAudio({ id: item.id, track: source })
          const staging = join(dir, '.backing-' + randomUUID() + '.wav')
          try {
            await atomic(staging, await encodeWav(section))
            const { transport } = await request({ ...cmd, path: staging })
            backing = { ...view(item), ...(await summary(section)) }
            return { transport, backing, take: null }
          } finally {
            await unlink(staging).catch(() => {})
          }
        }
        cmd.path = path(item.files[source])
        const info = await lstat(cmd.path)
        check(info.isFile() && info.size <= maxBytes, 'Invalid backing file')
        next = view(item)
      } else if (action === 'unload') next = null
      else if (action === 'record') {
        check(!active, 'Already recording')
        await recover()
        const { draft } = await catalog()
        if (data.jam !== undefined || data.offset !== undefined) {
          check(
            data.jam === true &&
              Number.isFinite(data.offset) &&
              data.offset >= 0 &&
              data.offset <= (draft?.duration ?? 0),
            'Invalid Jam offset',
          )
          if (draft) {
            check(
              draft.data.backingId === backing?.id,
              'Load the original backing or save the draft first',
            )
            const { rate } = await request({ op: 'meters' })
            if (rate !== undefined)
              check(
                rate === Math.round(draft.range.count / draft.duration),
                'Jam sample rate changed. Restore the original rate or save this draft first.',
              )
          }
        }
        const files = { dry: randomUUID() }
        cmd.dryPath = path(files.dry)
        // A legacy host without offline rendering still supplies a printed track.
        if (!reamp) {
          files.wet = randomUUID()
          cmd.wetPath = path(files.wet)
        }
        const entry = {
          id: randomUUID(),
          name:
            'Take ' +
            new Date().toISOString().slice(0, 19).replace('T', ' ') +
            ' UTC',
          kind: 'recording',
          folder: '',
          files,
          data: {
            rigId: identity(data.rigId),
            scene: label(data.scene),
            ...(backing ? { backingId: backing.id } : {}),
          },
        }
        if (data.jam)
          entry.jam = { base: draft?.id ?? null, offset: data.offset }
        const { snapshot, ...transport } = (await request(cmd)).transport
        if (snapshot) entry.snapshot = snapshot
        entry.data.start = data.jam && !backing ? 0 : transport.recordStart
        entry.data.backingLoop = !!transport.repeat
        entry.data.backingPlaying = !!transport.playing
        entry.bpm = transport.bpm
        active = { entry }
        try {
          await atomic(pending, JSON.stringify({ ...entry, interrupted: true }))
        } catch (error) {
          await finish(request)
          throw error
        }
        return { transport, take: null }
      } else if (action === 'seek') cmd.seconds = data.seconds
      else if (action === 'loop') {
        cmd.command = data.command
        if (cmd.command === 'seek') cmd.seconds = data.seconds
        if (cmd.command === 'record' && data.bars !== undefined)
          cmd.bars = data.bars
        if (cmd.command === 'load') {
          await materialize(data.id)
          const item = find(await catalog(), data.id)
          check(item.kind === 'loop', 'Expected a loop')
          cmd.path = path(item.files.original)
          const info = await lstat(cmd.path)
          check(info.isFile() && info.size <= maxBytes, 'Invalid loop file')
          if (item.bpm) cmd.loopBpm = item.bpm
          if (item.data?.bars) cmd.bars = item.data.bars
        }
        if (cmd.command === 'save') {
          const name = label(data.name)
          const location = folder(await catalog(), data.folder)
          // The host only sees a fresh, private staging path. Publish through
          // the same validated, atomic writer as a clip from the editor.
          const staging = path(randomUUID())
          try {
            const { transport } = await request({ ...cmd, path: staging })
            const original = await decodeWav(await regular(staging, maxBytes))
            await saveAsset({
              asset: {
                kind: 'loop',
                name,
                folder: location,
                bpm: transport.loopBpm || undefined,
                data: transport.loopBars
                  ? { bars: transport.loopBars }
                  : undefined,
              },
              audio: { original },
            })
            return { transport }
          } finally {
            await unlink(staging).catch(() => {})
          }
        }
      } else if (action === 'config') {
        for (const key of [
          'volume',
          'repeat',
          'bpm',
          'beats',
          'click',
          'clickVolume',
          'loopVolume',
        ])
          if (Object.hasOwn(data, key)) cmd[key] = data[key]
      } else
        check(
          ['play', 'pause', 'stop'].includes(action),
          'Unknown transport action',
        )
      const { transport } = await request(cmd)
      if (next !== undefined) {
        backing = next
        return { transport, backing, take: null }
      }
      return { transport }
    })
  }
  const close = (request) =>
    engine(async () => {
      const result = active ? await finish(request) : undefined
      await lock(async () => {})
      return result
    })
  const reset = () =>
    engine(async () => {
      // Called after the old host has exited, never while it is writing.
      backing = null
      active = null
      await recover()
    })
  return {
    clearStaging,
    library,
    readAudio,
    saveAsset,
    exportAudio,
    transport,
    close,
    reset,
  }
}
