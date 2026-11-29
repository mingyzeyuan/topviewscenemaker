// Topview Director: keep compiled camera moves in step with the cut list (CAM-01, D-08, D-14). Each moving cut of
// the ACTIVE sequence owns one CameraMotionClip `<cutId>__move` on its camera. A sync pass recompiles every moving
// cut and rewrites its clip only when the result differs (same inputs -> zero changes). Ownership follows the scene
// script rules: a clip whose `written` hash no longer matches (trimmed, dragged or rippled in Studio) is kept and
// reported, a clip the user deleted in Studio is not recreated, `force` overrides both, and so does a targeted edit of
// that cut (`forceCutIds`). Clips of locked cameras are never touched; upstream (non-director) clips neither.
// D-18 (05-25, replaces Phase 3.1 D-08): after a moving cut the camera holds its end pose until the frame before its
// next camera motion clip, or to the timeline end. Each pass derives one constant clip `<cutId>__hold` per move with a
// later gap (deriveHolds); holds are data only, never moves: not in `written` / `removed`, never tombstone-blocked.
// Pure: clones the document once, never throws for bad data (a malformed fcurves file throws like the sampler).
import type { CameraMotionClip, DirectorDocument, DraftNode } from '../../../contract/types'
import { evaluateCameraPose } from '../../camera/CameraRig'
import { safeFps } from '../../timecode'
import { activeCutSequence } from '../cuts'
import type { DirectorCut, ShotMove } from '../cuts'
import type { DeletedRef, EditWarning } from '../edits'
import { ownedHash, stableStringify } from '../sceneScript'
import { bakeHoldClip, bakeMoveClip, holdClipId, isDirectorHoldClip, isDirectorMoveClip, moveClipId } from './bake'
import type { DirectorMoveClip } from './bake'
import { createSubjectSampler } from './body'
import type { SubjectSampler } from './body'
import { compileCutMove } from './moves'
import type { MoveWarning } from './moves'

export interface MoveReport {
  cutId: string
  clipId: string
  cameraId: string
  move: ShotMove
  status: 'written' | 'unchanged' | 'removed' | 'skipped' | 'none'
  subject?: string
  reason?: string
}

export interface MoveSkip {
  kind: 'move'
  id: string
  reason: 'edited-outside-script' | 'deleted-in-studio' | 'camera-locked'
}

export interface SyncResult {
  document: DirectorDocument
  moves: MoveReport[]
  /** move clip ids written (new or replaced) */
  written: string[]
  /** move clip ids removed */
  removed: string[]
  skipped: MoveSkip[]
  warnings: EditWarning[]
  /** D-18 hold clip ids written (new or replaced) and removed; not part of written / removed */
  holds: { written: string[]; removed: string[] }
}

export interface SyncOptions {
  /** regenerate clips edited or deleted in Studio, remove edited orphans */
  force?: boolean
  /** cuts a targeted edit just changed: their own clip is regenerated / recreated like with force */
  forceCutIds?: ReadonlySet<string>
  /** tombstoned clip ids from the Python store */
  deleted?: DeletedRef[]
  /** cut id -> scene script id, tagged on the compiled clip (else cut.director.scriptId) */
  scriptCutIds?: Map<string, string>
}

export type SyncProblem = {
  cutId?: string
  clipId: string
  cameraId: string
  problem: 'range' | 'inputs' | 'orphan' | 'missing' | 'deleted-in-studio'
  hint: string
}

/** Python entity ids are capped at 128 characters (director_operations.py). */
const MAX_ID = 128

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

type Compiled = { clip: DirectorMoveClip | null; warnings: EditWarning[]; reason?: string; subject?: string }

interface Env {
  doc: DirectorDocument
  fcurves: unknown
  fps: number
  sequenceId: string
  sampler: () => SubjectSampler
}

function envOf(doc: DirectorDocument, fcurves: unknown): Env | null {
  const seq = activeCutSequence(doc)
  if (!seq) return null
  let sampler: SubjectSampler | null = null
  return {
    doc,
    fcurves,
    fps: safeFps(doc.content.timeline.fps),
    sequenceId: seq.id,
    sampler: () => {
      if (!sampler) sampler = createSubjectSampler(doc, fcurves)
      return sampler
    },
  }
}

function liveCuts(doc: DirectorDocument): DirectorCut[] {
  const clips = activeCutSequence(doc)?.clips
  return Array.isArray(clips) ? (clips as DirectorCut[]).filter((c) => isObj(c) && typeof c.id === 'string') : []
}

