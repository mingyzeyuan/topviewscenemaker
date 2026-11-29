// Topview Director: a Director-made camera clip (compiled move `<cutId>__move` or its D-18 hold `<cutId>__hold`) in
// the Scene timeline (D-17, round 1 item 8a). Same place and size as the upstream camera ClipBlock, but read-only: no
// drag, no trim, and it never sets the upstream clip selection, so Scene's Delete key and motion inspector cannot
// reach it (no data-clip-id either, so the timeline marquee skips it). A click opens a note to edit camera moves in
// the Director, with a button that opens the Director on the clip's cut and seeks to its start.
import { useState } from 'react'
import { useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import type { CameraMotionClip } from '../../contract/types'
import { HOLD_CLIP_SUFFIX, isDirectorHoldClip, isDirectorMoveClip } from '../../evaluate/director/camera/bake'
import { activeCutSequence } from '../../evaluate/director/cuts'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { DirectorMenu } from './DirectorMenu'

/** The cut a Director camera clip belongs to: the move's director.cutId, or the hold id without its suffix. */
function cutIdOf(clip: CameraMotionClip): string | null {
  if (isDirectorMoveClip(clip)) return clip.director.cutId
  if (isDirectorHoldClip(clip) && clip.id.endsWith(HOLD_CLIP_SUFFIX)) return clip.id.slice(0, -HOLD_CLIP_SUFFIX.length)
  return null
}

export function DirectorSceneClip({ clip, left, width }: { clip: CameraMotionClip; left: number; width: number }) {
  const t = useT()
  const workspace = useDirectorWorkspace()
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const hold = isDirectorHoldClip(clip)
  const label = hold ? t('director.sceneClip.hold') : t('director.sceneClip.move')

  const open = () => {
    const cutId = cutIdOf(clip)
    workspace.enter()
    if (!workspace.active || !cutId) return
    const doc = workspace.document
    const cut = doc ? activeCutSequence(doc)?.clips.find((c) => c.id === cutId) : undefined
    workspace.select(cut ? { kind: 'cut', id: cut.id } : null)
    workspace.seek(cut ? cut.sourceFrameStart : clip.frameStart)
  }

  return (
    <>
      <div
        className={cx('t3d-timeline-clip t3d-director-scene-clip', hold && 'is-hold')}
        style={{ left, width }}
        title={t('director.sceneClip.note')}
        aria-label={label}
        data-director-scene-clip={clip.id}
        data-frame-start={clip.frameStart}
        data-frame-end={clip.frameEnd}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.preventDefault()
          e.stopPropagation()
        }}
        onClick={(e) => {
          e.stopPropagation()
          // the Scene timeline sits at the bottom of the window: the note opens above the clip (director.css)
          setMenu({ x: e.clientX, y: e.currentTarget.getBoundingClientRect().top })
        }}
      >
        {label}
      </div>
      {menu ? (
        <DirectorMenu
          at={menu}
          note={t('director.sceneClip.note')}
          onClose={() => setMenu(null)}
          items={[{ key: 'open-director', label: t('director.sceneClip.open'), run: open }]}
        />
      ) : null}
    </>
  )
}
