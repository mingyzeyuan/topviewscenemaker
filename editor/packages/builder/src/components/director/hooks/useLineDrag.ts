// Topview Director: move or trim an action / dialogue block (D-04, SCRP-03). The body moves the line (duration kept),
// the edges trim it; every preview is the pure helper's clamped edit (moveLine / trimLine: never past a neighbour,
// at least one frame), so the block shows exactly what the drop writes. Drop = workspace.endDrag(), then one apply.
import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { ScriptClip } from '../../../contract/types'
import { moveLine, trimLine, type LineEdit } from '../../../evaluate/director/studio/lineEdits'
import { useT } from '../../../locale'
import { TRACK_INSET } from '../constants'
import type { TrackCtx } from '../types'
import { edgeAt } from '../utils'
import { useTrackPointer } from './useTrackPointer'

export type LineDragMode = 'move' | 'start' | 'end'

const frameOf = (time: unknown) => (typeof time === 'string' ? Number.parseInt(time, 10) : Number(time))

/** The previewed range of a line edit. */
export function rangeOf(edit: LineEdit): { start: number; end: number } {
  return { start: frameOf(edit.start), end: frameOf(edit.end) }
}

export function useLineDrag(ctx: TrackCtx, clip: ScriptClip, trackEl: () => HTMLElement | null, onSelect: () => void) {
  const t = useT()
  const [preview, setPreview] = useState<{ start: number; end: number } | null>(null)
  const press = useRef<{ mode: LineDragMode; el: HTMLElement | null; offset: number }>({ mode: 'move', el: null, offset: 0 })
  const { layout, bounds, workspace } = ctx

  const offsetOf = (el: HTMLElement | null) => {
    const track = trackEl()
    return el && track ? el.getBoundingClientRect().left - track.getBoundingClientRect().left : 0
  }

  const editFor = (x0: number, x: number): LineEdit => {
    const { mode, el, offset } = press.current
    const trackX = x + offsetOf(el)
    if (mode === 'move') {
      const delta = layout.pxPerFrame > 0 ? Math.round((trackX - (x0 + offset)) / layout.pxPerFrame) : 0
      return moveLine(ctx.doc, clip, delta)
    }
    const edge = edgeAt(layout.pxPerFrame, TRACK_INSET, trackX, bounds)
    return mode === 'start' ? trimLine(ctx.doc, clip, 'start', edge) : trimLine(ctx.doc, clip, 'end', edge - 1)
  }

  const pointer = useTrackPointer({
    onClick() {
      onSelect()
    },
    onDragStart() {
      if (ctx.locked || !workspace.beginDrag()) return false
      onSelect()
      return true
    },
    onDragMove(x0, x) {
      setPreview(rangeOf(editFor(x0, x)))
    },
    onDrop(x0, x) {
      const edit = editFor(x0, x)
      const { start, end } = rangeOf(edit)
      setPreview(null)
      workspace.endDrag()
      if (start === clip.frameStart && end === clip.frameEnd) return
      const label = press.current.mode === 'move' ? t('director.line.undo.move') : t('director.line.undo.trim')
      workspace.apply(label, [edit])
    },
    onCancel() {
      setPreview(null)
      workspace.endDrag()
    },
  })

  const down = (mode: LineDragMode) => (e: ReactPointerEvent<HTMLElement>) => {
    press.current = { mode, el: e.currentTarget, offset: offsetOf(e.currentTarget) }
    pointer.onPointerDown(e)
  }

  return { preview, onBody: down('move'), onStart: down('start'), onEnd: down('end') }
}
