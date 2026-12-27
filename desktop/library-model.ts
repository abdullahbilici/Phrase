import type { Rig } from './graph.ts'
import type { Asset, Kind } from './v2.ts'

export type Folder = { id: string; name: string; parent: string }
export type LibraryState = {
  folders: Folder[]
  locations: Record<string, string>
  favorites: string[]
  recent: string[]
}
export const labels = {
  rig: 'Rigs',
  backing: 'Backing tracks',
  loop: 'Loops',
  recording: 'Recordings',
  exercise: 'Exercises',
}
export const kinds = Object.keys(labels) as Kind[]
export const root: Folder = { id: '', name: 'My library', parent: '' }
export const skills = ['Solo', 'Bend', 'Timing'] as const
export type View =
  | { section: 'skill'; skill: (typeof skills)[number] }
  | { section: 'folder'; id: string }
  | { section: 'all'; kind: Kind }
  | { section: 'favorites'; kind?: Kind }
  | { section: 'recent' }

export function describe(item: Asset) {
  const parts = [
    {
      rig: 'Rig',
      backing: 'Backing',
      loop: 'Loop',
      recording: 'Recording',
      exercise: 'Exercise',
    }[item.kind],
  ]
  if (item.kind === 'exercise' && skills.includes(item.data?.skill))
    parts.push(item.data.skill)
  const scenes = item.kind === 'rig' && item.data?.scenes
  if (Array.isArray(scenes))
    parts.push(scenes.length + (scenes.length === 1 ? ' scene' : ' scenes'))
  if (item.duration != null) {
    const seconds = Math.floor(item.duration)
    parts.push(
      Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'),
    )
  }
  if (item.kind === 'loop' && item.data?.bars)
    parts.push(item.data.bars + (item.data.bars === 1 ? ' bar' : ' bars'))
  if (item.bpm) parts.push(item.bpm + ' BPM')
  return parts.join(' · ')
}

export function mergeAssets(
  media: Asset[],
  state: LibraryState,
  drafts: Map<string, { r: Rig }>,
): Asset[] {
  const items = new Map(media.map((item) => [item.id, item]))
  for (const [id, { r }] of drafts)
    items.set(id, { id, kind: 'rig', name: r.name, data: r })
  return [...items.values()].map((item) => ({
    ...item,
    folder: Object.hasOwn(state.locations, item.id)
      ? state.locations[item.id]
      : '',
  }))
}

export function catalog(items: Asset[], state: LibraryState, allowed: Kind[]) {
  const folders = new Map(state.folders.map((f) => [f.id, f]))
  const favorites = new Set(state.favorites)
  const recent = new Map(state.recent.map((id, i) => [id, i]))
  function path(id = '') {
    const seen = new Set<string>()
    const result = []
    while (id && !seen.has(id)) {
      const folder = folders.get(id)
      if (!folder) break
      seen.add(id)
      result.push(folder)
      id = folder.parent
    }
    return [root, ...result.reverse()]
  }
  const compatible = items.filter((item) => allowed.includes(item.kind))
  const visible = new Set(
    compatible.flatMap((item) => path(item.folder).map((f) => f.id)),
  )
  function children(showAll: boolean, current = '') {
    const selected = new Set(path(current).map((f) => f.id))
    const tree = new Map<string, Folder[]>()
    for (const folder of state.folders) {
      if (!showAll && !visible.has(folder.id) && !selected.has(folder.id))
        continue
      const list = tree.get(folder.parent) ?? []
      list.push(folder)
      tree.set(folder.parent, list)
    }
    return tree
  }
  function results(view: View, query: string) {
    const term = query.trim().toLowerCase()
    const list = compatible.filter((item) => {
      if (
        term &&
        ![
          item.name,
          describe(item),
          ...path(item.folder).map((f) => f.name),
        ].some((value) => value.toLowerCase().includes(term))
      )
        return false
      switch (view.section) {
        case 'skill':
          return item.kind === 'exercise' && item.data?.skill === view.skill
        case 'folder':
          return !!term || (item.folder ?? '') === view.id
        case 'all':
          return item.kind === view.kind
        case 'favorites':
          return (
            (!view.kind || view.kind === item.kind) && favorites.has(item.id)
          )
        case 'recent':
          return recent.has(item.id)
      }
    })
    if (view.section === 'recent')
      list.sort((a, b) => recent.get(a.id)! - recent.get(b.id)!)
    return list
  }
  return { path, favorites, children, results }
}
