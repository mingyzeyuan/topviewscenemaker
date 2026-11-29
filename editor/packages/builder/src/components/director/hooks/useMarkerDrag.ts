// Topview Director: drag a marker along a character lane's path row (D-03 "change times ... by dragging the marker in
// the character's lane"). The marker follows the pointer as a frame (snapped to cut boundaries and the playhead when
// Snap is on, then clamped by the caller with the same pure helper the drop uses), so the preview is exactly what
// the commit writes. Drop = workspace.endDrag() and one commit by the caller; a click without drag selects.
import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { SNAP_TOLERANCE_PX, TRACK_INSET } from '../constants'
import type { TrackCtx } from '../types'
import { edgeAt, snapTargets, snapTo } from '../utils'
import { useTrackPointer } from './useTrackPointer'

export interface MarkerDragOptions {
  /** pointer frame -> the frame the marker shows (the commit's clamp) */
  clamp(frame: number): number
  /** commit; only called when the frame changed */
  onDrop(frame: number): void
  onClick?(): void
}

export function useMarkerDrag(ctx: TrackCtx, trackEl: () => HTMLElement | null, opts: MarkerDragOptions) {
  const [preview, setPreview] = useState<number | null>(null)
  const start = useRef<number | null>(null)
  const handle = useRef<HTMLElement | null>(null)
  const { layout, bounds, workspace } = ctx

  // x is relative to the marker; the marker moves with the preview, so read both rects at event time
  const frameAt = (x: number) => {
    const track = trackEl()
    const el = handle.current
    const offset = el && track ? el.getBoundingClientRect().left - track.getBoundingClientRect().left : 0
    let frame = edgeAt(layout.pxPerFrame, TRACK_INSET, x + offset, bounds)
    if (ctx.snap && layout.pxPerFrame > 0) {
      frame = snapTo(frame, snapTargets(ctx.cuts, ctx.playhead), SNAP_TOLERANCE_PX / layout.pxPerFrame)
    }
    return opts.clamp(frame)
  }

  const pointer = useTrackPointer({
    onClick() {
      opts.onClick?.()
    },
    onDragStart() {
      if (ctx.locked || !workspace.beginDrag()) return false
      opts.onClick?.()
      return true
    },
    onDragMove(_x0, x) {
      setPreview(frameAt(x))
    },
    onDrop(_x0, x) {
      const frame = frameAt(x)
      const from = start.current
      setPreview(null)
      workspace.endDrag()
      if (frame !== from) opts.onDrop(frame)
    },
    onCancel() {
      setPreview(null)
      workspace.endDrag()
    },
  })

  return {
    preview,
    onPointerDown: (e: ReactPointerEvent<HTMLElement>, current: number) => {
      handle.current = e.currentTarget
      start.current = current
      pointer.onPointerDown(e)
    },
  }
}
