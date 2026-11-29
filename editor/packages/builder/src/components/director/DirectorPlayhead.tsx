// Topview Director: the playhead line over every cut editor row. Bound to workspace.playhead (the Director's own
// clock, Pitfall 4), not the engine 'frame' event.
import { LEFT_W } from './constants'
import type { TrackCtx } from './types'

export function DirectorPlayhead({ ctx }: { ctx: TrackCtx }) {
  return (
    <div
      className="t3d-director-playhead"
      data-director-playhead={ctx.playhead}
      style={{ left: LEFT_W + ctx.layout.frameToX(ctx.playhead) }}
      aria-hidden
    />
  )
}