const isMoving = (cut: DirectorCut): boolean => {
  const move = cut.director?.shot?.move
  return move !== undefined && move !== 'static'
}

function toEditWarning(w: MoveWarning, cameraId: string): EditWarning {
  return { code: w.code, message: w.message, cutId: w.cutId, nodeId: w.nodeId ?? cameraId }
}

/** Compile + bake one cut on the (unmodified) document; null clip = this cut has no move to play. */
function compileOne(env: Env, cut: DirectorCut, scriptId: string | undefined): Compiled {
  const clipId = moveClipId(cut.id)
  if (clipId.length > MAX_ID) {
    const message = `cut ${cut.id}: the id is too long for its move clip ${clipId} (cut ids of moving cuts: at most ${MAX_ID - 6} characters)`
    return { clip: null, warnings: [{ code: 'CAMERA_MOVE_ID_TOO_LONG', message, cutId: cut.id }], reason: message }
  }
  const r = compileCutMove(env.sampler(), cut, { sequenceId: env.sequenceId, fps: env.fps, fcurves: env.fcurves })
  if (!r.ok) return { clip: null, warnings: [{ code: r.code, message: r.message, cutId: cut.id }], reason: r.message }
  const warnings = r.warnings.map((w) => toEditWarning(w, cut.cameraNodeId))
  if (!r.value) return { clip: null, warnings, ...(warnings[0] ? { reason: warnings[0].message } : {}) }
  const v = r.value
  const clip = bakeMoveClip(cut, v.cameraId, v.samples, env.fps, {
    cutId: cut.id,
    sequenceId: env.sequenceId,
    move: v.move,
    ...(v.subject !== undefined ? { subject: v.subject } : {}),
    ...(scriptId !== undefined ? { scriptId } : {}),
    inputs: v.inputs,
  })
  return { clip, warnings, ...(v.subject !== undefined ? { subject: v.subject } : {}) }
}

const edited = (c: DirectorMoveClip): boolean => c.director.written !== ownedHash(c)

function lockedCamera(doc: DirectorDocument, id: string | undefined): boolean {
  if (id === undefined) return false
  const node: DraftNode | undefined = doc.content.nodes.find((n) => n?.id === id)
  return node?.locked === true
}

function deletedMap(refs: DeletedRef[] | undefined): Map<string, DeletedRef['by']> {
  const out = new Map<string, DeletedRef['by']>()
  for (const ref of Array.isArray(refs) ? refs : []) {
    if (isObj(ref) && typeof ref.id === 'string') out.set(ref.id, ref.by === 'studio' ? 'studio' : 'cli')
  }
  return out
}

/**
 * Recompile the moves of the active sequence (see the module header for the ownership rules). Clip order is kept:
 * replaced clips stay in place, new clips are appended in cut order; `cameraMotionClips` is created only when a
 * clip is written.
 */
