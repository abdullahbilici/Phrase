import { useEffect, useRef, useState, type RefObject } from 'react'

export function transportSpace(
  event: Pick<
    KeyboardEvent,
    | 'code'
    | 'key'
    | 'repeat'
    | 'altKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'shiftKey'
    | 'isComposing'
    | 'defaultPrevented'
  >,
  editing: boolean,
) {
  if (
    editing ||
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    (event.code !== 'Space' && event.key !== ' ')
  )
    return 'ignore'
  return event.repeat ? 'consume' : 'toggle'
}

export function useTransportSpace(
  toggle: () => void,
  modal?: RefObject<HTMLDialogElement | null>,
) {
  const handler = useRef(toggle)
  handler.current = toggle
  useEffect(() => {
    function space(e: KeyboardEvent) {
      if (e.code !== 'Space' && e.key !== ' ') return
      const editing =
        e.target instanceof Element &&
        !!e.target.closest(
          'input:not([type=range]),textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=menuitem]',
        )
      const action = transportSpace(e, editing)
      if (action === 'ignore') return
      if (document.querySelector('[role=menu],.choices,[role=listbox]')) return
      const dialogs = document.querySelectorAll(
        'dialog[open],[aria-modal=true]',
      )
      if (
        modal
          ? !(e.target instanceof Node && modal.current?.contains(e.target))
          : dialogs.length
      )
        return
      e.preventDefault()
      e.stopImmediatePropagation()
      if (action === 'toggle') handler.current()
    }
    window.addEventListener('keydown', space, true)
    return () => window.removeEventListener('keydown', space, true)
  }, [modal])
}

export function useWheel(
  ref: RefObject<HTMLElement | null>,
  handle: (e: WheelEvent) => void,
) {
  const cb = useRef(handle)
  cb.current = handle
  useEffect(() => {
    const element = ref.current
    const listener = (e: WheelEvent) => cb.current(e)
    element?.addEventListener('wheel', listener, { passive: false })
    return () => element?.removeEventListener('wheel', listener)
  }, [ref])
}

export function useTimeline(
  ref: RefObject<HTMLElement | null>,
  selector: string,
) {
  const [{ scale, left }, update] = useState({ scale: 1, left: 0 })
  useWheel(ref, (e) => {
    const el = e.target instanceof Element ? e.target.closest(selector) : null
    if (!el || (!e.ctrlKey && (!e.deltaX || scale === 1))) return
    e.preventDefault()
    const rect = el.getBoundingClientRect()
    const focus = (e.clientX - rect.left) / rect.width
    update((old) => {
      const next = e.ctrlKey
        ? Math.min(16, Math.max(1, old.scale * Math.exp(-e.deltaY * 0.012)))
        : old.scale
      const offset =
        old.left +
        focus / old.scale -
        focus / next +
        e.deltaX / rect.width / next
      return { scale: next, left: Math.min(1 - 1 / next, Math.max(0, offset)) }
    })
  })
  return {
    scale,
    left,
    reset: () => update({ scale: 1, left: 0 }),
    project: (v: number) => (v - left) * scale,
    time: (v: number) => v / scale + left,
  }
}
