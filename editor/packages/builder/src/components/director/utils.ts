// Topview Director: cut editor helpers for the components (snap targets, cut bounds, failure text keys). Pure.
// 05-23: the shot size / move kind edits shared by the cut inspector, the side-top slot and the cut block menu.
import type { DirectorDocument } from '../../contract/types'
import type { DirectorCut, ShotMove } from '../../evaluate/director/cuts'
import { activeCutSequence, MOVE_FIELD_KINDS } from '../../evaluate/director/cuts'

/** Codes a switcher gesture can return (edit core refusals + the workspace's own); each has `director.error.<code>`. */
export const DIRECTOR_GESTURE_ERROR_CODES = [
  'DIRECTOR_CUT_NOT_FOUND',
  'DIRECTOR_EDIT_INVALID',
  'DIRECTOR_FRAME_INVALID',
  'DIRECTOR_TARGET_NOT_FOUND',
  'DIRECTOR_STRUCTURE_INVALID',
  'DIRECTOR_CAMERA_LOCKED',
  'DIRECTOR_MOVE_SUBJECT_REQUIRED',
  'write-locked',
  'no-document',
] as const

/** The active cut list (cut order) and the timeline frame bounds. */
export function cutsOf(doc: DirectorDocument | null): DirectorCut[] {
  const clips = doc ? activeCutSequence(doc)?.clips : null
  return Array.isArray(clips) ? (clips as DirectorCut[]) : []
}

export function boundsOf(doc: DirectorDocument | null): { first: number; last: number } {
  const tl = doc?.content.timeline
  const first = tl?.frameStart ?? 0
  return { first, last: Math.max(first, tl?.frameEnd ?? first) }
}

/** Frames a drag snaps to: every cut start and end + 1 (the boundaries) and the playhead. */
export function snapTargets(cuts: readonly DirectorCut[], playhead: number): number[] {
  const out = new Set<number>([playhead])
  for (const c of cuts) {
    out.add(c.sourceFrameStart)
    out.add(c.sourceFrameEnd + 1)
  }
  return [...out]
}

/** `frame` moved to the nearest target within `toleranceFrames`, else unchanged. */
export function snapTo(frame: number, targets: readonly number[], toleranceFrames: number): number {
  let best = frame
  let dist = toleranceFrames
  for (const t of targets) {
    const d = Math.abs(t - frame)
    if (d <= dist) {
      best = t
      dist = d
    }
  }
  return best
}

/** Seek targets for Shift+arrows: the starts of the cuts, plus the frame after the last cut. */
export function boundaryFrames(cuts: readonly DirectorCut[]): number[] {
  if (cuts.length === 0) return []
  return [...cuts.map((c) => c.sourceFrameStart), cuts[cuts.length - 1].sourceFrameEnd].sort((a, b) => a - b)
}

export function cameraNames(doc: DirectorDocument | null): Map<string, string> {
  const out = new Map<string, string>()
  for (const n of doc?.content.nodes ?? []) {
    if (n?.type === 'camera') out.set(n.id, typeof n.name === 'string' && n.name ? n.name : n.id)
  }
  return out
}

/** The frame edge nearest to track x (frame `f` starts at frameToX(f)); edges run from `first` to `last + 1`. */
export function edgeAt(pxPerFrame: number, insetPx: number, x: number, bounds: { first: number; last: number }): number {
  const raw = pxPerFrame > 0 ? Math.round((x - insetPx) / pxPerFrame) + bounds.first : bounds.first
  return Math.min(Math.max(raw, bounds.first), bounds.last + 1)
}

/** Two edges -> the closed frame range between them, or null when they meet. */
export function rangeOfEdges(a: number, b: number): { start: number; end: number } | null {
  if (a === b) return null
  return { start: Math.min(a, b), end: Math.max(a, b) - 1 }
}

type Spec = Record<string, unknown>

/** The stored move parameters that still fit `kind` (lens only with zoom), carried across a kind change. */
export function keptSpec(spec: Spec | undefined, kind: ShotMove): Spec {
  const out: Spec = {}
  for (const [key, value] of Object.entries(spec ?? {})) {
    if (MOVE_FIELD_KINDS[key]?.includes(kind)) out[key] = value
  }
  if (out.zoom !== true) delete out.lens
  return out
}

/** The shot note edit setting the cut's size. */
export function shotSizeEdit(cut: DirectorCut, size: string): Record<string, unknown> {
  return { op: 'cut', id: cut.id, shot: { size } }
}

/** The cut edit changing the move kind; the stored move fields that fit the new kind are kept. */
export function moveKindEdit(cut: DirectorCut, next: ShotMove): Record<string, unknown> {
  const kept = keptSpec(cut.director?.move as Spec | undefined, next)
  return { op: 'cut', id: cut.id, shot: { move: next }, ...(Object.keys(kept).length > 0 ? { move: kept } : {}) }
}