export function syncCameraMoves(doc: DirectorDocument, fcurves: unknown, opts: SyncOptions = {}): SyncResult {
  const staged = structuredClone(doc)
  const result: SyncResult = { document: staged, moves: [], written: [], removed: [], skipped: [], warnings: [], holds: { written: [], removed: [] } }
  const anim = staged?.content?.timeline?.animation
  if (!isObj(anim)) return result
  const force = opts.force === true
  const forced = (cutId: string) => force || opts.forceCutIds?.has(cutId) === true
  const deletedBy = deletedMap(opts.deleted)
  const original: CameraMotionClip[] = Array.isArray(anim.cameraMotionClips) ? anim.cameraMotionClips : []
  let next: CameraMotionClip[] = [...original]
  const owned = new Map<string, DirectorMoveClip>()
  for (const c of original) if (isDirectorMoveClip(c)) owned.set(c.id, c)
  const otherIds = new Set(original.filter((c) => !isDirectorMoveClip(c) && !isDirectorHoldClip(c)).map((c) => c?.id))
  const drop = new Set<string>()
  const handled = new Set<string>()
  const env = envOf(staged, fcurves)

  const skip = (report: Omit<MoveReport, 'status' | 'reason'>, reason: MoveSkip['reason']) => {
    result.skipped.push({ kind: 'move', id: report.clipId, reason })
    result.moves.push({ ...report, status: 'skipped', reason })
  }

  for (const cut of env ? liveCuts(staged) : []) {
    const clipId = moveClipId(cut.id)
    if (handled.has(clipId)) continue
    handled.add(clipId)
    const existing = owned.get(clipId)
    const move = (cut.director?.shot?.move ?? 'static') as ShotMove
    const base = { cutId: cut.id, clipId, cameraId: cut.cameraNodeId, move }
    if (!existing && !isMoving(cut)) {
      result.moves.push({ ...base, status: 'none' })
      continue
    }
    if (lockedCamera(staged, cut.cameraNodeId) || lockedCamera(staged, existing?.target?.nodeId)) {
      skip(base, 'camera-locked')
      continue
    }
    if (otherIds.has(clipId)) {
      const message = `cut ${cut.id}: clip id ${clipId} is used by a camera motion clip the director does not own`
      result.warnings.push({ code: 'CAMERA_MOVE_ID_TAKEN', message, cutId: cut.id, clipId })
      result.moves.push({ ...base, status: 'none', reason: message })
      continue
    }
    const scriptId = opts.scriptCutIds?.get(cut.id) ?? cut.director?.scriptId
    const c = isMoving(cut) ? compileOne(env as Env, cut, scriptId) : { clip: null, warnings: [] as EditWarning[] }
    result.warnings.push(...c.warnings)
    const report = { ...base, ...(c.subject !== undefined ? { subject: c.subject } : {}) }
    if (!c.clip) {
      if (!existing) {
        result.moves.push({ ...report, status: 'none', ...(c.reason ? { reason: c.reason } : {}) })
      } else if (edited(existing) && !forced(cut.id)) {
        skip(report, 'edited-outside-script')
      } else {
        drop.add(clipId)
        result.removed.push(clipId)
        result.moves.push({ ...report, status: 'removed', ...(c.reason ? { reason: c.reason } : {}) })
      }
      continue
    }
    if (existing) {
      if (edited(existing) && !forced(cut.id)) {
        skip(report, 'edited-outside-script')
      } else if (stableStringify(existing) === stableStringify(c.clip)) {
        result.moves.push({ ...report, status: 'unchanged' })
      } else {
        next = next.map((x) => (x === existing ? c.clip! : x))
        result.written.push(clipId)
        result.moves.push({ ...report, status: 'written' })
      }
      continue
    }
    if (deletedBy.get(clipId) === 'studio' && !forced(cut.id)) {
      skip(report, 'deleted-in-studio')
      continue
    }
    next.push(c.clip)
    result.written.push(clipId)
    result.moves.push({ ...report, status: 'written' })
  }

  // orphans: owned clips whose cut left the active sequence (or there is no active sequence any more)
  for (const [clipId, clip] of owned) {
    if (handled.has(clipId)) continue
    const report = { cutId: clip.director.cutId, clipId, cameraId: clip.target?.nodeId, move: clip.director.move }
    if (lockedCamera(staged, clip.target?.nodeId)) skip(report, 'camera-locked')
    else if (edited(clip) && !force) skip(report, 'edited-outside-script')
    else {
      drop.add(clipId)
      result.removed.push(clipId)
      result.moves.push({ ...report, status: 'removed', reason: 'orphan' })
    }
  }

  if (drop.size > 0) next = next.filter((c) => !drop.has(c?.id))
  const held = deriveHolds(staged, next)
  result.holds = { written: held.written, removed: held.removed }
  const holdsChanged = held.written.length > 0 || held.removed.length > 0
  if (result.written.length > 0 || result.removed.length > 0 || holdsChanged) anim.cameraMotionClips = held.list
  return result
}

/**
 * D-18: the hold set for `list` (the clips after the move pass). For every director move clip M on an unlocked camera
 * C: start = M.frameEnd + 1, end = (frameStart of the next non-hold clip on C still playing after M) - 1, else the
 * timeline end; end >= start -> `<cutId>__hold` at M's raw pose on M.frameEnd. Cuts are not consulted, so later
 * static cuts on C lie inside the hold. Unchanged holds keep their object (zero changes for the same inputs); holds
 * on locked cameras stay as they are; an id used by a clip the director does not own gets no hold. Derived holds go
 * after the other clips, so any other clip covering the same frame wins in the camera evaluator.
 */
