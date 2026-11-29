// Topview Director: camera lint (CAM-03, D-07, D-09, D-10). Over time, for every moving cut (a live cut whose
// camera has a camera motion clip overlapping it, director-compiled or upstream preset):
// - CAMERA_SUBJECT_LOST: neither the subject's eyes nor its chest is inside the frame for 3+ consecutive frames;
// - CAMERA_FRAMING_DRIFT: the eyes move more than 0.30 NDC sideways from where they sat on the cut's first frame,
//   or sit in the edge band (|x| > 0.85, |y| > 0.9), for 6+ consecutive frames (frames already reported as lost are
//   not counted). Drift is horizontal only: a push-in / pull-out lifts its aim to the next size's band centre on
//   purpose, so the subject's height in frame changes by design; sideways the eyes sit on the band centre's vertical;
// - CAMERA_PATH_THROUGH_OBSTACLE: the camera position enters an obstacle footprint (inflated 0.1 m, y in range).
// Placement (D-07, every live cut at its first frame, then every framed camera at its solve frame, one issue per
// camera + code): CAMERA_INSIDE_OBSTACLE / CAMERA_SUBJECT_BLOCKED via framing.ts placementWarnings (the same
// test `director frame` warns with). State: CAMERA_MOVE_OUT_OF_SYNC (moveSyncStatus), CAMERA_MOVE_SUBJECT_MISSING,
// CAMERA_MOVE_OVERRIDDEN, CAMERA_KEYFRAMES_SUSPENDED, CAMERA_MOVE_OVERLAP. Thresholds are LOW confidence, exported
// for tuning. Issue ids: clipId = the cut's move clip when it has one, else the cut id; nodeId = camera.
// D-18 (05-25): derived hold clips (`<cutId>__hold`) are not moves: they never make a cut "moving" and take no part
// in the state checks; placement reads the held pose on frames a hold covers (the camera is there on air).
import { cameraNumericAspect } from '../../../contract/cameraAspect'
import type { CameraMotionClip, DirectorDocument, DraftNode, Vec3 } from '../../../contract/types'
import { evaluateCameraPose } from '../../camera/CameraRig'
import { subjectOverridesMotion } from '../../camera/subjectBinding'
import { FCurveSet } from '../../curves/FCurveSet'
import { safeFps } from '../../timecode'
import { isDirectorHoldClip, isDirectorMoveClip, moveClipId } from '../camera/bake'
import { landmarkPoint } from '../camera/body'
import type { SubjectSampler } from '../camera/body'
import { framingRecordOf, placementWarnings } from '../camera/framing'
import { cutMoveSubject, moveNeedsSubject } from '../camera/moves'
import { moveSyncStatus } from '../camera/sync'
import { activeCutSequence } from '../cuts'
import type { DirectorCut } from '../cuts'
import type { DeletedRef } from '../edits'
import { cameraView, inFrame, pointInFootprint, projectToView } from '../geometry'
import type { CameraView } from '../geometry'
import type { DirectorIssue } from '../issues'
import { frameRuns } from './pathChecks'
import type { LintSamples, Obstacle } from './samples'

export const SUBJECT_LOST_MIN_FRAMES = 3
export const DRIFT_NDC = 0.3
export const DRIFT_MIN_FRAMES = 6
export const EDGE_X = 0.85
export const EDGE_Y = 0.9
export const CAMERA_OBSTACLE_INFLATE = 0.1

/** Aspect for cameras on 'auto' (no viewport in the pure layer), as shotChecks. */
const FALLBACK_VIEWPORT_ASPECT = 16 / 9

