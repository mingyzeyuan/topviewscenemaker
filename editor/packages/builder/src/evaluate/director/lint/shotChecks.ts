// Topview Director: lint over time for the cut list (CHK-01, D-07, D-15): speaker visible in the live cut during
// the line, and cuts crossing the 180 degree line between the speakers. Thresholds (Claude's discretion,
// RESEARCH Pattern 10 / Pitfall 8):
// - speaker points: head (y + 1.5 x scale.y) and chest (y + 1.2 x scale.y); a frame counts as visible when either
//   point is inside the cut camera's frustum and its ray from the camera hits no other character or obstacle first.
//   Warn when visible frames < 50% of the line/cut overlap. Offscreen (voice-over) lines are never checked.
// - 180 degree line: A->B from the speaker pair at the cut frame; skip cameras within 0.3 m of the line (neutral)
//   or pitched down more than 70 degrees (overhead); warn when the two cameras sit on opposite sides.
import { cameraNumericAspect } from '../../../contract/cameraAspect'
import type { DirectorDocument, DraftNode, EditSequenceClip, ScriptClip, Vec3 } from '../../../contract/types'
import { activeCutSequence } from '../cuts'
import { CHARACTER_HEIGHT, CHARACTER_RADIUS, cameraView, inFrame, rayHitsCylinder, rayHitsFootprint } from '../geometry'
import type { CameraView } from '../geometry'
import type { DirectorIssue } from '../issues'
import type { CharacterPose, LintSamples, Obstacle } from './samples'

export const VISIBLE_SHARE_MIN = 0.5
export const AXIS_NEUTRAL_METRES = 0.3
export const OVERHEAD_PITCH_DEG = 70

const HEAD = 1.5
const CHEST = 1.2
const AXIS_WINDOW_SECONDS = 2
/** Aspect for cameras on 'auto' (no viewport in the pure layer). */
const FALLBACK_VIEWPORT_ASPECT = 16 / 9
const R2D = 180 / Math.PI

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

export interface LiveCut {
  cut: EditSequenceClip
  camera: DraftNode
  aspect: number
}

/** Cuts of the active sequence with a valid range and an existing camera, in cut order. */
export function liveCuts(doc: DirectorDocument): { sequenceId: string; cuts: LiveCut[] } | null {
  const seq = activeCutSequence(doc)
  if (!seq || !Array.isArray(seq.clips)) return null
  const byId = new Map<string, DraftNode>((doc.content.nodes ?? []).map((n) => [n.id, n]))
  const cuts: LiveCut[] = []
  for (const cut of seq.clips) {
    if (!cut || !Number.isInteger(cut.sourceFrameStart) || !Number.isInteger(cut.sourceFrameEnd)) continue
    if (cut.sourceFrameEnd < cut.sourceFrameStart) continue
    const camera = byId.get(cut.cameraNodeId)
    if (camera?.type !== 'camera') continue
    cuts.push({ cut, camera, aspect: cameraNumericAspect(camera.camera, doc.content.aspectRatio, FALLBACK_VIEWPORT_ASPECT) })
  }
  return { sequenceId: seq.id, cuts }
}

function dialogues(doc: DirectorDocument): ScriptClip[] {
  const clips = doc.content.timeline?.animation?.scriptClips
  if (!Array.isArray(clips)) return []
  const characters = new Set((doc.content.nodes ?? []).filter((n) => n?.type === 'character').map((n) => n.id))
  return clips.filter(
    (c) =>
      c &&
      c.kind === 'dialogue' &&
      characters.has(c.target?.nodeId) &&
      Number.isInteger(c.frameStart) &&
      Number.isInteger(c.frameEnd) &&
      c.frameEnd >= c.frameStart,
  )
}

const offscreen = (c: ScriptClip): boolean =>
  (c as ScriptClip & { director?: { offscreen?: unknown } }).director?.offscreen === true

export function viewAt(lc: LiveCut, s: LintSamples, frame: number): CameraView | null {
  const xf = s.camera(lc.camera.id, frame)
  return xf ? cameraView(xf, lc.aspect) : null
}

/** Head point of a sampled character (the point export uses for frame side). */
export function headPoint(p: CharacterPose): Vec3 {
  return { x: p.x, y: p.y + HEAD * (finite(p.sy) ? p.sy : 1), z: p.z }
}

export type FrameVisibility = 'visible' | 'outside' | 'blocked'

/**
 * The speaker-visible rule for one character at one frame: head or chest inside the view, and at least one of them
 * not hidden behind another character or an obstacle the character does not hang from. Shared with the export shot
 * list (04-02) so both count the same frames. `blockers` = obstacles already filtered for this character.
 */
export function characterVisibility(
  view: CameraView | null,
  samples: LintSamples,
  blockers: Obstacle[],
  nodeId: string,
  frame: number,
): FrameVisibility {
  const p = samples.pose(nodeId, frame)
  if (!view || !p) return 'outside'
  const sy = finite(p.sy) ? p.sy : 1
  const points: Vec3[] = [headPoint(p), { x: p.x, y: p.y + CHEST * sy, z: p.z }].filter((pt) => inFrame(view, pt))
  if (points.length === 0) return 'outside'
  const hidden = (pt: Vec3): boolean => {
    for (const id of samples.characterIds) {
      if (id === nodeId) continue
      const o = samples.pose(id, frame)
      if (!o) continue
      const h = CHARACTER_HEIGHT * (finite(o.sy) ? o.sy : 1)
      if (rayHitsCylinder(view.position, pt, o, CHARACTER_RADIUS, o.y, o.y + h)) return true
    }
    return blockers.some((b) => rayHitsFootprint(view.position, pt, b.fp))
  }
  return points.every(hidden) ? 'blocked' : 'visible'
}

