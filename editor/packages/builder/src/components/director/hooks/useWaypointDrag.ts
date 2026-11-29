// Topview Director: drag a waypoint handle on the ground (D-03, PATH-05). Pointer-down on the DOM handle captures the
// pointer and stops propagation (the viewport orbit never starts) and selects the waypoint; past DRAG_THRESHOLD_PX the
// drag begins (workspace.beginDrag(), so agent reloads wait) and every move maps the pointer to the floor with
// stage.ndcFromClient + stage.groundPoint into a local preview. Pointer-up ends the interaction, then the caller
// commits once (moveWaypoint through workspace.apply). Escape or pointer-cancel drops the drag without a commit.
// 05-24 (D-13): waypointId 'start' (the path start handle) selects the character node through the upstream selection
// instead, so its Director section shows; the drop then moves the character's placed position (the caller).
import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { useDirector } from '../../../bridge/DirectorContext'
import { useDirectorWorkspace } from '../../../bridge/useDirectorWorkspace'
import { DRAG_THRESHOLD_PX } from '../constants'

type Stage = ReturnType<typeof useDirector>['stage']

export interface WaypointDragPreview {
  clipId: string
  waypointId: string
  x: number
  z: number
}

const round4 = (v: number) => Math.round(v * 1e4) / 1e4

export function useWaypointDrag(opts: {
  stage: Stage
  canvas: () => HTMLCanvasElement | null
  /** false: select only (write-locked) */
  editable: boolean
  onDrop(preview: WaypointDragPreview): void
}) {
  const workspace = useDirectorWorkspace()
  const { useStore } = useDirector()
  const [preview, setPreview] = useState<WaypointDragPreview | null>(null)
  const ref = useRef(opts)
  ref.current = opts
  const cleanup = useRef<(() => void) | null>(null)

  useEffect(() => () => cleanup.current?.(), [])

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>, clipId: string, waypointId: string) => {
    if (e.button !== 0) {
      // right-click: the handle's context menu, not the viewport underneath
      if (e.button === 2) e.stopPropagation()
      return
    }
    e.stopPropagation()
    e.preventDefault()
    if (waypointId === 'start') {
      const nodeId = workspace.pathViews.find((v) => v.clipId === clipId)?.nodeId
      workspace.select(null)
      if (nodeId) useStore.getState().select({ kind: 'node', nodeId })
    } else {
      workspace.select({ kind: 'waypoint', clipId, waypointId })
    }
    if (!ref.current.editable) return
    const el = e.currentTarget
    const x0 = e.clientX
    const y0 = e.clientY
    let dragging = false
    let last: WaypointDragPreview | null = null
    el.setPointerCapture?.(e.pointerId)

    const finish = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', key, true)
      if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId)
      cleanup.current = null
      if (dragging) workspace.endDrag()
      setPreview(null)
    }
    const move = (ev: PointerEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_THRESHOLD_PX) return
        if (!workspace.beginDrag()) return
        dragging = true
      }
      const canvas = ref.current.canvas()
      if (!canvas) return
      const ndc = ref.current.stage.ndcFromClient(canvas, ev.clientX, ev.clientY)
      const ground = ref.current.stage.groundPoint(ndc.x, ndc.y, 0)
      if (!ground) return
      last = { clipId, waypointId, x: round4(ground[0]), z: round4(ground[2]) }
      setPreview(last)
    }
    const up = () => {
      const dropped = dragging ? last : null
      finish()
      if (dropped) ref.current.onDrop(dropped)
    }
    const cancel = () => finish()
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

  return { preview, onPointerDown }
}
