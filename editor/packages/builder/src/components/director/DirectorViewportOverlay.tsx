// Topview Director: layer over the viewport canvas (waypoint labels, speech bubbles and the view badge go here).
// The layer ignores the pointer; children that need it opt in. Nothing renders while the Director is inactive.
// 05-11 view badge: "Cut · <camera> · Shot <n>" for the cut under the playhead, or "Free".
// 05-14 paths (Free view only; Cut view looks through the cut's camera): waypoint labels and handles, and the
// add-path hint with a Done button while add mode is on.
// 05-17: speech bubbles and the subtitle bar (Cut and Free view; hidden with the Lines toggle).
import { useState } from 'react'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorState, useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { useT } from '../../locale'
import { SpeechBubbles } from './SpeechBubbles'
import { WaypointLabels } from './WaypointLabels'

export function DirectorViewportOverlay() {
  const t = useT()
  const { useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const [layer, setLayer] = useState<HTMLDivElement | null>(null)
  const active = useDirectorState((w) => w.active)
  const view = useDirectorState((w) => w.view)
  const index = useDirectorState((w) => w.currentShot?.index ?? 0)
  const camera = useDirectorState((w) => (w.currentShot ? w.currentShot.cameraName ?? w.currentShot.cameraId : ''))
  const addFor = useDirectorState((w) => w.pathMode?.character ?? null)
  const doc = useStore((s) => s.doc)
  if (!active) return null
  const addNode = addFor ? doc?.content.nodes.find((n) => n.id === addFor) : null
  const addName = addNode ? (typeof addNode.name === 'string' && addNode.name ? addNode.name : addNode.id) : ''
  const label = view === 'free'
    ? t('director.overlay.free')
    : index > 0
      ? t('director.overlay.cut', { camera, index: String(index) })
      : t('director.overlay.cutNone')
  const container = layer?.parentElement ?? null
  return (
    <div ref={setLayer} className="t3d-director-overlay" data-director-overlay="">
      <div className="t3d-director-badge" data-director-badge={view}>{label}</div>
      {view === 'free' ? <WaypointLabels container={container} /> : null}
      <SpeechBubbles container={container} />
      {view === 'free' && addFor ? (
        <div className="t3d-look-at-prompt t3d-director-path-hint" role="status" data-director-path-add={addFor} onPointerDown={(e) => e.stopPropagation()}>
          <span>{t('director.path.addHint', { name: addName })}</span>
          <button type="button" className="t3d-hint-action" onClick={() => workspace.finishAddPath()}>
            {t('director.path.addDone')}
          </button>
        </div>
      ) : null}
    </div>
  )
}
