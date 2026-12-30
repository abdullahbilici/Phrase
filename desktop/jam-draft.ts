import { useSyncExternalStore } from 'react'
import { getAudio, transport, openAudio, type Asset } from './v2.ts'
import { notice } from './state.ts'
import { saveDestination } from './library.tsx'
import { draftOffset, draftTimeline, archived, draftPass } from './jam-model.ts'

type DraftState = {
  take: Asset | null
  offset: number
  name: string
  busy: boolean
  ready: boolean
}
let state: DraftState = {
  take: null,
  offset: 0,
  name: '',
  busy: false,
  ready: false,
}
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function update(fields: Partial<DraftState>) {
  state = { ...state, ...fields }
  for (const listener of listeners) listener()
}
export function useDraft() {
  return useSyncExternalStore(subscribe, () => state)
}
export function renameDraft(name: string) {
  update({ name })
}
let active = false
let pending: Promise<void> = Promise.resolve()
function run(action: () => Promise<void>) {
  if (state.busy) return
  update({ busy: true })
  pending = action()
    .catch(notice)
    .finally(() => update({ busy: false }))
}
async function restore(interrupted = false) {
  const take: Asset | null = await window.phrase.library({ action: 'jamDraft' })
  const same = take && take.id === state.take?.id
  update({
    take,
    ready: true,
    name:
      same || (interrupted && take && state.name)
        ? state.name
        : (take?.name ?? ''),
    offset: same
      ? Math.min(state.offset, take.duration ?? 0)
      : (take?.duration ?? 0),
  })
}
export function disconnectDraft() {
  // Audio shutdown finalizes the native writer in the main process.
  void pending.then(() => {
    if (!active) return
    active = false
    run(() => restore(true))
  })
}
export function loadDraft() {
  if (state.busy) {
    void pending.then(loadDraft)
    return
  }
  if (!active) run(restore)
}
export function seekDraft(offset: number) {
  if (state.busy || active || !state.take) return
  update({ offset })
  const audio = getAudio()
  if (audio.backing) {
    const { position } = draftTimeline(
      { ...audio, transport: { ...audio.transport, playing: false } },
      state.take,
      offset,
    )
    void transport({ action: 'seek', seconds: position }).catch(notice)
  }
}
export function saveDraft() {
  const name = state.name.trim()
  if (!name || !state.take || active) return
  run(async () => {
    const folder = await saveDestination('recording',state.take?.folder || undefined)
    if (folder === null) return
    const saved: Asset = await window.phrase.library({
      action: 'jamSave',
      name,
      folder,
    })
    update({ take: null, name: '', offset: 0 })
    notice(
      archived(saved)
        ? 'Saved ' + saved.name + (saved.hasRig ? ' · Dry + rig snapshot' : '')
        : 'Check the recording in the library. The take could not be verified.',
    )
  })
}
export function discardDraft() {
  if (!active && state.take)
    run(async () => {
      await window.phrase.library({ action: 'jamDiscard' })
      update({ take: null, name: '', offset: 0 })
    })
}

async function finish() {
  const before = getAudio()
  try {
    await transport({ action: 'finish' })
    const { take, transport: t } = getAudio()
    active = false
    if (take) {
      update(draftPass(take, state.name, state.offset, t.recordSeconds))
    } else await restore()
    if (t.playing) await transport({ action: 'pause' })
  } catch (error) {
    if (before.transport.recordError || !getAudio().transport.recording) {
      active = false
      await restore()
    }
    throw error
  }
}
export function leaveJam() {
  // Finish only our own recording, including a start in flight.
  void pending.then(() => {
    if (active) run(finish)
  })
}
export function capture() {
  const audio = getAudio(),
    t = audio.transport
  if (state.busy) return
  if (active) {
    run(finish)
    return
  }
  if (!audio.options?.output || !audio.meters?.live) {
    openAudio()
    return
  }
  if (t.recording || t.recordError) {
    notice('Finish the active recording first.')
    return
  }
  run(async () => {
    if (!state.ready) await restore()
    let offset = state.offset
    if (state.take && audio.backing) {
      const { start, duration, oldLength, wrap, position } = draftTimeline(
        audio,
        state.take,
        offset,
      )
      if (t.playing)
        offset = draftOffset(
          t.position,
          start,
          oldLength,
          duration,
          wrap,
          offset,
        )
      const target = t.playing
        ? draftTimeline(
            { ...audio, transport: { ...t, playing: false } },
            state.take,
            offset,
          ).position
        : position
      if (Math.abs(target - t.position) > 0.02)
        await transport({ action: 'seek', seconds: target })
    }
    update({ offset })
    await transport({ action: 'record', jam: true, offset })
    active = !!getAudio().meters?.live
    if (!active) await restore(true)
  })
}
