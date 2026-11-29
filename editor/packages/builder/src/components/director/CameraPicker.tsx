// Topview Director: camera list popover (D-12) shared by the toolbar's Add shot and the cut row's + insert. One menu
// item per camera; outside pointerdown or Escape closes it (as the cut row's right-click menu does). Kept inside the
// window when the anchor is near the bottom edge.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useT } from '../../locale'

export interface CameraPickerProps {
  /** viewport coordinates of the menu's top-left corner */
  anchor: { x: number; y: number }
  /** [cameraId, name] in display order */
  cameras: readonly (readonly [string, string])[]
  disabledIds?: ReadonlySet<string>
  onPick: (cameraId: string) => void
  onClose: () => void
}

export function CameraPicker({ anchor, cameras, disabledIds, onPick, onClose }: CameraPickerProps) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(anchor.y)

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
  }, [anchor.y, cameras.length])

  return (
    <div
      ref={ref}
      className="t3d-dropdown-menu t3d-director-menu t3d-director-camera-picker"
      role="menu"
      aria-label={t('director.picker.title')}
      style={{ left: anchor.x, top }}
      data-director-camera-picker=""
    >
      <div className="t3d-director-picker-title">{t('director.picker.title')}</div>
      {cameras.length === 0 ? (
        <button type="button" role="menuitem" className="t3d-dropdown-option" disabled>
          {t('help.needCamera')}
        </button>
      ) : (
        cameras.map(([id, name]) => (
          <button
            key={id}
            type="button"
            role="menuitem"
            className="t3d-dropdown-option"
            disabled={disabledIds?.has(id) ?? false}
            data-director-camera-option={id}
            onClick={() => {
              onClose()
              onPick(id)
            }}
          >
            {name}
          </button>
        ))
      )}
    </div>
  )
}
