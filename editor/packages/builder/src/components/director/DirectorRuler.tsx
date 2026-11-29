// Topview Director: seconds ruler of the cut editor (tick steps from timelineSheetRuler). Press or drag on it to seek
// the Director playhead; seeking is not an edit, so it works while write-locked.
import { useRef } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { useT } from '../../locale'
import { timelineSheetRuler } from '../timeline/utils'
import { LEFT_W, ROW_HEIGHTS, TRACK_INSET } from './constants'
import type { TrackCtx } from './types'

export function DirectorRuler({ ctx, fps }: { ctx: TrackCtx; fps: number }) {
  const t = useT()
  const { layout, bounds, workspace } = ctx
  const scrubbing = useRef(false)
  const sheet = timelineSheetRuler(layout.pxPerFrame, fps)
  const ticks: number[] = []
  const firstTick = Math.ceil(bounds.first / sheet.step) * sheet.step
  for (let frame = firstTick; frame <= bounds.last && sheet.step > 0; frame += sheet.step) ticks.push(frame)

  const seekAt = (e: ReactPointerEvent<HTMLDivElement>) => {
    workspace.seek(layout.xToFrame(e.clientX - e.currentTarget.getBoundingClientRect().left))
  }

  return (
    <div className="t3d-director-row" style={{ height: ROW_HEIGHTS.ruler }}>
      <div className="t3d-director-row-name" style={{ width: LEFT_W }} />
      <div
        className="t3d-director-row-track t3d-director-ruler"
        style={{ width: ctx.trackWidth }}
        role="slider"
        aria-label={t('director.timeline.ruler')}
        aria-valuemin={bounds.first}
        aria-valuemax={bounds.last}
        aria-valuenow={ctx.playhead}
        tabIndex={0}
        data-director-ruler=""
        data-first={bounds.first}
        data-px-per-frame={layout.pxPerFrame}
        data-left={TRACK_INSET}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          scrubbing.current = true
          e.currentTarget.setPointerCapture?.(e.pointerId)
          seekAt(e)
        }}
        onPointerMove={(e) => {
          if (scrubbing.current) seekAt(e)
        }}
        onPointerUp={() => {
          scrubbing.current = false
        }}
        onPointerCancel={() => {
          scrubbing.current = false
        }}
      >
        {ticks.map((frame) => (
          <span key={frame} className="t3d-director-tick" style={{ left: layout.frameToX(frame) }}>
            {sheet.format(frame)}
          </span>
        ))}
      </div>
    </div>
  )
}
