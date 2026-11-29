// Topview Director: the Director section shown above the upstream character inspector while the Director is active
// (D-09 "set in Studio"): the identity colour row, a one-line path summary and "+ Add path" (05-13 add mode). The
// upstream "Material" colour below stays separate; the hint in the colour row says what the identity colour marks.
import type { DirectorDocument } from '../../contract/types'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { characterColors } from '../../evaluate/director/colors'
import { secondsLabel } from '../../evaluate/director/studio/pathView'
import { useT } from '../../locale'
import { InspectorSection } from '../inspector/PosePanel'
import { IdentityColorRow } from './IdentityColorRow'

export function CharacterDirectorSection({ doc, nodeId }: { doc: DirectorDocument; nodeId: string }) {
  const t = useT()
  const { useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const writeLocked = useStore((s) => s.writeLocked)
  const exporting = useStore((s) => s.exporting)
  const color = characterColors(doc).get(nodeId)
  if (!color) return null
  const off = writeLocked || exporting
  const fps = doc.content.timeline.fps
  const clip = (doc.content.timeline.animation.waypointPathClips ?? []).find((c) => c?.target?.nodeId === nodeId)

  return (
    <div className="t3d-director-character-section" data-director-character-section={nodeId}>
      <InspectorSection title={t('director.identity.section')} collapsible={false}>
        <IdentityColorRow nodeId={nodeId} color={color} disabled={off} />
        <div className="t3d-inspector-row">
          <span>{t('director.lane.path')}</span>
          <em data-director-path-summary="">
            {clip
              ? t('director.identity.pathSummary', {
                count: String(clip.waypoints.length),
                start: secondsLabel(clip.frameStart / fps),
                end: secondsLabel(clip.frameEnd / fps),
              })
              : t('director.identity.noPath')}
          </em>
        </div>
        <button
          type="button"
          className="t3d-inspector-action"
          disabled={off}
          data-director-start-path={nodeId}
          onClick={() => workspace.startAddPath(nodeId)}
        >
          {clip ? t('director.identity.extendPath') : t('director.lane.addPath')}
        </button>
      </InspectorSection>
    </div>
  )
}
