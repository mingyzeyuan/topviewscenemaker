// Topview Director: clicks on the floor paths in the viewport (D-03, PATH-05). At press time each path view's floor
// points are projected to the container (stage.projectWorldToContainer); a click within 8 px of a line inserts a
// waypoint there (hitPolyline -> the caller's insertWaypoint), and in add-path mode a floor click appends one
// (ndcFromClient + groundPoint -> addPathPoint). One capture-phase pointerdown listener on the viewport container
// takes only those presses (the canvas never sees them, so no orbit or pick starts); every other press reaches the
// canvas unchanged. A press that moves DRAG_THRESHOLD_PX or more does nothing.
import { useEffect, useRef } from 'react'
import type { useDirector } from '../../../bridge/DirectorContext'
import { hitPolyline } from '../../../evaluate/director/studio/pathEdits'
import type { PathView } from '../../../evaluate/director/studio/pathView'
import { DRAG_THRESHOLD_PX } from '../constants'

type Stage = ReturnType<typeof useDirector>['stage']

export const PATH_HIT_TOLERANCE_PX = 8

/** A click on a path: insert after `clip.waypoints[afterIndex]` at the floor point (x, z) under the line. */
export interface PathHit {
  view: PathView
  afterIndex: number
  x: number
  z: number
}

/** Nearest projected path line within the tolerance of `px` (container pixels); points behind the camera break it. */
export function hitPaths(stage: Stage, container: HTMLElement, views: readonly PathView[], px: { x: number; y: number }): PathHit | null {
  let best: { hit: PathHit; d: number } | null = null
  for (const view of views) {
    const pts = view.points.map(([x, y, z]) => {
      const p = stage.projectWorldToContainer(container, x, y, z)
      return p && p.visible ? { x: p.x, y: p.y } : { x: NaN, y: NaN }
    })
    const hit = hitPolyline(pts, px, PATH_HIT_TOLERANCE_PX)
    if (!hit) continue
    const a = pts[hit.segment]
    const b = pts[hit.segment + 1]
    const d = Math.hypot(a.x + (b.x - a.x) * hit.t - px.x, a.y + (b.y - a.y) * hit.t - px.y)
    if (best && best.d <= d) continue
    const [ax, , az] = view.points[hit.segment]
    const [bx, , bz] = view.points[hit.segment + 1]
    best = {
      d,
      hit: { view, afterIndex: view.legs[hit.segment] - 1, x: ax + (bx - ax) * hit.t, z: az + (bz - az) * hit.t },
    }
  }
  return best?.hit ?? null
}

export function useProjectedPaths(opts: {
  container: HTMLElement | null
  stage: Stage
  views: readonly PathView[]
  /** Free view, Director active, not write-locked */
  enabled: boolean
  addMode: boolean
  onInsert(hit: PathHit): void
  onAdd(x: number, z: number): void
}): void {
  const ref = useRef(opts)
  ref.current = opts
  const { container } = opts

  useEffect(() => {
    if (!container) return
    const onDown = (e: PointerEvent) => {
      const o = ref.current
      if (!o.enabled || e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      const canvas = e.target
      if (!(canvas instanceof HTMLCanvasElement) || !canvas.classList.contains('t3d-viewport-canvas')) return
      const rect = container.getBoundingClientRect()
      let act: (() => void) | null = null
      if (o.addMode) {
        const ndc = o.stage.ndcFromClient(canvas, e.clientX, e.clientY)
        const ground = o.stage.groundPoint(ndc.x, ndc.y, 0)
        if (ground) act = () => ref.current.onAdd(ground[0], ground[2])
      } else {
        const hit = hitPaths(o.stage, container, o.views, { x: e.clientX - rect.left, y: e.clientY - rect.top })
        if (hit) act = () => ref.current.onInsert(hit)
      }
      if (!act) return
      e.preventDefault()
      e.stopImmediatePropagation()
      const x0 = e.clientX
      const y0 = e.clientY
      const pointerId = e.pointerId
      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return
        window.removeEventListener('pointerup', onUp, true)
        ev.stopPropagation()
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_THRESHOLD_PX) act?.()
      }
      window.addEventListener('pointerup', onUp, true)
    }
    container.addEventListener('pointerdown', onDown, true)
    return () => container.removeEventListener('pointerdown', onDown, true)
  }, [container])
}
