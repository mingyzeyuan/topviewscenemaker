// Topview Director: one lane per character (SCRP-02, D-03). The name column holds the identity-colour chip and the
// name (click = upstream node selection, so the gizmo and the inspector follow, with the Director section on top);
// the path row shows the waypoint timing; the action and dialogue rows (05-16) follow under it.
import type { WaypointPathClip } from '../../contract/types'
import { useDirector } from '../../bridge/DirectorContext'
import { useT } from '../../locale'
import { buildNodeSelection } from '../../stores/nodeSelection'
import { cx } from '../common/cx'
import { LEFT_W, ROW_HEIGHTS } from './constants'
import { PathRow } from './PathRow'
import { ScriptRows } from './ScriptRows'
import type { DirectorSelectionView, TrackCtx } from './types'

export interface CastMember {
  nodeId: string
  name: string
  color: string
}

export function CharacterLane({
  ctx,
  member,
  clip,
  selection,
  nodeSelected,
}: {
  ctx: TrackCtx
  member: CastMember
  clip: WaypointPathClip | null
  selection: DirectorSelectionView
  nodeSelected: boolean
}) {
  const t = useT()
  const { useStore } = useDirector()
  const { select, openInspector } = useStore()
  const style = { ['--t3d-identity' as string]: member.color }

  return (
    <div className="t3d-director-character" style={style} data-director-character-lane={member.nodeId}>
      <div className="t3d-director-row" style={{ height: ROW_HEIGHTS.path }}>
        <div className="t3d-director-row-name t3d-director-cast-name" style={{ width: LEFT_W }}>
          <button
            type="button"
            className={cx('t3d-director-cast-button', nodeSelected && 'is-selected')}
            title={member.name}
            data-director-character={member.nodeId}
            onClick={() => {
              ctx.workspace.select(null)
              select(buildNodeSelection([member.nodeId]))
              openInspector()
            }}
          >
            <span className="t3d-director-chip" aria-hidden />
            <span className="t3d-director-cut-name">{member.name}</span>
          </button>
          <span className="t3d-director-row-kind">{t('director.lane.path')}</span>
        </div>
        <PathRow ctx={ctx} nodeId={member.nodeId} clip={clip} selection={selection} />
      </div>
      <ScriptRows ctx={ctx} nodeId={member.nodeId} selection={selection} />
    </div>
  )
}
