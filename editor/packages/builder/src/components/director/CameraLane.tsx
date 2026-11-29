// Topview Director: one lane per camera (D-02, 2026-11-24). The ranges the cut row uses on this camera are
// bright, the rest of the lane stays dim; drag across the lane to give that range to this camera; click to seek and
// select the cut there. The track carries the layout as data attributes for the Studio smoke.
// 05-26 (D-17): the camera's compiled moves show as trimmable bars (MoveBar) with their D-18 hold tails.
import { useRef } from 'react'
import { useT } from '../../locale'
import type { CameraLane as CameraLaneData } from '../../evaluate/director/studio/layout'
import { moveBars } from '../../evaluate/director/studio/moveBars'
import { cx } from '../common/cx'
import { IconCamera } from '../leftrail/icons'
import { LEFT_W, ROW_HEIGHTS, TRACK_INSET } from './constants'
import { useLaneDrag } from './hooks/useLaneDrag'
import { MoveBar } from './MoveBar'
import type { TrackCtx } from './types'

export function CameraLane({ ctx, lane, selectedId }: { ctx: TrackCtx; lane: CameraLaneData; selectedId: string | null }) {
  const t = useT()
  const { layout, bounds } = ctx
  const drag = useLaneDrag(ctx, lane.cameraId)
  const trackRef = useRef<HTMLDivElement>(null)
  const name = lane.name || t('director.timeline.unnamedCamera')

  return (
    <div className="t3d-director-row" style={{ height: ROW_HEIGHTS.camera }}>
      <div className="t3d-director-row-name" style={{ width: LEFT_W }} title={name}>
        <IconCamera />
        <span className="t3d-director-cut-name">{name}</span>
      </div>
      <div
        ref={trackRef}
        className="t3d-director-row-track t3d-director-lane"
        style={{ width: ctx.trackWidth }}
        data-director-lane={lane.cameraId}
        data-first={bounds.first}
        data-px-per-frame={layout.pxPerFrame}
        data-left={TRACK_INSET}
        onPointerDown={drag.onPointerDown}
      >
        {lane.ranges.map((r) => (
          <div
            key={r.cutId}
            className={cx('t3d-director-used', r.cutId === selectedId && 'is-selected')}
            style={{ left: layout.frameToX(r.start), width: layout.frameToX(r.end + 1) - layout.frameToX(r.start) }}
            data-director-used={r.cutId}
          />
        ))}
        {moveBars(ctx.doc, lane.cameraId).map((bar) => (
          <MoveBar key={bar.clipId} ctx={ctx} bar={bar} selected={bar.cutId === selectedId} trackEl={() => trackRef.current} />
        ))}
        {drag.ghost ? (
          <div
            className="t3d-director-ghost"
            style={{
              left: layout.frameToX(drag.ghost.start),
              width: layout.frameToX(drag.ghost.end + 1) - layout.frameToX(drag.ghost.start),
            }}
          />
        ) : null}
      </div>
    </div>
  )
}
