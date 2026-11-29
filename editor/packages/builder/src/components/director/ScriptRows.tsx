// Topview Director: a character's action and dialogue rows (D-04, SCRP-02/03). Blocks per lane (LineBlock); a drag on
// empty row space draws a new range clamped to the free gap under the press, then an inline text field appears
// there: Enter (or leaving the field with text) adds the line, Escape cancels, empty text never commits. A click
// on empty space seeks. The new line is selected so the inspector opens on it.
import { useEffect, useRef, useState } from 'react'
import type { ScriptClip } from '../../contract/types'
import { addLine, freeGap, laneClips, type LineKind } from '../../evaluate/director/studio/lineEdits'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { LEFT_W, ROW_HEIGHTS, TRACK_INSET } from './constants'
import { useTrackPointer } from './hooks/useTrackPointer'
import { LineBlock } from './LineBlock'
import type { DirectorSelectionView, TrackCtx } from './types'
import { edgeAt, rangeOfEdges } from './utils'

const KINDS: LineKind[] = ['action', 'dialogue']

export function ScriptRows({ ctx, nodeId, selection }: { ctx: TrackCtx; nodeId: string; selection: DirectorSelectionView }) {
  return (
    <>
      {KINDS.map((kind) => (
        <ScriptRow key={kind} ctx={ctx} nodeId={nodeId} kind={kind} selection={selection} />
      ))}
    </>
  )
}

type Range = { start: number; end: number }

function ScriptRow({ ctx, nodeId, kind, selection }: {
  ctx: TrackCtx
  nodeId: string
  kind: LineKind
  selection: DirectorSelectionView
}) {
  const t = useT()
  const trackRef = useRef<HTMLDivElement>(null)
  const [ghost, setGhost] = useState<Range | null>(null)
  const [pending, setPending] = useState<Range | null>(null)
  const { layout, bounds, workspace } = ctx
  const clips: ScriptClip[] = laneClips(ctx.doc, nodeId, kind)

  const frameUnder = (x: number) =>
    layout.pxPerFrame > 0 ? Math.floor((x - TRACK_INSET) / layout.pxPerFrame) + bounds.first : bounds.first
  /** the drawn range, clamped to the free gap under the press; null when the press is not on free space */
  const rangeFor = (x0: number, x: number): Range | null => {
    const gap = freeGap(ctx.doc, nodeId, kind, frameUnder(x0))
    const raw = rangeOfEdges(edgeAt(layout.pxPerFrame, TRACK_INSET, x0, bounds), edgeAt(layout.pxPerFrame, TRACK_INSET, x, bounds))
    if (!gap || !raw) return null
    const start = Math.min(Math.max(raw.start, gap.start), gap.end)
    return { start, end: Math.min(Math.max(raw.end, start), gap.end) }
  }

  const pointer = useTrackPointer({
    onClick: (x) => workspace.seek(layout.xToFrame(x)),
    onDragStart: (x0) => !ctx.locked && !!freeGap(ctx.doc, nodeId, kind, frameUnder(x0)) && workspace.beginDrag(),
    onDragMove: (x0, x) => setGhost(rangeFor(x0, x)),
    onDrop: (x0, x) => {
      const range = rangeFor(x0, x)
      setGhost(null)
      workspace.endDrag()
      if (range) setPending(range)
    },
    onCancel: () => {
      setGhost(null)
      workspace.endDrag()
    },
  })

  const commit = (text: string) => {
    const range = pending
    setPending(null)
    if (!range) return
    const edit = addLine(ctx.doc, nodeId, kind, range.start, range.end, text)
    if (!edit || workspace.apply(t('director.line.undo.add'), [edit])) return
    const doc = workspace.document
    const hit = doc ? laneClips(doc, nodeId, kind).find((c) => c.frameStart <= range.start && range.start <= c.frameEnd) : null
    if (hit) workspace.select({ kind: 'line', id: hit.id })
  }

  const span = (r: Range) => ({ left: layout.frameToX(r.start), width: layout.frameToX(r.end + 1) - layout.frameToX(r.start) })

  return (
    <div className="t3d-director-row" style={{ height: ROW_HEIGHTS[kind] }}>
      <div className="t3d-director-row-name t3d-director-script-name" style={{ width: LEFT_W }}>
        {t(`director.line.${kind}`)}
      </div>
      <div
        ref={trackRef}
        className={cx('t3d-director-row-track', 't3d-director-script-row', `is-${kind}`)}
        style={{ width: ctx.trackWidth }}
        data-director-script-row={`${nodeId}:${kind}`}
        data-first={bounds.first}
        data-px-per-frame={layout.pxPerFrame}
        data-left={TRACK_INSET}
        onPointerDown={pointer.onPointerDown}
      >
        {clips.map((clip) => (
          <LineBlock
            key={clip.id}
            ctx={ctx}
            clip={clip}
            selected={selection?.kind === 'line' && selection.id === clip.id}
            trackEl={() => trackRef.current}
          />
        ))}
        {ghost ? <div className="t3d-director-ghost" style={span(ghost)} /> : null}
        {pending ? <NewLineField style={span(pending)} kind={kind} onCommit={commit} onCancel={() => setPending(null)} /> : null}
      </div>
    </div>
  )
}

function NewLineField({ style, kind, onCommit, onCancel }: {
  style: { left: number; width: number }
  kind: LineKind
  onCommit(text: string): void
  onCancel(): void
}) {
  const t = useT()
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => ref.current?.focus(), [])
  const finish = (text: string | null) => {
    if (done.current) return
    done.current = true
    if (text !== null && text.trim() !== '') onCommit(text)
    else onCancel()
  }
  return (
    <input
      ref={ref}
      className="t3d-director-line-input"
      style={{ left: style.left, width: Math.max(120, style.width) }}
      placeholder={t(`director.line.placeholder.${kind}`)}
      aria-label={t(`director.line.placeholder.${kind}`)}
      data-director-line-input=""
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          finish(e.currentTarget.value)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          finish(null)
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  )
}
