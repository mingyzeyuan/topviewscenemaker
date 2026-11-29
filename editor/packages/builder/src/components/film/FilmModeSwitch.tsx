// Modified in Topview Director (fork of Topview 3D Builder), 2026.
import { Tooltip } from '../common/Tooltip'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorState, useDirectorWorkspace, useIsDirectorProject } from '../../bridge/useDirectorWorkspace'
import { useT } from '../../locale'
import type { WorkspaceMode } from '../../stores/types'
import { cx } from '../common/cx'

export function FilmModeSwitch({ disabled }: { disabled?: boolean }) {
  const t = useT()
  const { useStore } = useDirector()
  const mode = useStore((s) => s.workspaceMode)
  const setWorkspaceMode = useStore((s) => s.setWorkspaceMode)
  const director = useDirectorWorkspace()
  const directorActive = useDirectorState((w) => w.active)
  // D-16: director projects show Scene and Director only (the filmMode tutorial anchor goes with Film)
  const values = useIsDirectorProject() ? (['scene', 'director'] as const) : (['scene', 'film', 'director'] as const)

  return (
    <div className="t3d-film-mode" role="radiogroup" aria-label={t('film.mode')}>
      {values.map((value: WorkspaceMode | 'director') => {
        const checked = value === 'director' ? directorActive : !directorActive && mode === value
        const label = value === 'director' ? t('director.mode') : t(value === 'scene' ? 'film.modeScene' : 'film.modeFilm')
        return (
          <Tooltip key={value} label={disabled ? t('help.exporting') : value === 'film' ? t('help.filmMode') : ''} side="top" variant="description">
            <button
              type="button"
              role="radio"
              aria-label={label}
              aria-checked={checked}
              className={cx('t3d-film-mode-btn', checked && 'is-active')}
              disabled={disabled}
              data-tutorial-anchor={value === 'film' ? 'filmMode' : undefined}
              data-director-mode={value === 'director' ? '' : undefined}
              data-mode-option={value}
              onClick={() => {
                if (value === 'director') director.enter()
                else if (directorActive) director.leave(value)
                else setWorkspaceMode(value)
              }}
            >
              {label}
            </button>
          </Tooltip>
        )
      })}
    </div>
  )
}
