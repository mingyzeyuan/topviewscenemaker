// Topview Director: one waypoint on a character lane's path row: the leg line from the previous departure, the
// diamond at the arrival frame (drag = re-time, retimeWaypoint) and, when the waypoint holds, the hold bar whose
// right end changes the wait (setWaypointWait). The preview runs the same pure helper as the commit, so the marker
// shows exactly the clamped frame that will be written; each drop is one undo step.
// 05-24 (D-14): a waypoint without a wait has a grip at the diamond's right edge that starts the same hold drag from
// zero; right-clicking the diamond opens DirectorMenu with "Add 1 s wait" (addWaitSeconds, like the 3D view).
import { useState } from 'react'
import type { WaypointPathClip } from '../../contract/types'
import { addWaitSeconds, retimeWaypoint, setWaypointWait } from '../../evaluate/director/studio/pathEdits'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { DirectorMenu } from './DirectorMenu'
import { useMarkerDrag } from './hooks/useMarkerDrag'
import type { TrackCtx } from './types'

/** pathEdits writes times as `${n}f` */
const frameOf = (time: unknown) => (typeof time === 'string' ? Number.parseInt(time, 10) : typeof time === 'number' ? time : 0)

export function WaypointMarker({
  ctx,
  clip,
  index,
  selected,
  trackEl,
}: {
  ctx: TrackCtx
  clip: WaypointPathClip
  index: number
  selected: boolean
  trackEl: () => HTMLElement | null
}) {
  const t = useT()
  const { layout, workspace } = ctx
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const w = clip.waypoints[index]
  const prev = clip.waypoints[index - 1]
  const depart = prev ? prev.frame + (prev.wait ?? 0) : clip.frameStart
  const select = () => {
    workspace.select({ kind: 'waypoint', clipId: clip.id, waypointId: w.id })
    workspace.seek(w.frame)
  }

  const arrive = useMarkerDrag(ctx, trackEl, {
    clamp: (frame) => frameOf(retimeWaypoint(clip, w.id, frame).waypoints[index]?.at),
    onDrop: (frame) => workspace.apply(t('director.path.undo.retime'), [retimeWaypoint(clip, w.id, frame)]),
    onClick: select,
  })
  const frame = arrive.preview ?? w.frame
  const hold = useMarkerDrag(ctx, trackEl, {
    clamp: (end) => w.frame + frameOf(setWaypointWait(clip, w.id, end - w.frame).waypoints[index]?.wait),
    onDrop: (end) => workspace.apply(t('director.path.undo.wait'), [setWaypointWait(clip, w.id, end - w.frame)]),
    onClick: select,
  })
  const wait = hold.preview !== null ? hold.preview - w.frame : w.wait ?? 0
  const x = layout.frameToX(frame)
  const legLeft = layout.frameToX(depart)
  const holdRight = layout.frameToX(frame + wait)
  const key = `${clip.id}:${w.id}`

  return (
    <>
      <div className="t3d-director-leg" style={{ left: legLeft, width: Math.max(0, x - legLeft) }} />
      {wait > 0 ? (
        <div
          className={cx('t3d-director-hold', selected && 'is-selected')}
          style={{ left: x, width: Math.max(2, holdRight - x) }}
          data-director-hold={key}
        >
          <div
            className={cx('t3d-director-hold-end', hold.preview !== null && 'is-dragging')}
            title={t('director.lane.holdHint')}
            onPointerDown={(e) => hold.onPointerDown(e, w.frame + wait)}
          />
        </div>
      ) : null}
      <div
        className={cx('t3d-director-marker', selected && 'is-selected', arrive.preview !== null && 'is-dragging')}
        style={{ left: x }}
        title={t('director.lane.markerHint')}
        data-director-marker={key}
        onPointerDown={(e) => arrive.onPointerDown(e, w.frame)}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          workspace.select({ kind: 'waypoint', clipId: clip.id, waypointId: w.id })
          setMenu({ x: e.clientX, y: e.clientY })
        }}
      />
      {/* stored wait, not the preview: the grip holds the pointer capture until the drop */}
      {(w.wait ?? 0) === 0 && !ctx.locked ? (
        <div
          className="t3d-director-hold-grip"
          style={{ left: x }}
          title={t('director.lane.holdGripHint')}
          data-director-hold-grip={key}
          onPointerDown={(e) => hold.onPointerDown(e, w.frame)}
        />
      ) : null}
      {menu ? (
        <DirectorMenu
          at={menu}
          onClose={() => setMenu(null)}
          items={[{
            key: 'add-wait',
            label: t('director.path.addWait'),
            disabled: ctx.locked,
            run: () => {
              workspace.apply(t('director.path.undo.wait'), [addWaitSeconds(clip, w.id, 1, ctx.doc.content.timeline.fps)])
            },
          }]}
        />
      ) : null}
    </>
  )
}
