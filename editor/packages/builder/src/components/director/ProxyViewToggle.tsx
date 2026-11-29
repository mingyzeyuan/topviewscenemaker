// Topview Director 05.1-03 (D-06): the capsule-view toggle in the viewport tool group (the Path button's slot in
// director projects, Scene and Director, never Film). On, every character is drawn as the export's proxy figure in
// its identity colour; a view setting only (no undo entry, never saved, off at every open).
import { useProxyView } from '../../bridge/useDirectorWorkspace'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { Tooltip } from '../common/Tooltip'

function IconCapsule(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <circle cx="12" cy="5" r="2.5" />
      <rect x="8.5" y="9" width="7" height="12" rx="3.5" />
    </svg>
  )
}

export function ProxyViewToggle(): JSX.Element {
  const t = useT()
  const view = useProxyView()
  const label = t(view.on ? 'director.proxyView.hide' : 'director.proxyView.show')
  return (
    <Tooltip label={label} side="top">
      <button
        type="button"
        className={cx('t3d-gizmo-btn', 't3d-proxy-view-btn', view.on && 't3d-gizmo-btn-active')}
        data-proxy-view={view.on ? 'on' : 'off'}
        aria-pressed={view.on}
        aria-label={label}
        onClick={view.toggle}
      >
        <IconCapsule />
      </button>
    </Tooltip>
  )
}
