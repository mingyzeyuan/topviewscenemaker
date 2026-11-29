// Topview Director: shared pointer mechanics of the cut editor tracks. A press that moves less than
// DRAG_THRESHOLD_PX is a click; past it the drag starts (workspace.beginDrag(), so agent reloads wait), the caller
// previews locally on every move, and pointer-up ends the interaction and lets the caller commit once. Escape (window,
// capture phase, so it wins over the Director and upstream Escape handlers) cancels without a commit.
import { useEffect, useRef } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { DRAG_THRESHOLD_PX } from '../constants'

export interface TrackPointerHandlers {
  /** pointer x relative to the track element's left edge */
  onClick?(x: number): void
  /** false refuses the drag (write-locked); the press is then ignored */
  onDragStart(x0: number): boolean
  onDragMove(x0: number, x: number): void
  onDrop(x0: number, x: number): void
  onCancel(): void
}

interface Press {
  el: HTMLElement
  pointerId: number
  x0: number
  dragging: boolean
  dead: boolean
}

export function useTrackPointer(handlers: TrackPointerHandlers) {
  const ref = useRef(handlers)
  ref.current = handlers
  const press = useRef<Press | null>(null)
  const cleanup = useRef<(() => void) | null>(null)

  useEffect(() => () => cleanup.current?.(), [])

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const el = e.currentTarget
    const left = () => el.getBoundingClientRect().left
    const p: Press = { el, pointerId: e.pointerId, x0: e.clientX - left(), dragging: false, dead: false }
    press.current = p
    el.setPointerCapture?.(e.pointerId)

    const finish = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', key, true)
      if (el.hasPointerCapture?.(p.pointerId)) el.releasePointerCapture(p.pointerId)
      press.current = null
      cleanup.current = null
    }
    const move = (ev: PointerEvent) => {
      if (p.dead) return
      const x = ev.clientX - left()
      if (!p.dragging) {
        if (Math.abs(x - p.x0) < DRAG_THRESHOLD_PX) return
        if (!ref.current.onDragStart(p.x0)) {
          p.dead = true
          return
        }
        p.dragging = true
      }
      ref.current.onDragMove(p.x0, x)
    }
    const up = (ev: PointerEvent) => {
      const x = ev.clientX - left()
      const wasDragging = p.dragging
      finish()
      if (wasDragging) ref.current.onDrop(p.x0, x)
      else if (!p.dead) ref.current.onClick?.(x)
    }
    const cancel = () => {
      const wasDragging = p.dragging
      finish()
      if (wasDragging) ref.current.onCancel()
    }
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      cancel()
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', key, true)
    cleanup.current = cancel
  }

  return { onPointerDown }
}
