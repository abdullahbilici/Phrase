import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Asset, Kind } from './v2.ts'
import { library, ui } from './state.ts'
import {
  catalog,
  mergeAssets,
  describe,
  kinds,
  labels,
  skills,
  root,
  type Folder,
  type LibraryState,
  type View,
} from './library-model.ts'

const command = (payload: Record<string, unknown>) =>
  window.phrase.library(payload)

async function load() {
  const [media, state]: [Asset[], LibraryState] = await Promise.all([
    command({ action: 'list' }),
    command({ action: 'state' }),
  ])
  return { state, items: mergeAssets(media, state, library) }
}

export async function assets(): Promise<Asset[]> {
  return (await load()).items
}

type Request = { key: number; allowed: Kind[] } & (
  | { mode: 'items'; finish: (item: Asset | null) => void }
  | { mode: 'folder'; initial: string; finish: (id: string | null) => void }
)
let show: ((request: Request | null) => void) | undefined
let pending: Request | undefined
let sequence = 0

function openPicker<T>(
  create: (key: number, finish: (value: T | null) => void) => Request,
): Promise<T | null> {
  const display = show
  if (!display || pending) return Promise.resolve(null)
  return new Promise((resolve) => {
    const request = create(++sequence, (value) => {
      if (pending !== request) return
      pending = undefined
      show?.(null)
      resolve(value)
    })
    pending = request
    display(request)
  })
}

export function pick(allowed: Kind[]): Promise<Asset | null> {
  if (!allowed.length) return Promise.resolve(null)
  return openPicker<Asset>((key, finish) => ({
    key,
    mode: 'items',
    allowed: [...new Set(allowed)],
    finish,
  }))
}

export async function saveDestination(kind: Kind, initial?: string) {
  const destination =
    initial ?? (await command({ action: 'destination', name: kind }))
  return pickFolder(destination)
}

export async function pickFolder(initial = ''): Promise<string | null> {
  return openPicker<string>((key, finish) => ({
    key,
    mode: 'folder',
    allowed: [],
    initial,
    finish,
  }))
}

export const LibraryDialog = memo(function LibraryDialog() {
  const [request, setRequest] = useState<Request | null>(null)
  useLayoutEffect(() => {
    show = setRequest
    return () => {
      show = undefined
      pending?.finish(null)
    }
  }, [])
  return request && <Browser key={request.key} request={request} />
})

const paths = {
  star: 'M12 2 15 8.5 22 9.5 17 14.5 18.2 22 12 18.3 5.8 22 7 14.5 2 9.5 9 8.5Z',
  folder: 'M2 6Q2 4 4 4H9L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18Z',
  recent: 'M3 12a9 9 0 1 0 2-6L3 8M3 3V8H8M12 7V12L15 14',
  open: 'M6 9 12 15 18 9',
  closed: 'M9 6 15 12 9 18',
  close: 'M5 5 19 19M5 19 19 5',
}
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}