export interface CameraLintContext {
  fps: number
  obstacles: Obstacle[]
  /** one shared subject sampler (heights from measured bounds), created on first use */
  sampler: () => SubjectSampler
  /** tombstones from the Python store: a Studio-deleted move clip reads as 'deleted-in-studio', not 'missing' */
  deleted?: DeletedRef[]
  /** receives `camera-move:<cutId>` for moving cuts without a resolvable subject */
  unmeasured: string[]
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const round2 = (v: number): number => Math.round(v * 100) / 100

interface LiveCut {
  cut: DirectorCut
  camera: DraftNode
  aspect: number
}

function liveCuts(doc: DirectorDocument): { sequenceId: string; cuts: LiveCut[] } | null {
  const seq = activeCutSequence(doc)
  if (!seq || !Array.isArray(seq.clips)) return null
  const byId = new Map<string, DraftNode>((doc.content.nodes ?? []).map((n) => [n?.id, n]))
  const cuts: LiveCut[] = []
  for (const cut of seq.clips as DirectorCut[]) {
    if (!isObj(cut) || typeof cut.id !== 'string') continue
    if (!Number.isInteger(cut.sourceFrameStart) || !Number.isInteger(cut.sourceFrameEnd)) continue
    if (cut.sourceFrameEnd < cut.sourceFrameStart) continue
    const camera = byId.get(cut.cameraNodeId)
    if (camera?.type !== 'camera') continue
    cuts.push({ cut, camera, aspect: cameraNumericAspect(camera.camera, doc.content.aspectRatio, FALLBACK_VIEWPORT_ASPECT) })
  }
  return { sequenceId: seq.id, cuts }
}

function cameraClips(doc: DirectorDocument): Map<string, CameraMotionClip[]> {
  const list = doc.content.timeline?.animation?.cameraMotionClips
  const out = new Map<string, CameraMotionClip[]>()
  for (const c of Array.isArray(list) ? list : []) {
    if (isDirectorHoldClip(c)) continue
    const id = c?.target?.nodeId
    if (typeof id !== 'string' || !Number.isInteger(c.frameStart) || !Number.isInteger(c.frameEnd)) continue
    const mine = out.get(id) ?? []
    mine.push(c)
    out.set(id, mine)
  }
  return out
}

/** The cut's own compiled move clip, when it exists on any camera. */
function moveClipOf(doc: DirectorDocument, cutId: string): CameraMotionClip | undefined {
  const id = moveClipId(cutId)
  const list = doc.content.timeline?.animation?.cameraMotionClips
  return Array.isArray(list) ? list.find((c) => c?.id === id && isDirectorMoveClip(c)) : undefined
}

const issueClipId = (doc: DirectorDocument, cutId: string): string => (moveClipOf(doc, cutId) ? moveClipId(cutId) : cutId)

const isMovingNote = (cut: DirectorCut): boolean => {
  const move = cut.director?.shot?.move
  return move !== undefined && move !== 'static'
}

function cameraHasKeys(fcurves: unknown, cameraId: string): boolean {
  if (!fcurves) return false
  if (FCurveSet.parse(fcurves).tracksForNode(cameraId).length > 0) return true
  return FCurveSet.parseUserKeys(fcurves)[cameraId] !== undefined
}

/** Path-through-obstacle on one moving cut, plus subject-lost and drift when it has a subject. */
function overTime(
  lc: LiveCut,
  subject: string | undefined,
  samples: LintSamples,
  ctx: CameraLintContext,
  base: Omit<DirectorIssue, 'code'>,
): DirectorIssue[] {
  const lo = Math.max(lc.cut.sourceFrameStart, samples.frameStart)
  const hi = Math.min(lc.cut.sourceFrameEnd, samples.frameEnd)
  if (lo > hi) return []
  const n = hi - lo + 1
  const sampler = subject !== undefined ? ctx.sampler() : null
  const out = new Array<boolean>(n).fill(false)
  const eyesAt: ({ x: number; y: number } | null)[] = new Array(n).fill(null)
  const positions: (Vec3 | null)[] = new Array(n).fill(null)
  for (let k = 0; k < n; k++) {
    const xf = samples.camera(lc.camera.id, lo + k)
    if (!xf) continue
    positions[k] = xf.position
    const pose = sampler && subject !== undefined ? sampler.pose(subject, lo + k) : null
    if (!pose) continue
    const view: CameraView = cameraView(xf, lc.aspect)
    const eyes = landmarkPoint(pose, 'eyes')
    out[k] = !inFrame(view, eyes) && !inFrame(view, landmarkPoint(pose, 'chest'))
    eyesAt[k] = projectToView(view, eyes)
  }
  const issues: DirectorIssue[] = []
  const lost = new Array<boolean>(n).fill(false)
  for (const [s, e] of frameRuns(out, lo)) {
    if (e - s + 1 < SUBJECT_LOST_MIN_FRAMES) continue
    for (let f = s; f <= e; f++) lost[f - lo] = true
    issues.push({ ...base, code: 'CAMERA_SUBJECT_LOST', otherNodeId: subject, frameStart: s, frameEnd: e })
  }

  const first = eyesAt.findIndex((q, k) => q !== null && !lost[k])
  if (first >= 0) {
    const x0 = (eyesAt[first] as { x: number }).x
    const bad = new Array<boolean>(n).fill(false)
    const off = new Array<number>(n).fill(0)
    for (let k = 0; k < n; k++) {
      if (lost[k]) continue
      const q = eyesAt[k]
      if (!q) {
        bad[k] = out[k]
        continue
      }
      off[k] = Math.abs(q.x - x0)
      bad[k] = off[k] > DRIFT_NDC || Math.abs(q.x) > EDGE_X || Math.abs(q.y) > EDGE_Y
    }
    for (const [s, e] of frameRuns(bad, lo)) {
      if (e - s + 1 < DRIFT_MIN_FRAMES) continue
      let worst = 0
      for (let f = s; f <= e; f++) worst = Math.max(worst, off[f - lo])
      issues.push({ ...base, code: 'CAMERA_FRAMING_DRIFT', otherNodeId: subject, frameStart: s, frameEnd: e, value: round2(worst) })
    }
  }
  issues.push(...throughObstacles(lc, positions, lo, ctx, base))
  return issues
}

function throughObstacles(lc: LiveCut, positions: (Vec3 | null)[], lo: number, ctx: CameraLintContext, base: Omit<DirectorIssue, 'code'>): DirectorIssue[] {
  const flags = new Map<string, boolean[]>()
  for (const ob of ctx.obstacles) {
    if (ob.chain.has(lc.camera.id)) continue
    for (let k = 0; k < positions.length; k++) {
      const p = positions[k]
      if (!p || p.y < ob.fp.yMin || p.y > ob.fp.yMax || !pointInFootprint(ob.fp, p, CAMERA_OBSTACLE_INFLATE)) continue
      let list = flags.get(ob.reportId)
      if (!list) {
        list = new Array<boolean>(positions.length).fill(false)
        flags.set(ob.reportId, list)
      }
      list[k] = true
    }
  }
  const issues: DirectorIssue[] = []
  for (const [obstacleId, list] of flags) {
    for (const [frameStart, frameEnd] of frameRuns(list, lo)) {
      issues.push({ ...base, code: 'CAMERA_PATH_THROUGH_OBSTACLE', otherNodeId: obstacleId, frameStart, frameEnd })
    }
  }
  return issues
}

/** Moves over time and the state of compiled clips (see the module header). */
export function cameraMoveIssues(doc: DirectorDocument, fcurves: unknown, samples: LintSamples, ctx: CameraLintContext): DirectorIssue[] {
  const issues: DirectorIssue[] = []
  const unmeasured: string[] = []
  const nodes = doc.content.nodes ?? []
  const byId = new Map<string, DraftNode>(nodes.map((n) => [n?.id, n]))
  const isCharacter = (id: string): boolean => byId.get(id)?.type === 'character'
  const clipsOf = cameraClips(doc)
  const live = liveCuts(doc)

  for (const lc of live?.cuts ?? []) {
    const { cut, camera } = lc
    const base = { severity: 'warning' as const, clipId: issueClipId(doc, cut.id), nodeId: camera.id, sequenceId: live!.sequenceId }
    if (isMovingNote(cut)) {
      const subject = cutMoveSubject(doc, cut)
      const aim = (cut.director as { move?: { aim?: unknown } } | undefined)?.move?.aim
      if (subject !== undefined && !isCharacter(subject)) {
        issues.push({ ...base, code: 'CAMERA_MOVE_SUBJECT_MISSING', otherNodeId: subject, frameStart: cut.sourceFrameStart, frameEnd: cut.sourceFrameEnd })
      } else if (typeof aim === 'string' && !byId.has(aim)) {
        issues.push({ ...base, code: 'CAMERA_MOVE_SUBJECT_MISSING', otherNodeId: aim, frameStart: cut.sourceFrameStart, frameEnd: cut.sourceFrameEnd })
      } else if (subject === undefined && moveNeedsSubject(cut)) {
        // a delete cascade cleared the subject (03.1-06): the move cannot compile, so the cut plays static
        issues.push({ ...base, code: 'CAMERA_MOVE_SUBJECT_MISSING', frameStart: cut.sourceFrameStart, frameEnd: cut.sourceFrameEnd })
      }
    }
    const playing = (clipsOf.get(camera.id) ?? []).some((c) => c.frameStart <= cut.sourceFrameEnd && c.frameEnd >= cut.sourceFrameStart)
    if (!playing) continue
    const own = moveClipOf(doc, cut.id) as (CameraMotionClip & { director?: { subject?: unknown } }) | undefined
    const tagged = typeof own?.director?.subject === 'string' ? own.director.subject : undefined
    const subject = cutMoveSubject(doc, cut) ?? tagged
    const measured = subject !== undefined && isCharacter(subject)
    if (!measured) unmeasured.push(`camera-move:${cut.id}`)
    issues.push(...overTime(lc, measured ? subject : undefined, samples, ctx, base))
  }

  for (const [cameraId, clips] of clipsOf) {
    const camera = byId.get(cameraId)
    if (camera?.type !== 'camera' || clips.length === 0) continue
    const base = { severity: 'warning' as const, clipId: clips[0].id, nodeId: cameraId }
    if (cameraHasKeys(fcurves, cameraId)) issues.push({ ...base, code: 'CAMERA_KEYFRAMES_SUSPENDED' })
    const binding = camera.camera?.subject
    if (binding?.follow && subjectOverridesMotion(binding)) {
      issues.push({ ...base, code: 'CAMERA_MOVE_OVERRIDDEN', ...(typeof binding.nodeId === 'string' ? { otherNodeId: binding.nodeId } : {}) })
    }
    const sorted = [...clips].sort((a, b) => a.frameStart - b.frameStart || (a.id < b.id ? -1 : 1))
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i]
        const b = sorted[j]
        if (b.frameStart > a.frameEnd) break
        issues.push({
          code: 'CAMERA_MOVE_OVERLAP',
          severity: 'warning',
          clipId: b.id,
          otherClipId: a.id,
          nodeId: cameraId,
          frameStart: b.frameStart,
          frameEnd: Math.min(a.frameEnd, b.frameEnd),
        })
      }
    }
  }

  const cutById = new Map((live?.cuts ?? []).map((lc) => [lc.cut.id, lc.cut]))
  for (const p of moveSyncStatus(doc, fcurves, { deleted: ctx.deleted })) {
    const cut = p.cutId !== undefined ? cutById.get(p.cutId) : undefined
    issues.push({
      code: 'CAMERA_MOVE_OUT_OF_SYNC',
      severity: 'warning',
      clipId: p.clipId,
      ...(typeof p.cameraId === 'string' ? { nodeId: p.cameraId } : {}),
      ...(live && cut ? { sequenceId: live.sequenceId, frameStart: cut.sourceFrameStart, frameEnd: cut.sourceFrameEnd } : {}),
      detail: p.problem,
    })
  }
  ctx.unmeasured.push(...unmeasured)
  return issues
}