/** Obstacles that can hide `nodeId` (never one it hangs from). */
export function blockersFor(obstacles: Obstacle[], nodeId: string): Obstacle[] {
  return obstacles.filter((o) => !o.chain.has(nodeId))
}

export function visibilityIssues(doc: DirectorDocument, samples: LintSamples, obstacles: Obstacle[]): DirectorIssue[] {
  const live = liveCuts(doc)
  if (!live || live.cuts.length === 0) return []
  const issues: DirectorIssue[] = []
  for (const line of dialogues(doc)) {
    if (offscreen(line)) continue
    const speaker = line.target.nodeId
    const blockers = blockersFor(obstacles, speaker)
    for (const lc of live.cuts) {
      const lo = Math.max(line.frameStart, lc.cut.sourceFrameStart, samples.frameStart)
      const hi = Math.min(line.frameEnd, lc.cut.sourceFrameEnd, samples.frameEnd)
      if (lo > hi) continue
      let visible = 0
      let outside = 0
      let blocked = 0
      for (let f = lo; f <= hi; f++) {
        const state = characterVisibility(viewAt(lc, samples, f), samples, blockers, speaker, f)
        if (state === 'visible') visible++
        else if (state === 'blocked') blocked++
        else outside++
      }
      const total = hi - lo + 1
      if (visible >= VISIBLE_SHARE_MIN * total) continue
      issues.push({
        code: blocked > outside ? 'SPEAKER_OCCLUDED' : 'SPEAKER_NOT_VISIBLE',
        severity: 'warning',
        clipId: line.id,
        sequenceId: live.sequenceId,
        nodeId: speaker,
        detail: lc.cut.id,
        frameStart: lo,
        frameEnd: hi,
        value: Math.round((visible / total) * 100) / 100,
      })
    }
  }
  return issues
}

/** Speaker + addressee of the line live at `frame`, else the two nearest distinct speakers within +/- 2 s. */
function speakerPair(lines: ScriptClip[], frame: number, fps: number): [string, string] | null {
  const live = lines
    .filter((l) => l.frameStart <= frame && frame <= l.frameEnd && l.addressee && l.addressee !== l.target.nodeId)
    .sort((a, b) => b.frameStart - a.frameStart)
  if (live.length > 0) return [live[0].target.nodeId, live[0].addressee as string]
  const window = AXIS_WINDOW_SECONDS * fps
  const gap = (l: ScriptClip): number => (frame < l.frameStart ? l.frameStart - frame : Math.max(0, frame - l.frameEnd))
  const near = lines.filter((l) => gap(l) <= window).sort((a, b) => gap(a) - gap(b) || b.frameStart - a.frameStart)
  const ids: string[] = []
  for (const l of near) {
    if (!ids.includes(l.target.nodeId)) ids.push(l.target.nodeId)
    if (ids.length === 2) return [ids[0], ids[1]]
  }
  return null
}

/** Signed distance of the camera from the A->B line in the ground plane; null when neutral or overhead. */
function side(view: CameraView | null, a: { x: number; z: number }, b: { x: number; z: number }): number | null {
  if (!view) return null
  const pitchDown = Math.asin(Math.max(-1, Math.min(1, -view.forward.y))) * R2D
  if (pitchDown > OVERHEAD_PITCH_DEG) return null
  const len = Math.hypot(b.x - a.x, b.z - a.z)
  const c = view.position
  const d = ((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) / len
  return Math.abs(d) < AXIS_NEUTRAL_METRES ? null : d
}

export function axisIssues(doc: DirectorDocument, samples: LintSamples, fps: number): DirectorIssue[] {
  const live = liveCuts(doc)
  if (!live || live.cuts.length < 2) return []
  const lines = dialogues(doc)
  const issues: DirectorIssue[] = []
  for (let i = 1; i < live.cuts.length; i++) {
    const prev = live.cuts[i - 1]
    const next = live.cuts[i]
    const f = next.cut.sourceFrameStart
    const pair = speakerPair(lines, f, fps)
    if (!pair) continue
    const a = samples.pose(pair[0], f)
    const b = samples.pose(pair[1], f)
    if (!a || !b || Math.hypot(b.x - a.x, b.z - a.z) < 1e-6) continue
    const before = side(viewAt(prev, samples, prev.cut.sourceFrameEnd), a, b)
    const after = side(viewAt(next, samples, f), a, b)
    if (before === null || after === null || Math.sign(before) === Math.sign(after)) continue
    issues.push({
      code: 'AXIS_CROSSED',
      severity: 'warning',
      clipId: next.cut.id,
      otherClipId: prev.cut.id,
      sequenceId: live.sequenceId,
      nodeId: pair[0],
      otherNodeId: pair[1],
      frameStart: f,
      frameEnd: f,
    })
  }
  return issues
}
