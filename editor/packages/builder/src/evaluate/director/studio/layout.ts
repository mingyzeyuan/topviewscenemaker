// Topview Director: switcher timeline layout (D-02). Frame <-> pixel mapping for the cut row and lanes, the used
// ranges per camera lane (every camera, also unused ones) and the timeline frames no cut covers. Pure.
import type { DirectorDocument } from '../../../contract/types'
import { activeCutSequence } from '../cuts'

export interface TimelineLayout {
  pxPerFrame: number
  frameToX(frame: number): number
  /** Nearest frame, clamped to [first, last]. */
  xToFrame(x: number): number
}

/** Frame `first` starts at `insetPx`; at zoom 1 the frames [first, last] fill `widthPx - 2 * insetPx`. */
export function timelineLayout(o: { first: number; last: number; widthPx: number; zoom: number; insetPx: number }): TimelineLayout {
  const frames = Math.max(1, o.last - o.first + 1)
  const pxPerFrame = (Math.max(0, o.widthPx - 2 * o.insetPx) / frames) * o.zoom
  return {
    pxPerFrame,
    frameToX: (frame) => o.insetPx + (frame - o.first) * pxPerFrame,
    xToFrame: (x) => {
      const raw = pxPerFrame > 0 ? Math.round((x - o.insetPx) / pxPerFrame) + o.first : o.first
      return Math.min(Math.max(raw, o.first), Math.max(o.first, o.last))
    },
  }
}

export interface CameraLane {
  cameraId: string
  name: string | null
  ranges: { cutId: string; start: number; end: number }[]
}

/** One lane per camera node in node order; ranges are the active cut list's cuts on that camera, in cut order. */
export function cameraLaneRanges(doc: DirectorDocument): CameraLane[] {
  const nodes = Array.isArray(doc?.content?.nodes) ? doc.content.nodes : []
  const seq = activeCutSequence(doc)
  const clips = Array.isArray(seq?.clips) ? seq.clips : []
  return nodes
    .filter((n) => n?.type === 'camera')
    .map((n) => ({
      cameraId: n.id,
      name: typeof n.name === 'string' ? n.name : null,
      ranges: clips
        .filter((c) => c.cameraNodeId === n.id)
        .map((c) => ({ cutId: c.id, start: c.sourceFrameStart, end: c.sourceFrameEnd })),
    }))
}

/** Closed frame spans of the timeline that no cut of the active list covers, in time order. */
export function uncoveredSpans(doc: DirectorDocument): { start: number; end: number }[] {
  const tl = doc?.content?.timeline
  if (!tl) return []
  const seq = activeCutSequence(doc)
  const clips = Array.isArray(seq?.clips) ? seq.clips : []
  const ranges = clips.map((c) => [c.sourceFrameStart, c.sourceFrameEnd] as const).sort((a, b) => a[0] - b[0])
  const out: { start: number; end: number }[] = []
  let next = tl.frameStart
  for (const [s, e] of ranges) {
    if (s > next && next <= tl.frameEnd) out.push({ start: next, end: Math.min(s - 1, tl.frameEnd) })
    next = Math.max(next, e + 1)
  }
  if (next <= tl.frameEnd) out.push({ start: next, end: tl.frameEnd })
  return out
}