const home: View = { section: 'folder', id: '' }
function Browser({ request }: { request: Request }) {
  const { allowed, finish, mode } = request
  const foldersOnly = mode === 'folder'
  const mixed = allowed.length === kinds.length
  const practice =
    allowed.length === 2 &&
    allowed.includes('exercise') &&
    allowed.includes('recording')
  const title = foldersOnly
    ? 'Choose a folder'
    : allowed[0] === 'backing' &&
        allowed.length === 2 &&
        allowed.includes('recording')
      ? 'Choose a backing track'
      : practice
        ? 'Choose a practice source'
        : allowed.length === 1
          ? {
              rig: 'Choose a rig',
              recording: 'Open recording',
              exercise: 'Choose an exercise',
              backing: 'Choose a backing track',
              loop: 'Choose a loop',
            }[allowed[0]]
          : 'Library'
  const [view, setView] = useState<View>(
    mixed || foldersOnly
      ? home
      : { section: 'all', kind: practice ? 'exercise' : allowed[0] },
  )
  const [expanded, setExpanded] = useState(new Set(['folder:']))
  const [data, setData] = useState<Awaited<ReturnType<typeof load>>>()
  const [query, setQuery] = useState('')
  const [moving, setMoving] = useState<Asset>()
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const model = useMemo(
    () => data && catalog(data.items, data.state, allowed),
    [data, allowed],
  )
  const folderId = view.section === 'folder' ? view.id : ''
  const path = model?.path(folderId) ?? [root]
  const children = model?.children(foldersOnly || mixed || !!moving, folderId)
  const directories =
    view.section === 'folder' && !query.trim()
      ? (children?.get(folderId) ?? [])
      : []
  const rows = moving || foldersOnly ? [] : (model?.results(view, query) ?? [])

  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await task()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  async function refresh() {
    if (request.mode === 'items') {
      setData(await load())
      return
    }
    const state: LibraryState = await command({ action: 'state' })
    setData({ items: [], state })
    if (
      !data &&
      request.initial &&
      state.folders.some((f) => f.id === request.initial)
    ) {
      const initialPath = catalog([], state, []).path(request.initial)
      setView({ section: 'folder', id: request.initial })
      setExpanded(new Set(initialPath.map((f) => 'folder:' + f.id)))
    }
  }
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    search.current?.focus()
    void run(refresh)
    return () => node.close()
  }, [])
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [view, query, moving])
  function go(next: View) {
    setError('')
    setQuery('')
    setView(next)
    setCreating(false)
    if (next.section === 'folder')
      setExpanded(
        (old) =>
          new Set([
            ...old,
            ...(model?.path(next.id) ?? []).map((f) => 'folder:' + f.id),
            'folder:' + next.id,
          ]),
      )
  }
  useLayoutEffect(() => {
    if (!creating && !moving) search.current?.focus()
  }, [creating, moving])
  function cancel() {
    if (busy) return
    if (creating) {
      setCreating(false)
      setError('')
    } else if (moving) setMoving(undefined)
    else finish(null)
    search.current?.focus()
  }
  function branch(
    name: string,
    target: View,
    depth = 0,
    icon?: keyof typeof paths,
    nested?: () => React.ReactNode,
  ) {
    const key =
      target.section +
      ':' +
      ('skill' in target
        ? target.skill
        : 'id' in target
          ? target.id
          : 'kind' in target
            ? (target.kind ?? '')
            : '')
    const open = expanded.has(key)
    const active =
      target.section === view.section &&
      (target.section === 'skill'
        ? view.section === 'skill' && view.skill === target.skill
        : target.section === 'folder'
          ? target.id === folderId
          : target.section === 'recent' ||
            ('kind' in view && view.kind === target.kind))
    return (
      <div key={key}>
        <div
          className="lib-branch"
          style={{ paddingLeft: Math.min(depth, 5) * 14 }}
        >
          <button
            aria-label={
              target.section === 'folder' &&
              Object.values(labels).includes(name)
                ? name + ' folder'
                : undefined
            }
            disabled={!!moving && target.section !== 'folder'}
            aria-current={active ? 'page' : undefined}
            onClick={() => go(target)}
          >
            {icon && <Icon name={icon} />}
            {name}
          </button>
          {nested && (
            <button
              aria-label={'Toggle ' + name}
              aria-expanded={open}
              onClick={() =>
                setExpanded((old) => {
                  const next = new Set(old)
                  if (open) next.delete(key)
                  else next.add(key)
                  return next
                })
              }
            >
              <Icon name={open ? 'open' : 'closed'} />
            </button>
          )}
        </div>
        {open && nested?.()}
      </div>
    )
  }
  function directory(folder: Folder, depth = 0): React.ReactNode {
    const sub = children?.get(folder.id)
    return branch(
      folder.name,
      { section: 'folder', id: folder.id },
      depth,
      depth ? 'folder' : undefined,
      sub?.length ? () => sub.map((f) => directory(f, depth + 1)) : undefined,
    )
  }
  return (
    <dialog
      ref={dialog}
      className="phrase-library"
      aria-labelledby="library-title"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        cancel()
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return
        const rect = e.currentTarget.getBoundingClientRect()
        if (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        )
          cancel()
      }}
    >
      <div className="lib-title">
        <h2 id="library-title">{title}</h2>
        <button
          aria-label="Close library"
          disabled={busy}
          onClick={() => finish(null)}
        >
          <Icon name="close" />
        </button>
      </div>
      <div
        className="lib-body"
        aria-busy={busy}
        onClickCapture={(e) => {
          if (busy) {
            e.preventDefault()
            e.stopPropagation()
          }
        }}
      >
        <div className="lib-side" role="navigation" aria-label="Library">
          {!foldersOnly && (
            <>
              {branch('Favorites', { section: 'favorites' }, 0, 'star')}
              {branch('Recent', { section: 'recent' }, 0, 'recent')}
              <div className="lib-types">
                {kinds
                  .filter((k) => allowed.includes(k))
                  .map((kind) =>
                    branch(
                      labels[kind],
                      { section: 'all', kind },
                      0,
                      undefined,
                      () => (
                        <>
                          {branch(
                            kind === 'loop'
                              ? 'All Loops'
                              : 'All ' + labels[kind].toLowerCase(),
                            { section: 'all', kind },
                            1,
                          )}
                          {branch(
                            'Favorites',
                            { section: 'favorites', kind },
                            1,
                            'star',
                          )}
                          {kind === 'exercise' &&
                            skills.map((skill) =>
                              branch(skill, { section: 'skill', skill }, 1),
                            )}
                        </>
                      ),
                    ),
                  )}
              </div>
            </>
          )}
          {directory(root)}
        </div>
        <div className="lib-main">
          <div className="lib-bar">
            <div className="lib-path">
              {view.section === 'folder'
                ? path.map((f, i) => (
                    <span key={f.id}>
                      {i > 0 && ' / '}
                      <button
                        onClick={() => go({ section: 'folder', id: f.id })}
                      >
                        {f.name}
                      </button>
                    </span>
                  ))
                : view.section === 'skill'
                  ? 'Exercises / ' + view.skill
                  : view.section === 'all'
                    ? labels[view.kind]
                    : view.section === 'recent'
                      ? 'Recent'
                      : (view.kind ? labels[view.kind] + ' / ' : '') +
                        'Favorites'}
            </div>
            {!creating && data && (
              <button
                onClick={() => {
                  setCreating(true)
                  setError('')
                }}
              >
                + Folder
              </button>
            )}
          </div>
          {creating ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const name = String(
                  new FormData(e.currentTarget).get('name'),
                ).trim()
                if (!name) {
                  setError('Enter a folder name.')
                  return
                }
                void run(async () => {
                  const folder: Folder = await command({
                    action: 'folder',
                    name,
                    parent: folderId,
                  })
                  setCreating(false)
                  await refresh()
                  go({ section: 'folder', id: folder.id })
                })
              }}
            >
              <label>
                New folder in {path.at(-1)!.name}
                <input
                  name="name"
                  maxLength={255}
                  required
                  autoFocus
                  aria-label="Folder name"
                />
              </label>
              <button type="button" onClick={cancel}>
                Cancel
              </button>
              <button className="lib-primary">Create</button>
            </form>
          ) : (
            <>
              {foldersOnly ? null : moving ? (
                <div className="lib-hint">
                  Choose a destination for <strong>{moving.name}</strong>.
                </div>
              ) : (
                <input
                  ref={search}
                  type="search"
                  aria-label="Search the library"
                  placeholder="Search the library"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              )}
              <div className="lib-list" ref={list}>
                {directories.map((f) => (
                  <button
                    className="lib-folder"
                    aria-label={
                      Object.values(labels).includes(f.name)
                        ? 'Open ' + f.name + ' folder'
                        : undefined
                    }
                    key={f.id}
                    onClick={() => go({ section: 'folder', id: f.id })}
                  >
                    <Icon name="folder" />
                    {f.name}
                  </button>
                ))}
                {rows.map((item) => {
                  const favorite = model!.favorites.has(item.id)
                  return (
                    <div key={item.id} className="lib-row">
                      <button
                        aria-label={'Favorite ' + item.name}
                        aria-pressed={favorite}
                        onClick={() =>
                          run(async () => {
                            await command({
                              action: 'favorite',
                              id: item.id,
                              value: !favorite,
                            })
                            await refresh()
                          })
                        }
                      >
                        <Icon name="star" />
                      </button>
                      <button
                        className="lib-item"
                        onClick={() =>
                          run(async () => {
                            await command({ action: 'recent', id: item.id })
                            if (request.mode === 'items') request.finish(item)
                          })
                        }
                      >
                        {item.name}
                        <small>
                          {model!
                            .path(item.folder)
                            .map((f) => f.name)
                            .join(' / ')}
                        </small>
                      </button>
                      <span>{describe(item)}</span>
                      <button
                        aria-label={'Move ' + item.name}
                        onClick={() => {
                          setMoving(item)
                          go(home)
                        }}
                      >
                        Move
                      </button>
                    </div>
                  )
                })}
                {!moving && data && !rows.length && !directories.length && (
                  <p>
                    {foldersOnly
                      ? 'No subfolders.'
                      : query.trim()
                        ? 'No matches.'
                        : 'No items here yet.'}
                  </p>
                )}
              </div>
              <div className="lib-foot">
                {request.mode === 'folder' ? (
                  <>
                    <button onClick={cancel}>Cancel</button>
                    <button
                      className="lib-primary"
                      disabled={busy || !data}
                      onClick={() => request.finish(folderId)}
                    >
                      Choose folder
                    </button>
                  </>
                ) : moving ? (
                  <>
                    <button onClick={cancel}>Cancel</button>
                    <button
                      className="lib-primary"
                      disabled={folderId === moving.folder}
                      onClick={() =>
                        run(async () => {
                          await command({
                            action: 'move',
                            id: moving.id,
                            folder: folderId,
                          })
                          setMoving(undefined)
                          await refresh()
                        })
                      }
                    >
                      Move here
                    </button>
                  </>
                ) : (
                  <>
                    {allowed.includes('rig') && !ui.live && (
                      <button
                        onClick={() => {
                          finish(null)
                          window.dispatchEvent(new Event('phrase:new-rig'))
                        }}
                      >
                        + New rig
                      </button>
                    )}
                    {allowed.includes('backing') && data && (
                      <button
                        onClick={() =>
                          run(async () => {
                            const item: Asset | null = await command({
                              action: 'import',
                              folder: folderId,
                            })
                            if (!item) return
                            await refresh()
                            go({ section: 'folder', id: folderId })
                          })
                        }
                      >
                        Import backing track
                      </button>
                    )}
                    <span role="status">
                      {busy
                        ? 'Loading…'
                        : rows.length +
                          (rows.length === 1 ? ' item' : ' items')}
                    </span>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {error && (
        <div role="alert">
          {error} <button onClick={() => run(refresh)}>Reload library</button>
        </div>
      )}
    </dialog>
  )
}
