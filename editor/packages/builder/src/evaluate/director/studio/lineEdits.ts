// Topview Director: action / dialogue lane gestures as director edits (D-04, SCRP-02/03). One lane per character and
// kind; closed ranges in a lane never overlap (script.ts), so every helper clamps to the free gap of its lane and the
// core's overlap refusal stays a safety net. A rewrite always carries the clip's id, tone and, for dialogue, the
// addressee and voice-over flag: the `line` op drops an omitted tone / addressee and turns voice-over off when
// `offscreen` is omitted (edits.ts keepExtras(..., ['offscreen'])); action lines never send `to` / `offscreen`. Pure.
import type { DirectorDocument, ScriptClip } from '../../../contract/types'
import type { LineSpec } from '../edits'

export type LineKind = 'action' | 'dialogue'
export type LineEdit = { op: 'line' } & LineSpec
export interface LineRemoveEdit {
  op: 'line-remove'
  id: string
}

const f = (frame: number) => `${Math.round(frame)}f`
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

function bounds(doc: DirectorDocument): { first: number; last: number } {
  const tl = doc.content.timeline
  const first = Math.max(0, tl.frameStart ?? 0)
  return { first, last: Math.max(first, tl.frameEnd ?? first) }
}

/** The clips of one lane, sorted by start (then id). */
export function laneClips(doc: DirectorDocument, nodeId: string, kind: LineKind): ScriptClip[] {
  return (doc.content.timeline.animation.scriptClips ?? [])
    .filter((c) => c?.target?.nodeId === nodeId && c.kind === kind)
    .sort((a, b) => a.frameStart - b.frameStart || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** The free closed range around `frame` in the lane (inside the timeline), ignoring clip `ignoreId`; null when taken. */
export function freeGap(
  doc: DirectorDocument,
  nodeId: string,
  kind: LineKind,
  frame: number,
  ignoreId?: string,
): { start: number; end: number } | null {
  const { first, last } = bounds(doc)
  const at = Math.round(frame)
  if (at < first || at > last) return null
  let start = first
  let end = last
  for (const c of laneClips(doc, nodeId, kind)) {
    if (c.id === ignoreId) continue
    if (c.frameStart <= at && at <= c.frameEnd) return null
    if (c.frameEnd < at) start = Math.max(start, c.frameEnd + 1)
    else end = Math.min(end, c.frameStart - 1)
  }
  return start <= end ? { start, end } : null
}

/** A new line over frames a..b (either order), clamped to the gap containing `a`; null without room or text. */
export function addLine(
  doc: DirectorDocument,
  nodeId: string,
  kind: LineKind,
  a: number,
  b: number,
  text: string,
): LineEdit | null {
  if (typeof text !== 'string' || text.trim() === '') return null
  const gap = freeGap(doc, nodeId, kind, a)
  if (!gap) return null
  const start = clamp(Math.round(Math.min(a, b)), gap.start, gap.end)
  const end = clamp(Math.round(Math.max(a, b)), start, gap.end)
  return { op: 'line', character: { node: nodeId }, kind, text, start: f(start), end: f(end) }
}

/** The gap the clip sits in when it is ignored (its own range for a lane that already overlaps). */
function ownGap(doc: DirectorDocument, clip: ScriptClip): { start: number; end: number } {
  return freeGap(doc, clip.target.nodeId, clip.kind, clip.frameStart, clip.id) ?? { start: clip.frameStart, end: clip.frameEnd }
}

/** Shift by `deltaFrames`, keeping the duration, clamped to the clip's gap. */
export function moveLine(doc: DirectorDocument, clip: ScriptClip, deltaFrames: number): LineEdit {
  const gap = ownGap(doc, clip)
  const length = clip.frameEnd - clip.frameStart
  const start = clamp(clip.frameStart + Math.round(deltaFrames), gap.start, Math.max(gap.start, gap.end - length))
  return updateLine(clip, { start, end: start + length })
}

/** Move one edge to `frame`, keeping at least one frame and staying inside the clip's gap. */
export function trimLine(doc: DirectorDocument, clip: ScriptClip, edge: 'start' | 'end', frame: number): LineEdit {
  const gap = ownGap(doc, clip)
  const at = Math.round(frame)
  if (edge === 'start') return updateLine(clip, { start: clamp(at, gap.start, clip.frameEnd) })
  return updateLine(clip, { end: clamp(at, clip.frameStart, gap.end) })
}

export interface LinePatch {
  text?: string
  /** null or '' removes the tone */
  tone?: string | null
  /** addressee node id; null removes it (dialogue only) */
  to?: string | null
  offscreen?: boolean
  start?: number
  end?: number
}

/** The `line` edit that rewrites `clip` with `patch`; everything not patched is resent as stored. */
export function updateLine(clip: ScriptClip, patch: LinePatch): LineEdit {
  const edit: LineEdit = {
    op: 'line',
    id: clip.id,
    character: { node: clip.target.nodeId },
    kind: clip.kind,
    text: patch.text ?? clip.text,
    start: f(patch.start ?? clip.frameStart),
    end: f(patch.end ?? clip.frameEnd),
  }
  const tone = patch.tone !== undefined ? patch.tone : clip.tone
  if (typeof tone === 'string' && tone !== '') edit.tone = tone
  if (clip.kind === 'dialogue') {
    const to = patch.to !== undefined ? patch.to : clip.addressee
    if (typeof to === 'string' && to !== '') edit.to = { node: to }
    const stored = (clip as ScriptClip & { director?: { offscreen?: unknown } }).director?.offscreen === true
    edit.offscreen = patch.offscreen ?? stored
  }
  return edit
}

export function removeLine(id: string): LineRemoveEdit {
  return { op: 'line-remove', id }
}
