// Topview Director: Lock all props / Unlock all at the top of the Object panel (Phase 5.1 D-03). Lock all props
// locks every prop and primitive (not characters, cameras, groups or paths); Unlock all unlocks every node. Each
// is one undo step. A button is disabled when it would change nothing, in Film and when write-locked (readOnly).
// Locked nodes stay selectable from the rows below; the viewport skips them (D-01). 09-04: Insert template (CLI
// projects only) sits at the end of the row. 09-06: it moved to its own full-width line below the two lock buttons.
import { useDirector } from '../../bridge/DirectorContext'
import { useBulkLock } from '../../bridge/useDirectorWorkspace'
import { lockTargetIds } from '../../evaluate/director/studio/lock'
import { useT } from '../../locale'
import { Tooltip } from '../common/Tooltip'
import { TemplateInsertButton } from './TemplateInsertButton'

export function ObjectLockBar({ readOnly }: { readOnly: boolean }): JSX.Element {
  const t = useT()
  const { useStore } = useDirector()
  const doc = useStore((s) => s.doc)
  const bulk = useBulkLock()
  const nodes = doc?.content.nodes ?? []
  const canLock = !readOnly && lockTargetIds(nodes, 'props', true).length > 0
  const canUnlock = !readOnly && lockTargetIds(nodes, 'all', false).length > 0

  return (
    <div className="t3d-object-lock-bar">
      <div className="t3d-object-lock-row">
        <Tooltip label={t('director.lock.allPropsHint')} side="bottom">
          <button
            type="button"
            className="t3d-object-lock-btn"
            data-object-lock-props=""
            disabled={!canLock}
            onClick={() => bulk.lockAllProps(t('director.lock.undoLockProps'))}
          >
            {t('director.lock.allProps')}
          </button>
        </Tooltip>
        <button
          type="button"
          className="t3d-object-lock-btn"
          data-object-unlock-all=""
          disabled={!canUnlock}
          onClick={() => bulk.unlockAll(t('director.lock.undoUnlockAll'))}
        >
          {t('director.lock.unlockAll')}
        </button>
      </div>
      <TemplateInsertButton variant="lockbar" />
    </div>
  )
}