function deriveHolds(doc: DirectorDocument, list: CameraMotionClip[]): { list: CameraMotionClip[]; written: string[]; removed: string[] } {
  const fps = safeFps(doc.content.timeline.fps)
  const timelineEnd = doc.content.timeline.frameEnd
  const current = new Map<string, CameraMotionClip>()
  for (const c of list) if (isDirectorHoldClip(c) && !lockedCamera(doc, c.target?.nodeId)) current.set(c.id, c)
  const base = list.filter((c) => !current.has(c?.id) || !isDirectorHoldClip(c))
  const taken = new Set(base.map((c) => c?.id))
  const derived: CameraMotionClip[] = []
  const written: string[] = []
  for (const m of base) {
    if (!isDirectorMoveClip(m) || !Number.isInteger(m.frameEnd)) continue
    const cameraId = m.target?.nodeId
    if (typeof cameraId !== 'string' || lockedCamera(doc, cameraId)) continue
    const node = doc.content.nodes.find((n) => n?.id === cameraId && n.type === 'camera')
    const id = holdClipId(m.director.cutId)
    if (!node || taken.has(id)) continue
    let end = Number.isInteger(timelineEnd) ? timelineEnd : -Infinity
    for (const c of base) {
      if (c === m || c?.target?.nodeId !== cameraId || isDirectorHoldClip(c)) continue
      if (typeof c.frameStart !== 'number' || !(c.frameEnd > m.frameEnd)) continue
      end = Math.min(end, c.frameStart - 1)
    }
    const start = m.frameEnd + 1
    if (end < start) continue
    const p = evaluateCameraPose(node, [m], m.frameEnd, fps)
    const pose = {
      position: { x: p.position[0], y: p.position[1], z: p.position[2] },
      lookAt: { x: p.lookAt[0], y: p.lookAt[1], z: p.lookAt[2] },
      fov: p.fov,
    }
    const fresh = bakeHoldClip(m.id, m.director.cutId, cameraId, start, end, pose, fps)
    const old = current.get(id)
    if (old && stableStringify(old) === stableStringify(fresh)) derived.push(old)
    else {
      derived.push(fresh)
      written.push(id)
    }
    taken.add(id)
  }
  const kept = new Set(derived.map((c) => c.id))
  const removed = [...current.keys()].filter((id) => !kept.has(id))
  return { list: [...base, ...derived], written, removed }
}

const MOVE_SYNC_HINT = 'run `director move-sync` (add --force for clips edited in Studio)'

/**
 * Read-only: where the compiled moves no longer match the active cut list. `range` = clip range differs from the
 * cut, `inputs` = recompiling would change the clip, `orphan` = owned clip without a moving cut, `missing` = a
 * moving cut on an unlocked camera that would compile but has no clip, `deleted-in-studio` = the user deleted it.
 */
export function moveSyncStatus(doc: DirectorDocument, fcurves: unknown, opts: { deleted?: DeletedRef[] } = {}): SyncProblem[] {
  const anim = doc?.content?.timeline?.animation
  if (!isObj(anim)) return []
  const clips: CameraMotionClip[] = Array.isArray(anim.cameraMotionClips) ? anim.cameraMotionClips : []
  const owned = new Map<string, DirectorMoveClip>()
  for (const c of clips) if (isDirectorMoveClip(c)) owned.set(c.id, c)
  const deletedBy = deletedMap(opts.deleted)
  const env = envOf(doc, fcurves)
  const out: SyncProblem[] = []
  const handled = new Set<string>()
  for (const cut of env ? liveCuts(doc) : []) {
    if (!isMoving(cut)) continue
    const clipId = moveClipId(cut.id)
    if (handled.has(clipId)) continue
    handled.add(clipId)
    const clip = owned.get(clipId)
    const base = { cutId: cut.id, clipId, cameraId: cut.cameraNodeId }
    if (clip) {
      if (clip.frameStart !== cut.sourceFrameStart || clip.frameEnd !== cut.sourceFrameEnd) {
        out.push({ ...base, cameraId: clip.target?.nodeId ?? cut.cameraNodeId, problem: 'range', hint: MOVE_SYNC_HINT })
        continue
      }
      const scriptId = clip.director.scriptId
      const fresh = compileOne(env as Env, cut, scriptId).clip
      if (!fresh || fresh.director.inputs !== clip.director.inputs) {
        out.push({ ...base, problem: 'inputs', hint: MOVE_SYNC_HINT })
      }
      continue
    }
    if (deletedBy.get(clipId) === 'studio') {
      out.push({ ...base, problem: 'deleted-in-studio', hint: `run \`director move-sync --force\` or \`director move --cut ${cut.id}\`` })
      continue
    }
    if (lockedCamera(doc, cut.cameraNodeId)) continue
    if (compileOne(env as Env, cut, undefined).clip) out.push({ ...base, problem: 'missing', hint: MOVE_SYNC_HINT })
  }
  for (const [clipId, clip] of owned) {
    if (handled.has(clipId)) continue
    out.push({ cutId: clip.director.cutId, clipId, cameraId: clip.target?.nodeId, problem: 'orphan', hint: MOVE_SYNC_HINT })
  }
  return out
}
