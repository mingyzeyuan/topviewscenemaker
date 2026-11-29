// Topview Director: a character's path row (D-03, PATH-05): the departure marker, one WaypointMarker per waypoint
// (leg line, diamond, hold bar) in the identity colour, or a "+ Add path" ghost button for a character without a
// path (05-13 add mode, edited in Free view). Click the row = seek; double-click = add mode (append waypoints).
// 05-24 (D-13): the departure marker drags the path's departure time (setDeparture, clamped before the first
// arrival); one undo step per drop. Write-locked: not draggable.
import { useRef } from 'react'
import type { WaypointPathClip } from '../../contract/types'
import { setDeparture } from '../../evaluate/director/studio/pathEdits'
import { secondsLabel } from '../../evaluate/director/studio/pathView'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { useMarkerDrag } from './hooks/useMarkerDrag'
import { useTrackPointer } from './hooks/useTrackPointer'
import type { DirectorSelectionView, TrackCtx } from './types'
import { WaypointMarker } from './WaypointMarker'

/** pathEdits writes times as `${n}f` */
const frameOf = (time: unknown) => (typeof time === 'string' ? Number.parseInt(time, 10) : typeof time === 'number' ? time : 0)

export function PathRow({ ctx, nodeId, clip, selection }: {
  ctx: TrackCtx
  nodeId: string
  clip: WaypointPathClip | null
  selection: DirectorSelectionView
}) {
  const t = useT()
  const trackRef = useRef<HTMLDivElement>(null)
  const { layout, workspace } = ctx
  const pointer = useTrackPointer({
    onClick: (x) => workspace.seek(layout.xToFrame(x)),
    onDragStart: () => false,
    onDragMove: () => {},
    onDrop: () => {},
    onCancel: () => {},
  })
  const depart = useMarkerDrag(ctx, () => trackRef.current, {
    clamp: (frame) => (clip ? frameOf(setDeparture(clip, frame, ctx.bounds).start) : frame),
    onDrop: (frame) => {
      if (clip) workspace.apply(t('director.path.undo.depart'), [setDeparture(clip, frame, ctx.bounds)])
    },
  })
  const departFrame = clip ? depart.preview ?? clip.frameStart : 0
  const fps = ctx.doc.content.timeline.fps

  return (
    <div
      ref={trackRef}
      className="t3d-director-row-track t3d-director-path-row"
      style={{ width: ctx.trackWidth }}
      data-director-path-row={nodeId}
      data-first={ctx.bounds.first}
      data-px-per-frame={layout.pxPerFrame}
      data-left={layout.frameToX(ctx.bounds.first)}
      onPointerDown={pointer.onPointerDown}
      onDoubleClick={() => {
        if (!ctx.locked) workspace.startAddPath(nodeId)
      }}
    >
      {clip ? (
        <>
          <div
            className={cx('t3d-director-depart', !ctx.locked && 'is-draggable', depart.preview !== null && 'is-dragging')}
            style={{ left: layout.frameToX(departFrame) }}
            title={ctx.locked
              ? t('director.lane.depart')
              : t('director.lane.departHint', { s: secondsLabel(departFrame / fps) })}
            data-director-depart={clip.id}
            onPointerDown={ctx.locked ? undefined : (e) => depart.onPointerDown(e, clip.frameStart)}
          />
          {clip.waypoints.map((w, i) => (
            <WaypointMarker
              key={w.id}
              ctx={ctx}
              clip={clip}
              index={i}
              selected={selection?.kind === 'waypoint' && selection.clipId === clip.id && selection.waypointId === w.id}
              trackEl={() => trackRef.current}
            />
          ))}
        </>
      ) : (
        <button
          type="button"
          className="t3d-director-add-path"
          disabled={ctx.locked}
          data-director-add-path={nodeId}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => workspace.startAddPath(nodeId)}
        >
          {t('director.lane.addPath')}
        </button>
      )}
    </div>
  )
}
