// Topview Director: shot size / camera move menu opened from a cut block's label (round 1, D-15). Two groups, the
// current values checked; a pick is one workspace.apply with the same edit as the side-top slot and the inspector
// (shotSizeEdit / moveKindEdit), then the menu closes. Outside pointerdown or Escape closes it (as CameraPicker).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { SHOT_MOVES, SHOT_SIZES } from '../../evaluate/director/cuts'
import type { DirectorCut, ShotMove } from '../../evaluate/director/cuts'
import { useT } from '../../locale'
import { moveKindEdit, shotSizeEdit } from './utils'

export interface ShotMenuProps {
  /** viewport coordinates of the menu's top-left corner */
  anchor: { x: number; y: number }
  cut: DirectorCut
  onClose: () => void
}

export function ShotMenu({ anchor, cut, onClose }: ShotMenuProps) {
  const t = useT()
  const workspace = useDirectorWorkspace()
  const ref = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(anchor.y)
  const size = cut.director?.shot?.size
  const move: ShotMove = cut.director?.shot?.move ?? 'static'

  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [onClose])

  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 0
    setTop(Math.max(4, Math.min(anchor.y, window.innerHeight - h - 4)))
  }, [anchor.y])

  const pick = (label: string, edit: Record<string, unknown>) => {
    onClose()
    workspace.apply(label, [edit])
  }

  return (
    <div
      ref={ref}
      className="t3d-dropdown-menu t3d-director-menu t3d-director-shot-menu"
      role="menu"
      style={{ left: anchor.x, top }}
      data-director-shot-menu={cut.id}
    >
      <div className="t3d-director-picker-title">{t('director.shotMenu.size')}</div>
      {SHOT_SIZES.map((value) => (
        <button
          key={`size-${value}`}
          type="button"
          role="menuitemradio"
          aria-checked={value === size}
          className="t3d-dropdown-option"
          data-director-shot-option={`size:${value}`}
          onClick={() => (value === size ? onClose() : pick(t('director.edit.shotNote'), shotSizeEdit(cut, value)))}
        >
          {t(`director.shotSize.${value}`)}
        </button>
      ))}
      <div className="t3d-director-picker-title">{t('director.shotMenu.move')}</div>
      {SHOT_MOVES.map((value) => (
        <button
          key={`move-${value}`}
          type="button"
          role="menuitemradio"
          aria-checked={value === move}
          className="t3d-dropdown-option"
          data-director-shot-option={`move:${value}`}
          onClick={() => (value === move ? onClose() : pick(t('director.edit.moveEdit'), moveKindEdit(cut, value)))}
        >
          {t(`director.move.${value}`)}
        </button>
      ))}
    </div>
  )
}
