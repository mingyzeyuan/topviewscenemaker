// Topview Director: read-only camera and move summaries for `director show` (CAM-01, CAM-02, D-06). Per camera: its
// framing record, locked flag and lens; per cut of the active sequence: its move, the compiled clip's status and
// the camera pose the clip plays at the cut's first, middle and last frame. Pure and deterministic: numbers are
// rounded to 4 decimals, nothing is written.
import type { CameraMotionClip, DirectorDocument, DraftNode, Vec3 } from '../../../contract/types'
import { evaluateCameraPose } from '../../camera/CameraRig'
import { fovToFocalLength } from '../../camera/focalLength'
import { safeFps } from '../../timecode'
import { activeCutSequence } from '../cuts'
import type { DirectorCut, ShotAngle, ShotMove, ShotSize } from '../cuts'
import type { DeletedRef } from '../edits'
import { ownedHash } from '../sceneScript'
import { timeOut } from '../time'
import { isDirectorMoveClip, moveClipId } from './bake'
import type { DirectorMoveClip } from './bake'
import { framingRecordOf } from './framing'
import type { CameraSide } from './framing'
import { cutMoveSubject } from './moves'
import type { MoveSpec } from './moves'
import { moveSyncStatus } from './sync'
import type { SyncProblem } from './sync'

export interface CameraSummary {
  id: string
  framing: null | {
    subjects: { id: string; name?: string }[]
    size: ShotSize
    angle?: ShotAngle
    side?: CameraSide
    over?: string
    shoulder?: 'left' | 'right'
    /** the frame the placement was solved on */
    at: { seconds: number; frame: number }
    focalLength: number
    distance: number
  }
  locked: boolean
  /** scene script camera whose node changed since the script wrote it (false for cameras no script owns) */
  edited: boolean
  fov: number | null
  focalLength: number | null
}

export interface MovePose {
  frame: number
  position: Vec3
  lookAt: Vec3
  fov: number
}

export type CutMoveStatus = 'compiled' | 'edited' | 'out-of-sync' | 'missing' | 'deleted-in-studio' | 'none'

