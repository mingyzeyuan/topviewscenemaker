// Topview Director: one action or dialogue block on a character lane (D-04). Text with ellipsis, a 3 px identity-colour
// left border and an 18% tint; drag the body to move it, drag an edge to trim it (useLineDrag); click selects it
// (line inspector) and seeks to its start.
import type { ScriptClip } from '../../contract/types'
import { cx } from '../common/cx'
import { useLineDrag } from './hooks/useLineDrag'
import type { TrackCtx } from './types'

export function LineBlock({
  ctx,
  clip,
  selected,
  trackEl,
}: {
  ctx: TrackCtx
  clip: ScriptClip
  selected: boolean
  trackEl: () => HTMLElement | null
}) {
  const { layout, workspace } = ctx
  const drag = useLineDrag(ctx, clip, trackEl, () => {
    workspace.select({ kind: 'line', id: clip.id })
    workspace.seek(clip.frameStart)
  })
  const start = drag.preview?.start ?? clip.frameStart
  const end = drag.preview?.end ?? clip.frameEnd
  const left = layout.frameToX(start)
  const offscreen = (clip as ScriptClip & { director?: { offscreen?: unknown } }).director?.offscreen === true

  return (
    <div
      className={cx(
        't3d-director-line',
        `is-${clip.kind}`,
        offscreen && 'is-offscreen',
        selected && 'is-selected',
        drag.preview && 'is-dragging',
      )}
      style={{ left, width: Math.max(3, layout.frameToX(end + 1) - left) }}
      title={clip.text}
      data-director-line={clip.id}
      onPointerDown={drag.onBody}
    >
      <span className="t3d-director-line-text">{clip.text}</span>
      {ctx.locked ? null : (
        <>
          <div className="t3d-director-line-handle is-start" onPointerDown={drag.onStart} />
          <div className="t3d-director-line-handle is-end" onPointerDown={drag.onEnd} />
        </>
      )}
    </div>
  )
}
