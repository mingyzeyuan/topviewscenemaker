// Topview Director: text-labelled Undo / Redo (D-19). Mounted in the top bar for every workspace (Scene, Film,
// Director) and in the Director toolbar (D-10); both pairs run the session's one History, like Ctrl+Z /
// Ctrl+Shift+Z. Disabled when there is nothing to undo / redo, while write-locked or exporting, and before ready.
import { useDirector } from '../../bridge/DirectorContext'
import { useT } from '../../locale'
import { Tooltip } from '../common/Tooltip'
import { IconRedo, IconUndo } from '../film/icons'
import { isApplePlatform, modifierSymbol } from '../topbar/platform'

export function GlobalUndo({ tooltipSide = 'bottom' }: { tooltipSide?: 'top' | 'bottom' }): JSX.Element {
  const t = useT()
  const { useStore } = useDirector()
  const ready = useStore((s) => s.ready)
  const writeLocked = useStore((s) => s.writeLocked)
  const exporting = useStore((s) => s.exporting)
  const canUndo = useStore((s) => s.canUndo)
  const canRedo = useStore((s) => s.canRedo)
  const undo = useStore((s) => s.undo)
  const redo = useStore((s) => s.redo)
  const off = !ready || writeLocked || exporting
  const mod = modifierSymbol(isApplePlatform())

  return (
    <div className="t3d-global-undo" role="group" aria-label={`${t('director.history.undo')} / ${t('director.history.redo')}`}>
      <Tooltip label={t('director.history.undoHint', { keys: `${mod}+Z` })} side={tooltipSide}>
        <button
          type="button"
          className="t3d-global-undo-btn"
          data-global-undo=""
          disabled={off || !canUndo}
          onClick={() => undo()}
        >
          <IconUndo />
          <span>{t('director.history.undo')}</span>
        </button>
      </Tooltip>
      <Tooltip label={t('director.history.redoHint', { keys: `${mod}+Shift+Z` })} side={tooltipSide}>
        <button
          type="button"
          className="t3d-global-undo-btn"
          data-global-redo=""
          disabled={off || !canRedo}
          onClick={() => redo()}
        >
          <IconRedo />
          <span>{t('director.history.redo')}</span>
        </button>
      </Tooltip>
    </div>
  )
}
