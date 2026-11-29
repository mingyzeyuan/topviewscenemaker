// Topview Director: a small context menu at the pointer (05-24, D-14), shared by the waypoint handles in the 3D view
// and the waypoint diamonds on the lane. Fixed position, so it must not sit inside a transformed element (the
// waypoint anchors are moved by transform). A pointer-down outside it or Escape closes it; an item closes it first,
// then runs. Items carry data-director-menu=<key>.
// 05-26 (D-17): an optional note above the items (the Scene note on Director camera clips).
import { useEffect, useRef } from 'react'

export interface DirectorMenuItem {
  key: string
  label: string
  disabled?: boolean
  run(): void
}

export function DirectorMenu({ at, items, onClose, note }: {
  at: { x: number; y: number }
  items: DirectorMenuItem[]
  onClose(): void
  note?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close.current()
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [])

  return (
    <div
      ref={ref}
      className={note ? 't3d-dropdown-menu t3d-director-menu t3d-director-scene-note' : 't3d-dropdown-menu t3d-director-menu'}
      role="menu"
      style={{ left: at.x, top: at.y }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {note ? <div className="t3d-director-scene-note-text" data-director-menu-note="">{note}</div> : null}
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          className="t3d-dropdown-option"
          disabled={item.disabled}
          data-director-menu={item.key}
          onClick={() => {
            close.current()
            item.run()
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
