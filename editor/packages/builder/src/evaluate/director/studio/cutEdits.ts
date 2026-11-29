// Topview Director: multi-camera switcher gestures as director edits (D-02, SHOT-03). Each gesture maps to `cut` /
// `cut-remove` edits only, never the `cuts` op (it drops shot/move notes the spec does not repeat) and never upstream
// editSequenceOps (montage model, no director rules, no move sync). The no-gap/no-overlap rules, new ids and the
// remainder notes stay in the edit core (overwriteCutRange / removeCut). Frames are exact `${n}f` strings, closed
// ranges. SHOT-03 "reorder" = boundary moves + re-assign + swap with next (RESEARCH open question 2). Round 1 (D-12):
// Add shot (playhead to the end of the cut under it) and the + insert between two cuts; the insert length is Claude's
// discretion (up to 2 s from the start of the following cut, which keeps at least 0.5 s). Pure.
import type { DirectorCut } from '../cuts'
import type { DirectorEdit } from '../edits'

const f = (frame: number) => `${frame}f`
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

/** The cut covering `frame` (closed ranges), or null. */
export function cutAt(cuts: readonly DirectorCut[], frame: number): { cut: DirectorCut; index: number } | null {
  const index = cuts.findIndex((c) => c.sourceFrameStart <= frame && frame <= c.sourceFrameEnd)
  return index < 0 ? null : { cut: cuts[index], index }
}

/**
 * Drag across a camera lane: give [a, b] (either order, clamped to the timeline) to `cameraId`. Neighbours are trimmed
 * or split by the edit core. [] when one cut on that camera already covers the whole range.
 */
export function rangeAssign(
  cuts: readonly DirectorCut[],
  cameraId: string,
  a: number,
  b: number,
  bounds: { first: number; last: number },
): DirectorEdit[] {
  if (bounds.last < bounds.first) return []
  const lo = clamp(Math.round(Math.min(a, b)), bounds.first, bounds.last)
  const hi = clamp(Math.round(Math.max(a, b)), bounds.first, bounds.last)
  const covering = cuts.find((c) => c.sourceFrameStart <= lo && hi <= c.sourceFrameEnd)
  if (covering && covering.cameraNodeId === cameraId) return []
  return [{ op: 'cut', camera: cameraId, start: f(lo), end: f(hi) }]
}

/**
 * Drag the boundary between cut `leftIndex` and the next one so the left cut ends at `frame`. Clamped so both cuts
 * keep at least one frame; the cut that grows is the one edited (its id, notes and move stay).
 */
export function boundaryMove(cuts: readonly DirectorCut[], leftIndex: number, frame: number): DirectorEdit[] {
  const left = cuts[leftIndex]
  const right = cuts[leftIndex + 1]
  if (!left || !right) return []
  const end = clamp(Math.round(frame), left.sourceFrameStart, right.sourceFrameEnd - 1)
  if (end > left.sourceFrameEnd) return [{ op: 'cut', id: left.id, end: f(end) }]
  if (end < left.sourceFrameEnd) return [{ op: 'cut', id: right.id, start: f(end + 1) }]
  return []
}

/**
 * Split the cut under `frame` so a new cut on the same camera starts there (its end is the next cut's start - 1).
 * The shot note is copied; the move parameters are not (the inspector sets them). [] at a cut start or off the list.
 */
export function splitAt(cuts: readonly DirectorCut[], frame: number): DirectorEdit[] {
  const at = Math.round(frame)
  const hit = cutAt(cuts, at)
  if (!hit || at <= hit.cut.sourceFrameStart) return []
  const shot = hit.cut.director?.shot
  const edit: Extract<DirectorEdit, { op: 'cut' }> = { op: 'cut', camera: hit.cut.cameraNodeId, start: f(at) }
  if (shot) edit.shot = { ...shot }
  return [edit]
}

/** Delete a cut; the previous cut takes over its time (the next one for the first cut). */
export function removeCut(id: string): DirectorEdit[] {
  return [{ op: 'cut-remove', id }]
}

/** Give a cut another camera; its range, notes and id stay. */
export function reassignCut(id: string, cameraId: string): DirectorEdit[] {
  return [{ op: 'cut', id, camera: cameraId }]
}

/** Swap the cameras of cut `index` and the next cut (two re-assigns, one commit). [] without a next or same camera. */
export function swapWithNext(cuts: readonly DirectorCut[], index: number): DirectorEdit[] {
  const a = cuts[index]
  const b = cuts[index + 1]
  if (!a || !b || a.cameraNodeId === b.cameraNodeId) return []
  return [...reassignCut(a.id, b.cameraNodeId), ...reassignCut(b.id, a.cameraNodeId)]
}

/** Claude's discretion (05-CONTEXT round 1): the + insert takes up to INSERT_SECONDS from the start of the following cut. */
export const INSERT_SECONDS = 2
/** No structural minimum exists in the core (structure.ts); the Studio keeps inserted and shortened cuts at least this long. */
export const MIN_CUT_SECONDS = 0.5

/**
 * D-12 Add shot: a cut on `cameraId` from `frame` to the end of the cut under it; on an uncovered span (or with no
 * cuts) to the end of that span (next cut start - 1, else bounds.last). [] when frame is outside bounds or the cut
 * under it already uses `cameraId`.
 */
export function addShotAt(
  cuts: readonly DirectorCut[],
  cameraId: string,
  frame: number,
  bounds: { first: number; last: number },
): DirectorEdit[] {
  const at = Math.round(frame)
  if (at < bounds.first || at > bounds.last) return []
  const hit = cutAt(cuts, at)
  if (hit) {
    if (hit.cut.cameraNodeId === cameraId) return []
    return [{ op: 'cut', camera: cameraId, start: f(at), end: f(hit.cut.sourceFrameEnd) }]
  }
  const later = cuts.filter((c) => c.sourceFrameStart > at).map((c) => c.sourceFrameStart)
  const end = later.length > 0 ? clamp(Math.min(...later) - 1, at, bounds.last) : bounds.last
  return [{ op: 'cut', camera: cameraId, start: f(at), end: f(end) }]
}

/**
 * D-12 + button between cut `leftIndex` and the next: a cut on `cameraId` starting at the next cut's start, length
 * min(round(INSERT_SECONDS*fps), nextLength - ceil(MIN_CUT_SECONDS*fps)); [] when that length < ceil(MIN_CUT_SECONDS*fps),
 * when there is no next cut, or when `cameraId` equals the next cut's camera.
 */
export function insertBetween(cuts: readonly DirectorCut[], leftIndex: number, cameraId: string, fps: number): DirectorEdit[] {
  const next = cuts[leftIndex + 1]
  if (!cuts[leftIndex] || !next || next.cameraNodeId === cameraId) return []
  const min = Math.ceil(MIN_CUT_SECONDS * fps)
  const nextLength = next.sourceFrameEnd - next.sourceFrameStart + 1
  const length = Math.min(Math.round(INSERT_SECONDS * fps), nextLength - min)
  if (length < min) return []
  const start = next.sourceFrameStart
  return [{ op: 'cut', camera: cameraId, start: f(start), end: f(start + length - 1) }]
}
