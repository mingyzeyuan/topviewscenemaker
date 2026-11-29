// Topview Director: quick fields at the top of the right panel, above the camera preview (round 1, D-14 / D-15).
// A selected cut shows its shot size and camera move (the same Dropdowns and edits as the cut inspector had); a
// selected waypoint shows its Wait (s). Renders nothing for any other selection or for an item that no longer
// exists. Layout.tsx mounts it with one line while the Director is active; the inspector below keeps the rest.
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorState, useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import type { DirectorDocument, WaypointPathClip } from '../../contract/types'
import { SHOT_MOVES, SHOT_SIZES } from '../../evaluate/director/cuts'
import type { ShotMove } from '../../evaluate/director/cuts'
import { setWaypointWait } from '../../evaluate/director/studio/pathEdits'
import { secondsToFrame } from '../../evaluate/timecode'
import { useT } from '../../locale'
import { Dropdown } from '../common/Dropdown'
import { ScrubNumberInput } from '../common/ScrubNumberInput'
import { cutsOf, moveKindEdit, shotSizeEdit } from './utils'

export function DirectorSideTop() {
  const { useStore } = useDirector()
  const doc = useStore((s) => s.doc)
  const kind = useDirectorState((w) => w.selection?.kind ?? null)
  const id = useDirectorState((w) => (w.selection?.kind === 'cut' ? w.selection.id : null))
  const waypoint = useDirectorState((w) => (w.selection?.kind === 'waypoint' ? `${w.selection.clipId}:${w.selection.waypointId}` : null))
  if (!doc) return null
  if (kind === 'cut' && id) return <CutTop doc={doc} cutId={id} />
  if (kind === 'waypoint' && waypoint) {
    const [clipId, waypointId] = waypoint.split(':')
    const clip = doc.content.timeline.animation.waypointPathClips?.find((c) => c.id === clipId)
    if (clip && clip.waypoints.some((w) => w.id === waypointId)) {
      return <WaypointTop key={waypoint} doc={doc} clip={clip} waypointId={waypointId} />
    }
  }
  return null
}

function CutTop({ doc, cutId }: { doc: DirectorDocument; cutId: string }) {
  const t = useT()
  const { useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const off = useStore((s) => s.writeLocked || s.exporting)
  const cuts = cutsOf(doc)
  const index = cuts.findIndex((c) => c.id === cutId)
  const cut = cuts[index]
  if (!cut) return null
  const shot = cut.director?.shot ?? {}
  const kind: ShotMove = shot.move ?? 'static'

  return (
    <div className="t3d-director-side-top" data-director-side-top="cut">
      <div className="t3d-director-side-top-title">{t('director.inspector.title', { index: String(index + 1) })}</div>
      <div className="t3d-inspector-row">
        <span>{t('director.inspector.size')}</span>
        <Dropdown
          value={shot.size ?? ''}
          options={[
            { value: '', label: t('director.inspector.unset'), disabled: true },
            ...SHOT_SIZES.map((value) => ({ value, label: t(`director.shotSize.${value}`) })),
          ]}
          disabled={off}
          ariaLabel={t('director.inspector.size')}
          onChange={(size) => {
            if (size !== shot.size) workspace.apply(t('director.edit.shotNote'), [shotSizeEdit(cut, size)])
          }}
        />
      </div>
      <div className="t3d-inspector-row">
        <span>{t('director.inspector.move')}</span>
        <Dropdown
          value={kind}
          options={SHOT_MOVES.map((value) => ({ value, label: t(`director.move.${value}`) }))}
          disabled={off}
          ariaLabel={t('director.inspector.move')}
          onChange={(next) => {
            if (next !== kind) workspace.apply(t('director.edit.moveEdit'), [moveKindEdit(cut, next as ShotMove)])
          }}
        />
      </div>
    </div>
  )
}

function WaypointTop({ doc, clip, waypointId }: { doc: DirectorDocument; clip: WaypointPathClip; waypointId: string }) {
  const t = useT()
  const { useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const off = useStore((s) => s.writeLocked || s.exporting)
  const index = clip.waypoints.findIndex((w) => w.id === waypointId)
  const w = clip.waypoints[index]
  if (!w) return null
  const fps = doc.content.timeline.fps
  const owner = doc.content.nodes.find((n) => n?.id === clip.target.nodeId)
  const ownerName = typeof owner?.name === 'string' && owner.name ? owner.name : clip.target.nodeId

  return (
    <div className="t3d-director-side-top" data-director-side-top="waypoint">
      <div className="t3d-director-side-top-title">
        {t('director.sideTop.waypoint', { name: `${index + 1} · ${ownerName}` })}
      </div>
      <div className="t3d-inspector-row" data-director-wait="">
        <span>{t('director.waypoint.wait')}</span>
        <ScrubNumberInput
          value={(w.wait ?? 0) / fps}
          step={1 / fps}
          precision={2}
          min={0}
          disabled={off}
          ariaLabel={t('director.waypoint.wait')}
          commitOnRelease
          onChange={() => {}}
          onCommit={(s) => workspace.apply(t('director.path.undo.wait'), [setWaypointWait(clip, w.id, secondsToFrame(s, fps))])}
        />
      </div>
    </div>
  )
}
