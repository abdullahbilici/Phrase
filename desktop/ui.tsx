import { Icon } from './control-icon.tsx'
import { Practice } from './practice-view.tsx'
import { createRoot } from 'react-dom/client'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  d,
  ui,
  refresh,
  init,
  choose,
  library,
  Draft,
  change,
  history,
  resetRig,
  save,
  scene,
  swap,
  remove,
  notice,
  find,
  resetScene,
  deleteScene,
} from './state.ts'
import { rig, capture } from './graph.ts'
import { Canvas, stop } from './canvas.tsx'
import { Jam, focusLooper } from './jam.tsx'
import { Studio } from './studio.tsx'
import { open as openStudio, s as studio } from './studio-session.ts'
import { Tools } from './tools.tsx'
import { LibraryDialog } from './library.tsx'
import { pick, openAudio, getAudio, transport, type Asset } from './v2.ts'
import {
  requestOutput,
  AudioSettings,
  Panel,
  Tuner,
  WavesButton,
} from './panel.tsx'
const root = createRoot(document.getElementById('root')!)
function modal(name = '') {
  ui.modal = name
  refresh()
}
function live() {
  stop()
  ui.lib = null
  ui.live = !ui.live
  refresh()
}
function step(i: number) {
  const count = d.r.scenes.length
  if (count > 1) scene((d.r.active + i + count) % count)
}
function Dialog() {
  const ref = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    ref.current!.showModal()
    input.current!.select()
  }, [])
  const title = ui.modal,
    r = d.r
  return (
    <dialog ref={ref} aria-label={title} onCancel={() => modal()}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const name = input.current!.value.trim()
          if (!name) return
          if (title === 'New rig' || title === 'Save as') {
            if (
              [...library.values()].some(
                (v) => v.r.name.toLowerCase() === name.toLowerCase(),
              )
            ) {
              input.current!.setCustomValidity('Name already in use')
              input.current!.reportValidity()
              return
            }
            if (title === 'New rig') {
              const draft = new Draft(
                { ...rig(name), id: crypto.randomUUID() },
                false,
              )
              library.set(draft.r.id, draft)
              choose(draft)
            } else save(name)
          } else
            change((r) => {
              r.active = r.scenes.push({ name, tone: capture(r) }) - 1
            })
          modal()
        }}
      >
        <h3>{title}</h3>
        <input
          id="titleInput"
          aria-label={
            title === 'Capture snapshot' ? 'Snapshot name' : 'Rig name'
          }
          ref={input}
          maxLength={28}
          required
          onInput={(e) => e.currentTarget.setCustomValidity('')}
          defaultValue={title === 'Save as' ? r.name + ' copy' : ''}
        />
        <div className="flex ops">
          <button type="button" className="pill" onClick={() => modal()}>
            Cancel
          </button>
          <button className="pill dark">
            {title === 'Save as' ? 'Save' : 'Create'}
          </button>
        </div>
      </form>
    </dialog>
  )
}
function Snapshots() {
  const [editing, edit] = useState<number | null>(null)
  const [menu, show] = useState<{
    index: number
    left: number
    top: number
  } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const pending = useRef<number | undefined>(undefined)
  function cancelRecall() {
    window.clearTimeout(pending.current)
  }
  useLayoutEffect(() => cancelRecall, [])
  function rename(i: number) {
    cancelRecall()
    show(null)
    edit(i)
  }
  const r = d.r
  useLayoutEffect(() => {
    input.current?.select()
  }, [editing])
  useLayoutEffect(() => {
    if (!menu) return
    popup.current?.querySelector('button')?.focus()
    function close(e: PointerEvent) {
      if (!popup.current?.contains(e.target as Node)) show(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menu])
  function finish(i: number, value: string) {
    const name = value.trim()
    if (name) change((r) => (r.scenes[i].name = name))
    edit(null)
  }
  return (
    <>
      <div id="memories">
        {r.scenes.map((v, i) => {
          const active = i === r.active,
            changed = d.modified(i)
          if (ui.live)
            return (
              <button
                key={i}
                className="recall"
                aria-pressed={active}
                onClick={() => scene(i)}
              >
                {v.name}
                {changed && (
                  <span aria-label="Modified" className="snapshotDot" />
                )}
              </button>
            )
          return (
            <div
              key={i}
              className="snapshot"
              onContextMenu={(e) => {
                if (editing !== null) return
                cancelRecall()
                e.preventDefault()
                show({
                  index: i,
                  left: Math.min(innerWidth - 190, e.clientX),
                  top: Math.min(innerHeight - 160, e.clientY),
                })
              }}
            >
              {editing === i ? (
                <input
                  ref={input}
                  aria-label="Snapshot name"
                  maxLength={28}
                  defaultValue={v.name}
                  onBlur={(e) => finish(i, e.currentTarget.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === 'Escape') {
                      e.currentTarget.value = v.name
                      edit(null)
                    }
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      e.currentTarget.blur()
                    }
                  }}
                />
              ) : (
                <button
                  className="recall"
                  aria-pressed={active}
                  aria-keyshortcuts="F2"
                  title="Double-click or press F2 to rename"
                  onClick={(e) => {
                    cancelRecall()
                    if (e.detail === 0) scene(i)
                    // In Edit, avoid recalling a tone while double-clicking its name.
                    else if (e.detail === 1)
                      pending.current = window.setTimeout(() => {
                        if (d.r === r) scene(i)
                      }, 260)
                  }}
                  onDoubleClick={() => rename(i)}
                  onKeyDown={(e) => {
                    if (e.key === 'F2') {
                      e.preventDefault()
                      rename(i)
                    } else if (
                      e.key === 'ContextMenu' ||
                      (e.shiftKey && e.key === 'F10')
                    ) {
                      e.preventDefault()
                      const rect = e.currentTarget.getBoundingClientRect()
                      show({
                        index: i,
                        left: Math.min(innerWidth - 190, rect.left),
                        top: rect.bottom + 4,
                      })
                    }
                  }}
                >
                  <span>{v.name}</span>
                  {changed && (
                    <span aria-label="Modified" className="snapshotDot" />
                  )}
                </button>
              )}
            </div>
          )
        })}
      </div>
      {menu && (
        <div
          ref={popup}
          className="choices snapshotMenu"
          style={{ left: menu.left, top: menu.top }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              show(null)
            }
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) show(null)
          }}
        >
          <button onClick={() => rename(menu.index)}>Rename</button>
          <button
            title="Restore only this snapshot to its last saved settings"
            disabled={
              ui.saving || !d.savedScene(menu.index) || !d.modified(menu.index)
            }
            onClick={() => {
              resetScene(menu.index)
              show(null)
            }}
          >
            Reset snapshot
          </button>
          <button
            disabled={r.scenes.length === 1}
            onClick={() => {
              deleteScene(menu.index)
              show(null)
            }}
          >
            Delete
          </button>
        </div>
      )}
    </>
  )
}
let page = 'Jam'
let initialExercise: Asset | undefined
let exerciseVersion = 0
function navigate(next: string, exercise?: Asset) {
  initialExercise = exercise
  if (exercise) exerciseVersion++
  stop()
  ui.lib = null
  ui.live = false
  page = next
  refresh()
}
async function browseLibrary(all = false) {
  try {
    const asset = await pick(
      all ? ['rig', 'backing', 'exercise', 'recording', 'loop'] : ['rig'],
    )
    if (!asset) return
    if (asset.kind === 'rig') {
      const draft = library.get(asset.id)
      if (!draft) throw Error('Rig unavailable')
      if (page !== 'Jam' && page !== 'Rig') navigate('Rig')
      choose(draft)
      return
    }
    if (asset.kind === 'loop') {
      const state = getAudio().transport
      if (state.recording || state.recordError || studio.rec)
        throw Error('Finish recording before loading a loop.')
      if (
        state.loopState !== 'empty' &&
        !window.confirm(
          'Replace the current loop? Any unsaved layers will be lost.',
        )
      )
        return
      if (!(await requestOutput())) return
      await transport({ action: 'loop', command: 'load', id: asset.id })
      focusLooper()
      if (page !== 'Jam') navigate('Jam')
      return
    }
    if (asset.kind === 'backing') {
      const { transport: state } = getAudio()
      if (state.recording || state.recordError)
        throw Error('Stop recording before changing the backing track.')
      if (!(await requestOutput())) return
      await transport({ action: 'load', id: asset.id })
      if (page !== 'Jam') navigate('Jam')
      return
    }
    if (studio.rec)
      throw Error('Finish the Studio recording before opening another file.')
    if (asset.kind === 'exercise') {
      navigate('Practice', asset)
      return
    }
    if (studio.busy) throw Error('Wait for the Studio operation to finish.')
    if (page !== 'Studio') navigate('Studio')
    await openStudio(false, asset)
  } catch (error) {
    notice(error)
  }
}
function RigTitle() {
  const [editing, setEditing] = useState(false)
  const timer = useRef<number>(undefined)
  useLayoutEffect(() => () => clearTimeout(timer.current), [])
  function rename() {
    clearTimeout(timer.current)
    if (!ui.live) setEditing(true)
  }
  const r = d.r,
    all = [...library.values()]
  if (!editing || ui.live)
    return (
      <>
        {!ui.live && (
          <button
            id="renameRig"
            aria-label="Rename rig"
            title="Rename rig · F2"
            onClick={rename}
          >
            <svg
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 16 16.5 3.5a2.83 2.83 0 0 1 4 4L8 20l-5 1 1-5Z M14 6l4 4" />
            </svg>
          </button>
        )}
        <button
          id="rig"
          className="choice"
          title="Open rig library"
          aria-haspopup="dialog"
          onClick={(e) => {
            clearTimeout(timer.current)
            if (!e.detail || ui.live) void browseLibrary()
            else if (e.detail === 1)
              timer.current = window.setTimeout(() => void browseLibrary(), 260)
          }}
          onDoubleClick={rename}
          onKeyDown={(e) => {
            if (e.key === 'F2') rename()
          }}
        >
          <span>{r.name}</span>
          <svg
            width="21"
            height="21"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <path d="M3 6q0-2 2-2h5l3 3h6q2 0 2 2v9q0 2-2 2H5q-2 0-2-2Z" />
          </svg>
        </button>
      </>
    )
  function commit(input: HTMLInputElement, saveNow = false) {
    const name = input.value.trim()
    if (
      !name ||
      all.some((v) => v !== d && v.r.name.toLowerCase() === name.toLowerCase())
    ) {
      input.setCustomValidity(name ? 'Name already in use' : 'Enter a rig name')
      input.reportValidity()
      return
    }
    change((rig) => {
      rig.name = name
    })
    setEditing(false)
    if (saveNow) void save()
  }
  return (
    <input
      autoFocus
      id="rig"
      aria-label="Rig name"
      defaultValue={r.name}
      maxLength={28}
      onFocus={(e) => e.currentTarget.select()}
      onInput={(e) => e.currentTarget.setCustomValidity('')}
      onBlur={() => setEditing(false)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing) return
        const saveNow = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's'
        if (e.key === 'Escape') setEditing(false)
        if (e.key === 'Enter' || saveNow) {
          e.preventDefault()
          commit(e.currentTarget, saveNow)
        }
      }}
    />
  )
}
function App() {
  const r = d.r,
    s = r.scenes[r.active],
    changed = d.modified(r.active)
  const n = find(d.selected) || r.nodes[0]
  return (
    <>
      <header>
        <button
          className="brand flex"
          title="Open library"
          aria-label="Open library"
          aria-haspopup="dialog"
          onClick={() => void browseLibrary(true)}
        >
          <svg width="32" height="30" viewBox="0 0 30 28">
            <path
              d="M1 14h5l4-11 5 22 5-17 3 6h6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.7"
              strokeLinejoin="round"
            />
          </svg>
          Phrase
        </button>
        <nav aria-label="Main">
          {['Jam', 'Rig', 'Practice', 'Studio', 'Tools'].map((t) =>
            page === t ? (
              <b key={t} aria-current="page">
                {t}
              </b>
            ) : (
              <button key={t} onClick={() => navigate(t)}>
                {t}
              </button>
            ),
          )}
        </nav>
        <div className="flex shellActions">
          {page === 'Rig' && (
            <button
              id="live"
              aria-pressed={ui.live}
              title="Live mode · L"
              onClick={live}
            >
              {ui.live ? 'Edit' : 'Live'}
            </button>
          )}
          <AudioSettings />
          <button
            id="theme"
            aria-label="Change theme"
            title="Change theme"
            onClick={() =>
              (localStorage.theme = document.documentElement.classList.toggle(
                'night',
              )
                ? 'dark'
                : 'light')
            }
          >
            ◐
          </button>
          <Tuner />
        </div>
      </header>
      <LibraryDialog />
      {page === 'Jam' ? (
        <Jam />
      ) : page === 'Studio' ? (
        <Studio />
      ) : page === 'Tools' ? (
        <Tools />
      ) : page === 'Practice' ? (
        <Practice
          key={exerciseVersion}
          setup={openAudio}
          initialExercise={initialExercise}
        />
      ) : (
        <main className={ui.live ? 'performing' : ''}>
          <div className="title">
            <RigTitle key={r.id} />
            <small id="status" className={d.dirty ? 'edited' : ''}>
              {d.dirty ? 'Edited' : 'Saved'}
            </small>
            <div className="ops">
              {!ui.live && (
                <div className="modeButtons">
                  <button
                    className="pill"
                    id="compare"
                    aria-pressed={ui.compare}
                    aria-expanded={ui.compare}
                    aria-controls={ui.compare ? 'banks' : undefined}
                    onClick={() => {
                      ui.compare = !ui.compare
                      refresh()
                    }}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 20 20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      aria-hidden="true"
                    >
                      <path
                        d="M2 6h15m-4-4 4 4-4 4M18 14H3l4-4m-4 4 4 4"
                        strokeLinejoin="round"
                      />
                    </svg>
                    Compare
                  </button>
                  {ui.compare && (
                    <div id="banks" role="group" aria-label="Compare tones">
                      {['A', 'B'].map((v, i) => (
                        <button
                          key={v}
                          aria-pressed={d.bank === i}
                          onClick={() => {
                            if (i !== d.bank) swap()
                          }}
                        >
                          {v}
                        </button>
                      ))}
                      <button
                        title="Copy current settings to the other temporary tone"
                        onClick={() => {
                          d.other = capture(r)
                          notice('Copied to ' + (d.bank ? 'A' : 'B'))
                        }}
                      >
                        {d.bank ? 'Copy B to A' : 'Copy A to B'}
                      </button>
                    </div>
                  )}
                  <WavesButton />
                </div>
              )}
              <button
                className="arrow"
                title="Undo"
                disabled={!d.past.length}
                onClick={() => history()}
              >
                <Icon name="undo" />
              </button>
              <button
                className="arrow"
                title="Redo"
                disabled={!d.future.length}
                onClick={() => history(true)}
              >
                <Icon name="redo" />
              </button>
              <button
                className="pill"
                title="Restore the last saved rig, including connections and snapshots. Undo with ⌘Z."
                disabled={ui.saving || !d.saved || !d.dirty}
                onClick={resetRig}
              >
                Reset
              </button>
              <button
                className="pill"
                disabled={ui.saving}
                onClick={() => modal('Save as')}
              >
                Save as
              </button>
              {ui.compare && !ui.live && (
                <span
                  className="selectedTone"
                  title="Save stores every snapshot, including the selected tone. The other comparison tone stays temporary."
                >
                  {d.bank ? 'B' : 'A'} selected
                </span>
              )}
              <button
                className="pill dark"
                title="Save rig and all snapshots"
                disabled={ui.saving || !d.dirty}
                onClick={() => save()}
              >
                Save
              </button>
            </div>
          </div>
          <div id="tonebar">
            <Snapshots key={r.id + String(ui.live)} />
            {!ui.live && (
              <>
                <button
                  id="capture"
                  title="Capture snapshot"
                  onClick={() => modal('Capture snapshot')}
                >
                  <Icon name="plus" />
                </button>
              </>
            )}
            {ui.live && <WavesButton />}
          </div>
          {ui.live && (
            <div id="pads">
              <div className="scene">
                <button
                  aria-label="Previous snapshot"
                  disabled={r.scenes.length < 2}
                  onClick={() => step(-1)}
                >
                  <Icon name="left" size={28} />
                </button>
                <div>
                  <small>
                    SNAPSHOT {r.active + 1} / {r.scenes.length}
                  </small>
                  <h1>
                    {s.name}
                    {changed ? ' •' : ''}
                  </h1>
                </div>
                <button
                  aria-label="Next snapshot"
                  disabled={r.scenes.length < 2}
                  onClick={() => step(1)}
                >
                  <Icon name="right" size={28} />
                </button>
              </div>
            </div>
          )}
          <Canvas />
          {!ui.live && <Panel key={n.id} n={n} />}
        </main>
      )}
      {ui.modal && <Dialog />}
      {(ui.message || (ui.live && (ui.error || ui.pathWarning))) && (
        <div className="toast" role="status">
          {ui.message || ui.error || ui.pathWarning}
        </div>
      )}
    </>
  )
}
document.documentElement.classList.toggle(
  'night',
  localStorage.theme !== 'light',
)
window.addEventListener('phrase:new-rig', () => modal('New rig'))
window.addEventListener('keydown', (e) => {
  if (
    page !== 'Rig' ||
    e.defaultPrevented ||
    document.querySelector('dialog[open],[aria-modal="true"]')
  )
    return
  if (!d || ui.modal || document.querySelector('.choices')) return
  const k = e.key.toLowerCase(),
    cmd = e.ctrlKey || e.metaKey
  if (k === 'escape') {
    stop()
    if (ui.lib) document.getElementById('addModule')?.focus()
    else if (ui.live) live()
    else if (ui.compare) {
      ui.compare = false
      document.getElementById('compare')?.focus()
    }
    ui.lib = null
    refresh()
    return
  }
  if (
    ui.lib ||
    (e.target instanceof HTMLInputElement && e.target.type !== 'range')
  )
    return
  if (cmd) {
    if (ui.live) return
    if (k === 'z' || k === 'y') {
      e.preventDefault()
      history(e.shiftKey || k === 'y')
    }
    if (k === 's') {
      e.preventDefault()
      save()
    }
    return
  }
  if (e.altKey) return
  if (k === 'l' && !e.repeat) live()
  else if (/^[1-9]$/.test(k)) scene(+k - 1)
  else if (ui.live) {
    if (k === 'arrowright') step(1)
    if (k === 'arrowleft') step(-1)
  } else if (k === 'x') {
    ui.compare = true
    swap()
  } else if ((k === 'backspace' || k === 'delete') && find(d.selected))
    remove(find(d.selected))
})
init(() => root.render(<App />)).catch((e) =>
  root.render(<p>Could not load Phrase. {String(e)}</p>),
)
