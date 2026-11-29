// Topview Director: waypoint inspector (D-03, PATH-05). Position (x, z), arrival time in seconds snapped to
// frames, and the stop facing (none, toward a character or prop, or a fixed angle). Every field commits once (on
// release / Enter) as one `path` edit built by the 05-13 helpers, which clamp times exactly as the lane drag does.
// 05-23 (D-14): the Wait (s) field moved to DirectorSideTop, the first control above the camera preview.
import type { WaypointFacing, WaypointPathClip } from '../../contract/types'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { moveWaypoint, retimeWaypoint, setWaypointFacing } from '../../evaluate/director/studio/pathEdits'
import { secondsToFrame } from '../../evaluate/timecode'
import { useT } from '../../locale'
import { Dropdown } from '../common/Dropdown'
import { ScrubNumberInput } from '../common/ScrubNumberInput'
import { InspectorSection } from '../inspector/PosePanel'

const FACING_TARGETS = new Set(['character', 'prop', 'primitive'])

function facingValue(facing: WaypointFacing | undefined): string {
  if (!facing) return 'none'
  return facing.kind === 'node' ? `node:${facing.nodeId}` : 'angle'
}

export function WaypointInspector({ clip, waypointId }: { clip: WaypointPathClip; waypointId: string }) {
  const t = useT()
  const { useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const doc = useStore((s) => s.doc)
  const writeLocked = useStore((s) => s.writeLocked)
  const exporting = useStore((s) => s.exporting)
  const index = clip.waypoints.findIndex((w) => w.id === waypointId)
  const w = clip.waypoints[index]
  if (!doc || !w) return null

  const off = writeLocked || exporting
  const fps = doc.content.timeline.fps
  const nodes = doc.content.nodes
  const owner = nodes.find((n) => n?.id === clip.target.nodeId)
  const ownerName = typeof owner?.name === 'string' && owner.name ? owner.name : clip.target.nodeId
  const isStop = (w.wait ?? 0) > 0 || index === clip.waypoints.length - 1
  const apply = (label: string, edit: unknown) => workspace.apply(label, [edit])
  const noop = () => {}
  const facingOptions = [
    { value: 'none', label: t('director.waypoint.facingNone') },
    { value: 'angle', label: t('director.waypoint.facingAngle') },
    ...nodes
      .filter((n) => n && FACING_TARGETS.has(n.type) && n.id !== clip.target.nodeId)
      .map((n) => ({
        value: `node:${n.id}`,
        label: t('director.waypoint.facingNode', { name: typeof n.name === 'string' && n.name ? n.name : n.id }),
      })),
  ]

  return (
    <div className="t3d-inspector t3d-director-waypoint-inspector" data-director-waypoint-inspector={`${clip.id}:${w.id}`}>
      <div className="t3d-inspector-title">
        <span className="t3d-inspector-title-text">
          {t('director.waypoint.title', { index: String(index + 1), name: ownerName })}
        </span>
      </div>
      <InspectorSection title={t('director.waypoint.place')} collapsible={false}>
        <div className="t3d-inspector-row">
          <span>X</span>
          <ScrubNumberInput
            value={w.x}
            step={0.05}
            precision={2}
            disabled={off}
            ariaLabel="X"
            commitOnRelease
            onChange={noop}
            onCommit={(x) => apply(t('director.path.undo.move'), moveWaypoint(clip, w.id, x, w.z))}
          />
        </div>
        <div className="t3d-inspector-row">
          <span>Z</span>
          <ScrubNumberInput
            value={w.z}
            step={0.05}
            precision={2}
            disabled={off}
            ariaLabel="Z"
            commitOnRelease
            onChange={noop}
            onCommit={(z) => apply(t('director.path.undo.move'), moveWaypoint(clip, w.id, w.x, z))}
          />
        </div>
      </InspectorSection>
      <InspectorSection title={t('director.waypoint.timing')} collapsible={false}>
        <div className="t3d-inspector-row">
          <span>{t('director.waypoint.arrival')}</span>
          <ScrubNumberInput
            value={w.frame / fps}
            step={1 / fps}
            precision={2}
            min={0}
            disabled={off}
            ariaLabel={t('director.waypoint.arrival')}
            commitOnRelease
            onChange={noop}
            onCommit={(s) => apply(t('director.path.undo.retime'), retimeWaypoint(clip, w.id, secondsToFrame(s, fps)))}
          />
        </div>
        <div className="t3d-director-hint">
          {t('director.waypoint.frames', { arrival: String(w.frame), wait: String(w.wait ?? 0) })}
        </div>
      </InspectorSection>
      <InspectorSection title={t('director.waypoint.facing')} collapsible={false}>
        <div className="t3d-inspector-row">
          <span>{t('director.waypoint.facing')}</span>
          <Dropdown
            value={facingValue(w.facing)}
            options={facingOptions}
            disabled={off}
            ariaLabel={t('director.waypoint.facing')}
            onChange={(value) => {
              if (value === facingValue(w.facing)) return
              const facing: WaypointFacing | null = value === 'none'
                ? null
                : value === 'angle'
                  ? { kind: 'angle', yaw: 0 }
                  : { kind: 'node', nodeId: value.slice('node:'.length) }
              apply(t('director.path.undo.facing'), setWaypointFacing(clip, w.id, facing))
            }}
          />
        </div>
        {w.facing?.kind === 'angle' ? (
          <div className="t3d-inspector-row">
            <span>{t('director.waypoint.yaw')}</span>
            <ScrubNumberInput
              value={w.facing.yaw}
              step={1}
              precision={0}
              disabled={off}
              ariaLabel={t('director.waypoint.yaw')}
              commitOnRelease
              onChange={noop}
              onCommit={(yaw) => apply(t('director.path.undo.facing'), setWaypointFacing(clip, w.id, { kind: 'angle', yaw }))}
            />
          </div>
        ) : null}
        {isStop ? null : <div className="t3d-director-hint">{t('director.waypoint.facingHint')}</div>}
      </InspectorSection>
    </div>
  )
}