export interface CutMoveSummary {
  cutId: string
  kind: ShotMove | null
  spec: MoveSpec | null
  clipId: string | null
  status: CutMoveStatus
  subject: string | null
  poses: null | { start: MovePose; mid: MovePose; end: MovePose }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function r4(v: number): number {
  const x = Math.round(v * 1e4) / 1e4
  return x === 0 ? 0 : x
}

const v3 = (a: number[]): Vec3 => ({ x: r4(a[0]), y: r4(a[1]), z: r4(a[2]) })

function nodesOf(doc: DirectorDocument): DraftNode[] {
  const nodes = doc?.content?.nodes
  return Array.isArray(nodes) ? nodes.filter((n) => isObj(n) && typeof n.id === 'string') : []
}

function scriptEdited(node: DraftNode): boolean {
  const director = (node as DraftNode & { director?: unknown }).director
  if (!isObj(director) || typeof director.scriptId !== 'string' || typeof director.written !== 'string') return false
  return director.written !== ownedHash(node)
}

/** Every camera node in document order. */
export function cameraSummaries(doc: DirectorDocument): CameraSummary[] {
  const nodes = nodesOf(doc)
  const fps = safeFps(doc?.content?.timeline?.fps)
  const nameOf = (id: string): string | undefined => {
    const name = nodes.find((n) => n.id === id)?.name
    return typeof name === 'string' ? name : undefined
  }
  return nodes.filter((n) => n.type === 'camera').map((node) => {
    const rec = framingRecordOf(node)
    const rawFov = node.camera?.fov
    const fov = finite(rawFov) ? rawFov : null
    let framing: CameraSummary['framing'] = null
    if (rec) {
      const q = rec.request
      const name = (id: string) => {
        const n = nameOf(id)
        return n === undefined ? { id } : { id, name: n }
      }
      framing = {
        subjects: q.subjects.map(name),
        size: q.size,
        ...(q.angle !== undefined ? { angle: q.angle } : {}),
        ...(q.side !== undefined ? { side: q.side } : {}),
        ...(q.over !== undefined ? { over: q.over } : {}),
        ...(q.shoulder !== undefined ? { shoulder: q.shoulder } : {}),
        at: timeOut(rec.solved.frame, fps),
        focalLength: r4(rec.solved.focalLength),
        distance: r4(rec.solved.distance),
      }
    }
    return {
      id: node.id,
      framing,
      locked: node.locked === true,
      edited: scriptEdited(node),
      fov: fov === null ? null : r4(fov),
      focalLength: fov === null ? null : r4(fovToFocalLength(fov)),
    }
  })
}

const OUT_OF_SYNC: readonly SyncProblem['problem'][] = ['range', 'inputs', 'orphan']

/**
 * One summary per cut of the active sequence, in cut order. Status: `edited` = the compiled clip was changed in
 * Studio (sync keeps it); `out-of-sync` = the clip no longer matches the cut (`director move-sync`); `missing` = a
 * moving cut without a clip; `deleted-in-studio` = the user deleted the clip (pass the tombstones in `opts.deleted`);
 * `compiled` = the clip matches; `none` = a static cut. Poses are the camera as it plays, given when a clip exists.
 * D-18 hold clips (`<cutId>__hold`) are not moves: they never give a cut a clipId or a status, but the poses read them
 * (a trimmed move's cut end is the held pose).
 */
export function cutMoveSummaries(doc: DirectorDocument, fcurves: unknown, opts: { deleted?: DeletedRef[] } = {}): CutMoveSummary[] {
  const seq = activeCutSequence(doc)
  const cuts = (Array.isArray(seq?.clips) ? seq.clips : []).filter((c) => isObj(c) && typeof c.id === 'string') as DirectorCut[]
  if (cuts.length === 0) return []
  const fps = safeFps(doc.content.timeline.fps)
  const anim = doc.content.timeline.animation
  const clips: CameraMotionClip[] = isObj(anim) && Array.isArray(anim.cameraMotionClips) ? anim.cameraMotionClips : []
  const owned = new Map<string, DirectorMoveClip>()
  for (const c of clips) if (isDirectorMoveClip(c)) owned.set(c.id, c)
  const problems = new Map(moveSyncStatus(doc, fcurves, opts).map((p) => [p.clipId, p.problem]))
  const nodes = nodesOf(doc)

  const pose = (node: DraftNode, frame: number): MovePose => {
    const p = evaluateCameraPose(node, clips, frame, fps)
    return { frame, position: v3(p.position), lookAt: v3(p.lookAt), fov: r4(p.fov) }
  }

  return cuts.map((cut) => {
    const kind = cut.director?.shot?.move ?? null
    const spec = isObj(cut.director?.move) ? (cut.director.move as MoveSpec) : null
    const moving = kind !== null && kind !== 'static'
    const clip = owned.get(moveClipId(cut.id))
    const problem = problems.get(moveClipId(cut.id))
    let status: CutMoveStatus
    if (clip && clip.director.written !== ownedHash(clip)) status = 'edited'
    else if (problem === 'deleted-in-studio') status = 'deleted-in-studio'
    else if (problem !== undefined && OUT_OF_SYNC.includes(problem)) status = 'out-of-sync'
    else if (clip) status = 'compiled'
    else status = moving ? 'missing' : 'none'
    const subject = clip?.director.subject ?? cutMoveSubject(doc, cut) ?? null
    const camera = clip ? nodes.find((n) => n.id === clip.target?.nodeId && n.type === 'camera') : undefined
    const s = cut.sourceFrameStart
    const e = cut.sourceFrameEnd
    const poses = camera ? { start: pose(camera, s), mid: pose(camera, Math.floor((s + e) / 2)), end: pose(camera, e) } : null
    return { cutId: cut.id, kind, spec, clipId: clip ? clip.id : null, status, subject: moving || clip ? subject : null, poses }
  })
}
