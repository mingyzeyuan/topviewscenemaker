// Topview Director: right-hand inspector while the Director is active. Routes the Director selection to its panel
// (05-12 cut, 05-15 waypoint, 05-16 line inspector); with no Director selection, or an item that no longer exists,
// it is the upstream inspector exactly as Layout renders it in Scene mode. A single upstream character selection
// gets the Director section (identity colour, path) above the unchanged upstream character inspector.
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorState } from '../../bridge/useDirectorWorkspace'
import type { DirectorDocument } from '../../contract/types'
import { activeCutSequence } from '../../evaluate/director/cuts'
import { nodeIdsOf } from '../../stores/nodeSelection'
import { Inspector } from '../inspector'
import { CharacterDirectorSection } from './CharacterDirectorSection'
import { CutInspector } from './CutInspector'
import { LineInspector } from './LineInspector'
import { WaypointInspector } from './WaypointInspector'

export function DirectorInspector() {
  const { useStore } = useDirector()
  const doc = useStore((s) => s.doc)
  const kind = useDirectorState((w) => w.selection?.kind ?? null)
  const id = useDirectorState((w) => (w.selection && 'id' in w.selection ? w.selection.id : null))
  const waypoint = useDirectorState((w) => (w.selection?.kind === 'waypoint' ? `${w.selection.clipId}:${w.selection.waypointId}` : null))
  switch (kind) {
    case 'cut':
      if (id && doc && activeCutSequence(doc)?.clips.some((c) => c.id === id)) return <CutInspector cutId={id} />
      return <UpstreamInspector doc={doc} />
    case 'line': {
      const clip = id ? doc?.content.timeline.animation.scriptClips?.find((c) => c.id === id) : undefined
      if (clip) return <LineInspector key={clip.id} clip={clip} />
      return <UpstreamInspector doc={doc} />
    }
    case 'waypoint': {
      const [clipId, waypointId] = (waypoint ?? '').split(':')
      const clip = doc?.content.timeline.animation.waypointPathClips?.find((c) => c.id === clipId)
      if (clip && clip.waypoints.some((w) => w.id === waypointId)) {
        return <WaypointInspector key={waypoint} clip={clip} waypointId={waypointId} />
      }
      return <UpstreamInspector doc={doc} />
    }
    default:
      return <UpstreamInspector doc={doc} />
  }
}

/** The upstream inspector; one selected character gets the Director section on top (one scroll area). */
function UpstreamInspector({ doc }: { doc: DirectorDocument | null }) {
  const { useStore } = useDirector()
  const selection = useStore((s) => s.selection)
  const ids = nodeIdsOf(selection)
  const node = doc && ids.length === 1 ? doc.content.nodes.find((n) => n?.id === ids[0]) : null
  if (!doc || node?.type !== 'character') return <Inspector />
  return (
    <div className="t3d-director-character-inspector">
      <CharacterDirectorSection doc={doc} nodeId={node.id} />
      <Inspector />
    </div>
  )
}
