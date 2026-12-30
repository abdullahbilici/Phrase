// Drop folders are separate from Media, which also contains private drafts.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir } from 'node:fs/promises'
import { join, parse } from 'node:path'
import { inspectAudio, maxBytes, readBlock } from './media-wav.mjs'

export const folders = {
  rig: 'Rigs',
  backing: 'Backing tracks',
  recording: 'Recordings',
  loop: 'Loops',
}
export const extensions =
  process.platform === 'darwin'
    ? ['wav', 'mp3', 'm4a', 'aac', 'aif', 'aiff', 'caf', 'flac']
    : ['wav']
export const rigLimit = 8 * 1024 * 1024
export const validId = (id) =>
  typeof id === 'string' && /^[a-z0-9-]{1,60}$/.test(id)

export async function sourceFolder(root, kind) {
  if (typeof kind !== 'string' || !Object.hasOwn(folders, kind))
    throw Error('Unknown library folder')
  const path = join(root, folders[kind])
  await mkdir(path, { recursive: true, mode: 0o700 })
  if (!(await lstat(path)).isDirectory())
    throw Error('Invalid ' + folders[kind] + ' folder')
  return path
}

export async function regular(path, limit) {
  if (process.platform === 'win32' && (await lstat(path)).isSymbolicLink())
    throw Error('Invalid media link')
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > limit)
      throw Error('Invalid or oversized file')
    const bytes = Buffer.alloc(info.size)
    await readBlock(file, bytes, 0, bytes.length)
    return bytes
  } finally {
    await file.close()
  }
}

export async function readRigs(root) {
  const dir = await sourceFolder(root, 'rig')
  const saved = [],
    errors = []
  for (const file of (await readdir(dir)).sort()) {
    if (!file.endsWith('.json') || file.startsWith('.')) continue
    if (!validId(file.slice(0, -5))) {
      errors.push(file + ' (unsupported rig ID)')
      continue
    }
    try {
      const doc = JSON.parse(
        (await regular(join(dir, file), rigLimit)).toString(),
      )
      if (
        doc.version !== 1 ||
        !validId(doc.id) ||
        doc.id + '.json' !== file ||
        !doc.nodes?.length ||
        !doc.scenes?.[doc.active]
      )
        throw Error()
      saved.push(doc)
    } catch {
      errors.push(file)
    }
  }
  return { saved, errors }
}

function key(...parts) {
  return (
    'disk-' + createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  )
}
async function revision(path) {
  const stat = await lstat(path, { bigint: true })
  if (!stat.isFile() || !stat.size || stat.size > maxBytes)
    throw Error('Invalid source')
  return [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size].join('-')
}
export async function verifySource(root, entry) {
  let path = await sourceFolder(root, entry.kind)
  for (const part of entry.parts) {
    path = join(path, part)
    if (!(await lstat(path)).isDirectory()) throw Error('Invalid media folder')
  }
  const file = join(path, entry.file)
  if ((await revision(file)) !== entry.revision)
    throw Error('Source changed. Reopen the library.')
  return file
}

export async function scanSources(root) {
  const entries = new Map(),
    errors = []
  async function walk(kind, dir, parts) {
    const files = await readdir(dir, { withFileTypes: true })
    for (const item of files.sort((a, b) => a.name.localeCompare(b.name))) {
      const file = item.name,
        path = join(dir, file)
      if (file.startsWith('.') || item.isSymbolicLink()) continue
      if (!file.trim() || file.length > 255 || /[\x00-\x1f]/.test(file))
        continue
      try {
        if (item.isDirectory() && parts.length < 16) {
          await walk(kind, path, [...parts, file])
          continue
        }
        if (!item.isFile()) continue
        const { name, ext } = parse(file)
        if (!name.trim() || /[\x00-\x1f]/.test(name)) continue
        if (!extensions.includes(ext.slice(1).toLowerCase())) continue
        const rev = await revision(path),
          id = key(kind, parts, file, rev)
        const track = kind === 'recording' ? 'mix' : 'original'
        const asset = { id, kind, name, tracks: [track] }
        if (ext.toLowerCase() === '.wav') {
          const handle = await open(
            path,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          )
          try {
            const { n, rate } = await inspectAudio(handle)
            asset.duration = n / rate
            if (kind === 'loop' && asset.duration > 120) throw Error()
          } finally {
            await handle.close()
          }
        }
        entries.set(id, { parts, kind, asset, file, revision: rev, track })
      } catch {
        errors.push([folders[kind], ...parts, file].join('/'))
      }
    }
  }
  for (const kind of Object.keys(folders)) {
    if (kind === 'rig') continue
    await walk(kind, await sourceFolder(root, kind), [])
  }
  return { entries, errors: [...new Set(errors)] }
}
