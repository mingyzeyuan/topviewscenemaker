// Topview Director: the line spoken at the playhead (D-05, SCRP-04). One speech bubble per speaking character above
// the head (upstream FloatingAnchor, placement 'above-label', identity-colour border) and a subtitle bar at the
// bottom centre ("Name: text", two lines at most) for voice-over lines and for speakers whose bubble does not fit
// (off screen, or the head too close to the top edge, as in a close-up). DOM only, so
// neither recordSequence nor the headless renderer ever sees it; shown while the Director is active and Lines is on.
// Cut view renders the program camera letterboxed: Stage projects into the whole container, so the anchor given to
// FloatingAnchor maps the rect into the letterbox of the current cut's camera (identity when not letterboxed). The
// frame is workspace.playhead (the engine 'frame' event does not fire during live-cut playback).
import { useEffect, useMemo, useRef, useState } from 'react'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorState, useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { cameraNumericAspect } from '../../contract/cameraAspect'
import type { DirectorDocument } from '../../contract/types'
import { linesAt, type SpeechLine } from '../../evaluate/director/studio/speech'
import { useT } from '../../locale'
import { FloatingAnchor } from '../viewport/FloatingAnchor'

interface Rect {
  left: number
  top: number
  width: number
  height: number
}

interface Anchor {
  projectNodeScreenRect(container: HTMLElement, nodeId: string): Rect | null
  projectCharacterLabelScreenRect?(container: HTMLElement, nodeId: string): Rect | null
}

/** The letterbox of `aspect` centred in a w x h container (Viewport.letterboxRect). */
function letterbox(w: number, h: number, aspect: number): Rect {
  let width = w
  let height = w / aspect
  if (height > h) {
    height = h
    width = h * aspect
  }
  return { left: (w - width) / 2, top: (h - height) / 2, width, height }
}

/** Container rect -> the same point inside the letterbox (the projection used the letterbox's aspect). */
function intoBox(rect: Rect | null, container: HTMLElement, aspect: number | null): Rect | null {
  if (!rect || !aspect) return rect
  const w = container.clientWidth
  const h = container.clientHeight
  if (w <= 0 || h <= 0) return rect
  const box = letterbox(w, h, aspect)
  const sx = box.width / w
  const sy = box.height / h
  return { left: box.left + rect.left * sx, top: box.top + rect.top * sy, width: rect.width * sx, height: rect.height * sy }
}

/** Room above the anchor for a one-line bubble; a speaker whose head is closer to the top edge gets the subtitle. */
const BUBBLE_ROOM_PX = 36

/** The bubble's anchor (top centre of the label or node rect) is inside the viewport with room above it. */
function bubbleFits(rect: Rect | null, container: HTMLElement): boolean {
  if (!rect || (rect.width < 1 && rect.height < 1)) return false
  const x = rect.left + rect.width / 2
  return x >= 0 && x <= container.clientWidth && rect.top >= BUBBLE_ROOM_PX && rect.top <= container.clientHeight
}

const keyOf = (lines: { bubbles: SpeechLine[]; subtitles: SpeechLine[] }) =>
  [...lines.bubbles, ...lines.subtitles].map((l) => `${l.id}\u0000${l.text}\u0000${l.color}`).join('\u0001')

export function SpeechBubbles({ container }: { container: HTMLElement | null }) {
  const t = useT()
  const { stage, useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const doc = useStore((s) => s.doc)
  const visible = useDirectorState((w) => w.linesVisible)
  const key = useDirectorState((w) => (doc && w.linesVisible ? keyOf(linesAt(doc, w.playhead)) : ''))
  // `key` changes exactly when the lines at the playhead do (no re-computation on every playback tick)
  const lines = useMemo(
    () => (doc && key ? linesAt(doc, workspace.playhead) : { bubbles: [], subtitles: [] }),
    [doc, key, workspace],
  )

  // Cut view with a shot under the playhead: the program camera is letterboxed to its own aspect.
  const anchor = useMemo<Anchor>(() => {
    const source = stage as unknown as Anchor
    const aspect = (c: HTMLElement) => programAspect(workspace, doc, c)
    return {
      projectNodeScreenRect: (c, id) => intoBox(source.projectNodeScreenRect(c, id), c, aspect(c)),
      projectCharacterLabelScreenRect: source.projectCharacterLabelScreenRect
        ? (c, id) => intoBox(source.projectCharacterLabelScreenRect!.call(stage, c, id), c, aspect(c))
        : undefined,
    }
  }, [stage, workspace, doc])

  const hidden = useHiddenSpeakers(anchor, container, lines.bubbles)
  if (!visible || !container) return null
  const bubbles = lines.bubbles.filter((b) => !hidden.has(b.nodeId))
  const subtitles = [...lines.subtitles, ...lines.bubbles.filter((b) => hidden.has(b.nodeId))].slice(0, 2)

  return (
    <>
      {bubbles.map((b) => (
        <FloatingAnchor key={b.id} stage={anchor} nodeId={b.nodeId} placement="above-label">
          <div className="t3d-director-bubble" style={{ ['--t3d-identity' as string]: b.color }} data-director-bubble={b.id}>
            {b.text}
          </div>
        </FloatingAnchor>
      ))}
      {subtitles.length > 0 ? (
        <div className="t3d-director-subtitles" data-director-subtitles="">
          {subtitles.map((s) => (
            <div key={s.id} className="t3d-director-subtitle" data-director-subtitle={s.id}>
              <span className="t3d-director-chip" style={{ ['--t3d-identity' as string]: s.color }} aria-hidden />
              <span className="t3d-director-subtitle-text">{t('director.speech.subtitle', { name: s.name, text: s.text })}</span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  )
}

/** Aspect of the current cut's camera in Cut view (program preview is on), else null (no letterbox). */
function programAspect(
  workspace: ReturnType<typeof useDirectorWorkspace>,
  doc: DirectorDocument | null,
  c: HTMLElement,
): number | null {
  const shot = workspace.view === 'cut' ? workspace.currentShot : null
  if (!shot || !doc) return null
  const node = doc.content.nodes.find((n) => n?.id === shot.cameraId)
  const w = c.clientWidth
  const h = c.clientHeight
  return cameraNumericAspect(node?.camera, doc.content.aspectRatio, w > 0 && h > 0 ? w / h : 16 / 9)
}

/** Speakers whose bubble cannot be placed (not projected, off screen, or no room above), checked every frame. */
function useHiddenSpeakers(anchor: Anchor, container: HTMLElement | null, bubbles: SpeechLine[]): Set<string> {
  const [hidden, setHidden] = useState<Set<string>>(() => new Set())
  const last = useRef('')
  const ids = bubbles.map((b) => b.nodeId).join('\u0000')
  useEffect(() => {
    if (!container || !ids) {
      if (last.current !== '') {
        last.current = ''
        setHidden(new Set())
      }
      return
    }
    const nodeIds = ids.split('\u0000')
    let raf = 0
    const tick = () => {
      const off = nodeIds.filter((id) => {
        const rect = anchor.projectCharacterLabelScreenRect?.(container, id) ?? anchor.projectNodeScreenRect(container, id)
        return !bubbleFits(rect, container)
      })
      const next = off.join('\u0000')
      if (next !== last.current) {
        last.current = next
        setHidden(new Set(off))
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [anchor, container, ids])
  return hidden
}