/** The camera's placed pose (no clips), as the framing solver and compileCutMove see it; on a frame a D-18 hold
 * covers, the pose it plays (the held end pose of its move). */
function staticPosition(doc: DirectorDocument, camera: DraftNode, frame: number, fps: number): Vec3 {
  const list = doc.content.timeline?.animation?.cameraMotionClips
  const clips = Array.isArray(list) ? list : []
  const held = clips.some((c) => isDirectorHoldClip(c) && c.target?.nodeId === camera.id && frame >= c.frameStart && frame <= c.frameEnd)
  const p = evaluateCameraPose(camera, held ? clips : [], frame, fps).position
  return { x: p[0], y: p[1], z: p[2] }
}

/** D-07 placement: inside an obstacle / subject blocked, one issue per camera + code. */
export function cameraPlacementIssues(doc: DirectorDocument, _fcurves: unknown, samples: LintSamples, ctx: CameraLintContext): DirectorIssue[] {
  const issues: DirectorIssue[] = []
  const seen = new Set<string>()
  const fps = safeFps(ctx.fps)
  const check = (camera: DraftNode, position: Vec3, frame: number, subjects: string[], exclude: string[], base: Omit<DirectorIssue, 'code'>) => {
    const sampler = ctx.sampler()
    const runs = subjects.length > 0 ? subjects : [undefined]
    for (const subjectId of runs) {
      const others = [...exclude, ...subjects.filter((s) => s !== subjectId)]
      const subject = subjectId !== undefined && sampler.pose(subjectId, frame) ? subjectId : undefined
      for (const w of placementWarnings(doc, sampler, { position, frame, subjectId: subject, excludeIds: others })) {
        if (w.code !== 'CAMERA_INSIDE_OBSTACLE' && w.code !== 'CAMERA_SUBJECT_BLOCKED') continue
        const key = `${camera.id}|${w.code}`
        if (seen.has(key)) continue
        seen.add(key)
        const inside = w.code === 'CAMERA_INSIDE_OBSTACLE'
        const other = inside ? w.nodeId : w.otherNodeId
        issues.push({
          ...base,
          code: w.code,
          ...(other !== undefined ? { otherNodeId: other } : {}),
          ...(!inside && subject !== undefined ? { detail: subject } : {}),
          frameStart: frame,
          frameEnd: frame,
        })
      }
    }
  }

  const live = liveCuts(doc)
  for (const { cut, camera } of live?.cuts ?? []) {
    const f = cut.sourceFrameStart
    const position = samples.camera(camera.id, f)?.position ?? staticPosition(doc, camera, f, fps)
    const rec = framingRecordOf(camera)
    const subject = cutMoveSubject(doc, cut)
    const exclude = rec ? [...rec.request.subjects, ...(rec.request.over ? [rec.request.over] : [])].filter((id) => id !== subject) : []
    const base = { severity: 'warning' as const, clipId: issueClipId(doc, cut.id), nodeId: camera.id, sequenceId: live!.sequenceId }
    check(camera, { x: position.x, y: position.y, z: position.z }, f, subject !== undefined ? [subject] : [], exclude, base)
  }
  for (const camera of doc.content.nodes ?? []) {
    if (camera?.type !== 'camera') continue
    const rec = framingRecordOf(camera)
    if (!rec) continue
    const f = rec.solved.frame
    const position = staticPosition(doc, camera, f, fps)
    const exclude = rec.request.over ? [rec.request.over] : []
    check(camera, { x: position.x, y: position.y, z: position.z }, f, [...rec.request.subjects], exclude, { severity: 'warning', clipId: camera.id, nodeId: camera.id })
  }
  return issues
}
