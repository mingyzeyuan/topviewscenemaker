// Topview Director: cut inspector (D-08, SHOT-03). Selecting a cut shows its camera (re-assign), the shot note
// (angle dropdown, intent text), the move fields valid for its kind (MoveFields) and the move status as
// `director show` reports it, with Recompile for a clip the sync keeps (Scene-trimmed, out of date, missing,
// deleted in Studio). Every change is one `cut` or `move` edit through workspace.apply; intent typing merges per cut.
// 05-23 (D-15): shot size and move kind moved to DirectorSideTop, above the camera preview; keptSpec lives in utils.
import { useEffect, useState } from 'react'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorState, useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { activeCutSequence, SHOT_ANGLES } from '../../evaluate/director/cuts'
import type { DirectorCut, ShotMove } from '../../evaluate/director/cuts'
import { useT } from '../../locale'
import { Dropdown } from '../common/Dropdown'
import { InspectorSection } from '../inspector/PosePanel'
import { MoveFields } from './MoveFields'
import { cameraNames } from './utils'

export { keptSpec } from './utils'

/** Recompile is offered where the sync would keep or skip the clip; not for locked cameras or static cuts. */
const RECOMPILE = ['edited', 'out-of-sync', 'missing', 'deleted-in-studio']

type Spec = Record<string, unknown>

export function CutInspector({ cutId }: { cutId: string }) {
  const t = useT()
  const { useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const doc = useStore((s) => s.doc)
  const writeLocked = useStore((s) => s.writeLocked)
  const exporting = useStore((s) => s.exporting)
  const status = useDirectorState((w) => w.cutMoveStatus(cutId).status)
  const warning = useDirectorState((w) => w.cutMoveStatus(cutId).warning)
  const clips = (doc ? activeCutSequence(doc)?.clips ?? [] : []) as DirectorCut[]
  const index = clips.findIndex((c) => c.id === cutId)
  const cut = clips[index]
  const intent = cut?.director?.shot?.intent ?? ''
  const [draft, setDraft] = useState(intent)
  useEffect(() => setDraft(intent), [cutId, intent])
  if (!doc || !cut) return null

  const off = writeLocked || exporting
  const shot = cut.director?.shot ?? {}
  const kind: ShotMove = shot.move ?? 'static'
  const spec = (cut.director?.move ?? {}) as Spec
  const names = cameraNames(doc)
  const apply = (label: string, edits: unknown[], mergeKey?: string) => workspace.apply(label, edits, mergeKey ? { mergeKey } : {})
  const noteEdit = (note: Record<string, string>) => apply(t('director.edit.shotNote'), [{ op: 'cut', id: cut.id, shot: note }])
  const options = (values: readonly string[], prefix: string) => [
    { value: '', label: t('director.inspector.unset'), disabled: true },
    ...values.map((value) => ({ value, label: t(`${prefix}.${value}`) })),
  ]
  const fps = doc.content.timeline.fps

  return (
    <div className="t3d-inspector t3d-director-cut-inspector" data-director-cut-inspector={cut.id}>
      <div className="t3d-inspector-title">
        <span className="t3d-inspector-title-text">{t('director.inspector.title', { index: String(index + 1) })}</span>
      </div>
      <div className="t3d-director-cut-range">
        {t('director.inspector.range', {
          start: String(cut.sourceFrameStart),
          end: String(cut.sourceFrameEnd),
          seconds: ((cut.sourceFrameEnd - cut.sourceFrameStart + 1) / fps).toFixed(1),
        })}
      </div>
      <InspectorSection title={t('director.inspector.shot')} collapsible={false}>
        <div className="t3d-inspector-row">
          <span>{t('director.inspector.camera')}</span>
          <Dropdown
            value={cut.cameraNodeId}
            options={[...names].map(([value, label]) => ({ value, label }))}
            disabled={off}
            ariaLabel={t('director.inspector.camera')}
            onChange={(camera) => {
              if (camera !== cut.cameraNodeId) apply(t('director.edit.reassign'), [{ op: 'cut', id: cut.id, camera }])
            }}
          />
        </div>
        <div className="t3d-inspector-row">
          <span>{t('director.inspector.angle')}</span>
          <Dropdown
            value={shot.angle ?? ''}
            options={options(SHOT_ANGLES, 'director.shotAngle')}
            disabled={off}
            ariaLabel={t('director.inspector.angle')}
            onChange={(angle) => angle !== shot.angle && noteEdit({ angle })}
          />
        </div>
        <label className="t3d-director-intent">
          <span>{t('director.inspector.intent')}</span>
          <textarea
            className="t3d-director-field-input"
            rows={3}
            value={draft}
            disabled={off}
            placeholder={t('director.inspector.intentPlaceholder')}
            data-director-intent=""
            onChange={(e) => {
              const text = e.currentTarget.value
              setDraft(text)
              apply(t('director.edit.shotNote'), [{ op: 'cut', id: cut.id, shot: { intent: text } }], `director-cut-intent:${cut.id}`)
            }}
          />
        </label>
      </InspectorSection>
      <InspectorSection title={t('director.inspector.moveSection')} collapsible={false}>
        {kind === 'static' ? null : (
          <MoveFields
            doc={doc}
            kind={kind}
            spec={spec}
            disabled={off}
            onChange={(next) => apply(t('director.edit.moveEdit'), [{ op: 'move', cut: cut.id, move: kind, ...next }])}
          />
        )}
        <div className="t3d-director-move-status" data-director-move-status={status}>
          <span>{t(`director.moveStatus.${status}`)}</span>
          {warning ? <span className="t3d-director-move-warning" title={warning}>{t('director.inspector.warning', { message: warning })}</span> : null}
        </div>
        {RECOMPILE.includes(status) ? (
          <button
            type="button"
            className="t3d-inspector-action t3d-director-recompile"
            title={t('director.inspector.recompileHint')}
            disabled={off}
            data-director-recompile=""
            onClick={() => apply(t('director.edit.recompile'), [{ op: 'move', cut: cut.id, move: kind, ...spec }])}
          >
            {t('director.inspector.recompile')}
          </button>
        ) : null}
      </InspectorSection>
    </div>
  )
}
