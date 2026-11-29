// Topview Director: move bars on the camera lanes (D-17, round 1 item 8a). Each compiled move `<cutId>__move` on a
// camera is a bar over its frames, with its D-18 hold as a tail. Trimming a bar end stretches the whole move into
// the new range (CameraRig maps frames to clip time by proportion, as upstream's Scene trim does), inside its cut
// and at least 2 frames. The `director.written` hash is left alone, so the move sync keeps the clip as edited
// (Phase 3.1 D-14) and re-derives the hold from the new end. Holds are never bars and never trimmed. Pure.
import type { CameraMotionClip, DirectorDocument } from '../../../contract/types'
import { isDirectorHoldClip, isDirectorMoveClip } from '../camera/bake'
import { activeCutSequence } from '../cuts'

export interface MoveBar {
  clipId: string
  cutId: string
  start: number
  end: number
  cutStart: number
  cutEnd: number
  hold: { start: number; end: number } | null
}

const cameraClips = (doc: DirectorDocument): CameraMotionClip[] => {
  const clips = doc?.content?.timeline?.animation?.cameraMotionClips
  return Array.isArray(clips) ? clips : []
}

const cutOf = (doc: DirectorDocument, cutId: string) => {
  const clips = activeCutSequence(doc)?.clips
  return Array.isArray(clips) ? clips.find((c) => c.id === cutId) ?? null : null
}

/** The director move clips on `cameraId` whose cut is in the active cut list, in frame order. */
export function moveBars(doc: DirectorDocument, cameraId: string): MoveBar[] {
  const clips = cameraClips(doc)
  const bars: MoveBar[] = []
  for (const clip of clips) {
    if (!isDirectorMoveClip(clip) || clip.target?.nodeId !== cameraId) continue
    const cut = cutOf(doc, clip.director.cutId)
    if (!cut) continue
    const hold = clips.find((c) => isDirectorHoldClip(c) && c.director.holdOf === clip.id)
    bars.push({
      clipId: clip.id,
      cutId: cut.id,
      start: clip.frameStart,
      end: clip.frameEnd,
      cutStart: cut.sourceFrameStart,
      cutEnd: cut.sourceFrameEnd,
      hold: hold ? { start: hold.frameStart, end: hold.frameEnd } : null,
    })
  }
  return bars.sort((a, b) => a.start - b.start)
}

/** The frames a trim of `edge` to `frame` writes: rounded, clamped to the cut and to at least 2 frames. */
export function trimRange(
  bar: Pick<MoveBar, 'start' | 'end' | 'cutStart' | 'cutEnd'>,
  edge: 'start' | 'end',
  frame: number,
): { start: number; end: number } {
  const f = Math.round(frame)
  if (edge === 'start') return { start: Math.min(Math.max(f, bar.cutStart), bar.cutEnd, bar.end - 1), end: bar.end }
  return { start: bar.start, end: Math.max(Math.min(f, bar.cutEnd), bar.cutStart, bar.start + 1) }
}

/**
 * A copy of `doc` with one edge of the move clip `clipId` at `frame` (trimRange); the curves stay. Null when the
 * clip is not a director move in the active cut list, or nothing changes.
 */
export function trimMoveClip(doc: DirectorDocument, clipId: string, edge: 'start' | 'end', frame: number): DirectorDocument | null {
  const clip = cameraClips(doc).find((c) => c.id === clipId)
  if (!clip || !isDirectorMoveClip(clip)) return null
  const cut = cutOf(doc, clip.director.cutId)
  if (!cut) return null
  const bar = { start: clip.frameStart, end: clip.frameEnd, cutStart: cut.sourceFrameStart, cutEnd: cut.sourceFrameEnd }
  const { start, end } = trimRange(bar, edge, frame)
  if (start === clip.frameStart && end === clip.frameEnd) return null
  const next = structuredClone(doc)
  const target = cameraClips(next).find((c) => c.id === clipId)!
  target.frameStart = start
  target.frameEnd = end
  return next
}
