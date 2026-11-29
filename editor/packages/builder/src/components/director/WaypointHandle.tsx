// Topview Director: one waypoint marker in the viewport (D-03): the handle dot (draggable unless read-only), the time
// label with an identity-colour border ('6 s · wait 2 s'; the start marker shows the departure time) and, after a
// drop, the warning chip. The wrapper is positioned by WaypointLabels' rAF loop (transform only, no React render).
// 05-24 (D-13, D-14): the start marker is a draggable ring when editable (it moves the character's placed position);
// a waypoint handle's right-click opens the "Add 1 s wait" menu (onContextMenu, rendered by WaypointLabels).
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { cx } from '../common/cx'

export interface WaypointHandleProps {
  clipId: string
  /** 'start' = the departure marker (draggable when editable: moves the character's placed position) */
  waypointId: string
  isStart: boolean
  color: string
  text: string
  selected: boolean
  dragging: boolean
  /** handles are hidden when false (read-only); the label stays */
  editable: boolean
  hint: string
  /** the start handle's tooltip */
  startHint: string
  warning: { text: string; detail: string } | null
  anchorRef(el: HTMLDivElement | null): void
  onPointerDown(e: ReactPointerEvent<HTMLElement>): void
  /** waypoint handles only (not the start) */
  onContextMenu?(e: ReactMouseEvent<HTMLElement>): void
}

export function WaypointHandle(p: WaypointHandleProps) {
  const style = { '--t3d-identity': p.color } as CSSProperties
  return (
    <div
      ref={p.anchorRef}
      className={cx('t3d-director-waypoint', p.selected && 'is-selected', p.dragging && 'is-dragging')}
      style={style}
      data-director-waypoint-anchor={`${p.clipId}:${p.waypointId}`}
    >
      {p.isStart ? (
        p.editable ? (
          <span
            className="t3d-director-waypoint-start is-draggable"
            data-director-waypoint-start={p.clipId}
            data-director-start-handle={p.clipId}
            title={p.startHint}
            onPointerDown={p.onPointerDown}
          />
        ) : (
          <span className="t3d-director-waypoint-start" data-director-waypoint-start={p.clipId} />
        )
      ) : p.editable ? (
        <span
          className="t3d-director-waypoint-handle"
          data-director-waypoint={`${p.clipId}:${p.waypointId}`}
          title={p.hint}
          onPointerDown={p.onPointerDown}
          onContextMenu={p.onContextMenu}
        />
      ) : (
        <span className="t3d-director-waypoint-dot" />
      )}
      <span className="t3d-director-waypoint-label">
        {p.text}
        {p.warning ? (
          <span className="t3d-director-waypoint-chip" title={p.warning.detail} data-director-waypoint-warning="">
            {p.warning.text}
          </span>
        ) : null}
      </span>
    </div>
  )
}
