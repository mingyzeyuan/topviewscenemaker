// Topview Director: drag a cut boundary (D-02). The handle between cut i and i+1 follows the pointer (frame edges,
// clamped so both cuts keep at least one frame, snapped when Snap is on); the drop commits one `boundaryMove`
// (the cut that grows is edited, so its id, notes and move stay).
import { useRef, useState } from 'react'
import { boundaryMove } from '../../../evaluate/director/studio/cutEdits'
import { useT } from '../../../locale'
import { SNAP_TOLERANCE_PX, TRACK_INSET } from '../constants'
import type { TrackCtx } from '../types'
import { edgeAt, snapTargets, snapTo } from '../utils'
import { useTrackPointer } from './useTrackPointer'

/** `index` = the left cut of the boundary; the returned preview is the dragged edge (the right cut's new start). */
export function useCutDrag(ctx: TrackCtx, index: number, trackEl: () => HTMLElement | null) {
  const t = useT()
  const [preview, setPreview] = useState<number | null>(null)
  const { layout, bounds, workspace } = ctx

  // The handle is narrow: positions are read relative to the track, not the handle.
  const edge = (handleX: number, handleEl: HTMLElement | null) => {
    const track = trackEl()
    const offset = handleEl && track ? handleEl.getBoundingClientRect().left - track.getBoundingClientRect().left : 0
    let e = edgeAt(layout.pxPerFrame, TRACK_INSET, handleX + offset, bounds)
    const left = ctx.cuts[index]
    const right = ctx.cuts[index + 1]
    if (ctx.snap && layout.pxPerFrame > 0) {
      const targets = snapTargets(ctx.cuts, ctx.playhead).filter((f) => f !== left?.sourceFrameEnd + 1)
      e = snapTo(e, targets, SNAP_TOLERANCE_PX / layout.pxPerFrame)
    }
    if (left && right) e = Math.min(Math.max(e, left.sourceFrameStart + 1), right.sourceFrameEnd)
    return e
  }

  const handle = useRef<HTMLElement | null>(null)
  const pointer = useTrackPointer({
    onDragStart() {
      return !ctx.locked && workspace.beginDrag()
    },
    onDragMove(_x0, x) {
      setPreview(edge(x, handle.current))
    },
    onDrop(_x0, x) {
      const e = edge(x, handle.current)
      setPreview(null)
      workspace.endDrag()
      const edits = boundaryMove(ctx.cuts, index, e - 1)
      if (edits.length > 0) workspace.apply(t('director.gesture.boundary'), edits)
    },
    onCancel() {
      setPreview(null)
      workspace.endDrag()
    },
  })

  return {
    preview,
    onPointerDown: (ev: Parameters<typeof pointer.onPointerDown>[0]) => {
      handle.current = ev.currentTarget
      pointer.onPointerDown(ev)
    },
  }
}
