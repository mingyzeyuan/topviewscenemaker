// Topview Director: drag across a camera lane = give that time range to the camera (D-02). The ghost range follows
// the pointer (frame edges, snapped to cut boundaries and the playhead when Snap is on); the drop commits one
// `rangeAssign` through workspace.apply. A click without drag seeks there and selects the cut under it.
import { useState } from 'react'
import { cutAt, rangeAssign } from '../../../evaluate/director/studio/cutEdits'
import { useT } from '../../../locale'
import { SNAP_TOLERANCE_PX, TRACK_INSET } from '../constants'
import type { TrackCtx } from '../types'
import { cutsOf, edgeAt, rangeOfEdges, snapTargets, snapTo } from '../utils'
import { useTrackPointer } from './useTrackPointer'

export function useLaneDrag(ctx: TrackCtx, cameraId: string) {
  const t = useT()
  const [ghost, setGhost] = useState<{ start: number; end: number } | null>(null)
  const { layout, bounds, workspace } = ctx

  const edge = (x: number) => {
    const raw = edgeAt(layout.pxPerFrame, TRACK_INSET, x, bounds)
    if (!ctx.snap || layout.pxPerFrame <= 0) return raw
    return snapTo(raw, snapTargets(ctx.cuts, ctx.playhead), SNAP_TOLERANCE_PX / layout.pxPerFrame)
  }

  const pointer = useTrackPointer({
    onClick(x) {
      const frame = layout.xToFrame(x)
      workspace.seek(frame)
      const hit = cutAt(ctx.cuts, frame)
      workspace.select(hit ? { kind: 'cut', id: hit.cut.id } : null)
    },
    onDragStart() {
      return !ctx.locked && workspace.beginDrag()
    },
    onDragMove(x0, x) {
      setGhost(rangeOfEdges(edge(x0), edge(x)))
    },
    onDrop(x0, x) {
      setGhost(null)
      workspace.endDrag()
      const range = rangeOfEdges(edge(x0), edge(x))
      if (!range) return
      const edits = rangeAssign(ctx.cuts, cameraId, range.start, range.end, bounds)
      if (edits.length === 0) return
      const camera = ctx.cameraNames.get(cameraId) ?? cameraId
      if (workspace.apply(t('director.gesture.assign', { camera }), edits)) return
      // the new cut's id comes from the edit core: select the cut that now covers the range start
      const hit = cutAt(cutsOf(workspace.document), range.start)
      workspace.select(hit ? { kind: 'cut', id: hit.cut.id } : null)
    },
    onCancel() {
      setGhost(null)
      workspace.endDrag()
    },
  })

  return { ghost, onPointerDown: pointer.onPointerDown }
}
