// Topview Director: a compiled camera move on its camera's lane (D-17, round 1 item 8a). A thin bar over the move's
// frames in the lower part of the lane, labelled with the move kind, dashed when the move was edited outside the
// Director (D-14); a faint tail shows its D-18 hold. Both ends drag: the preview runs the same pure trimRange as the
// commit (workspace.trimMove, one undo step; the move stretches into the new range). Click = select the cut and
// seek to the bar start. A press on the bar never starts the lane's range drag. Locked: no handles.
import { useDirectorState } from '../../bridge/useDirectorWorkspace'
import type { MoveBar as MoveBarData } from '../../evaluate/director/studio/moveBars'
import { trimRange } from '../../evaluate/director/studio/moveBars'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { useMarkerDrag } from './hooks/useMarkerDrag'
import type { TrackCtx } from './types'

export function MoveBar({ ctx, bar, selected, trackEl }: {
  ctx: TrackCtx
  bar: MoveBarData
  selected: boolean
  trackEl: () => HTMLElement | null
}) {
  const t = useT()
  const { layout, workspace } = ctx
  const edited = useDirectorState((w) => w.cutMoveStatus(bar.cutId).status === 'edited')
  const kind = ctx.cuts.find((c) => c.id === bar.cutId)?.director?.shot?.move ?? 'static'
  const label = t(`director.move.${kind}`)
  const select = () => {
    workspace.select({ kind: 'cut', id: bar.cutId })
    workspace.seek(bar.start)
  }
  const undoLabel = t('director.gesture.trimMove')
  // the start handle reads a frame edge as the first frame; the end handle reads the edge after the last frame
  const startDrag = useMarkerDrag(ctx, trackEl, {
    clamp: (edge) => trimRange(bar, 'start', edge).start,
    onDrop: (edge) => workspace.trimMove(bar.clipId, 'start', edge, undoLabel),
    onClick: select,
  })
  const endDrag = useMarkerDrag(ctx, trackEl, {
    clamp: (edge) => trimRange(bar, 'end', edge - 1).end + 1,
    onDrop: (edge) => workspace.trimMove(bar.clipId, 'end', edge - 1, undoLabel),
    onClick: select,
  })
  const start = startDrag.preview ?? bar.start
  const end = endDrag.preview !== null ? endDrag.preview - 1 : bar.end
  const left = layout.frameToX(start)
  const right = layout.frameToX(end + 1)
  const dragging = startDrag.preview !== null || endDrag.preview !== null
  // the hold follows the new end while dragging (move-sync re-derives it on drop)
  const hold = bar.hold ? { start: end + 1, end: bar.hold.end } : null

  return (
    <>
      {hold && hold.end >= hold.start ? (
        <div
          className="t3d-director-move-hold"
          style={{ left: right, width: layout.frameToX(hold.end + 1) - right }}
          title={t('director.lane.holdTail')}
          data-director-move-hold={bar.clipId}
        />
      ) : null}
      <div
        className={cx('t3d-director-move-bar', edited && 'is-edited', selected && 'is-selected', dragging && 'is-dragging')}
        style={{ left, width: Math.max(2, right - left) }}
        title={label}
        data-director-move-bar={bar.clipId}
        data-frame-start={bar.start}
        data-frame-end={bar.end}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          select()
        }}
      >
        <span className="t3d-director-move-label">{label}</span>
        {ctx.locked ? null : (
          <>
            <div
              className="t3d-director-move-edge is-start"
              title={t('director.lane.moveEdge')}
              data-director-move-edge="start"
              onPointerDown={(e) => startDrag.onPointerDown(e, bar.start)}
              onClick={(e) => e.stopPropagation()}
            />
            <div
              className="t3d-director-move-edge is-end"
              title={t('director.lane.moveEdge')}
              data-director-move-edge="end"
              onPointerDown={(e) => endDrag.onPointerDown(e, bar.end + 1)}
              onClick={(e) => e.stopPropagation()}
            />
          </>
        )}
      </div>
    </>
  )
}
