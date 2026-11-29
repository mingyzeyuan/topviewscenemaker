// Topview Director: targeted director edits (paths, lines, cuts, timeline, reference bindings, identity colours, locks) staged on a cloned document.
// D-01 small commands: each edit compiles seconds/frames (D-03), relative targets (D-10..D-12, D-17), the default
// walking speed (D-16), offscreen lines (D-15) and shot notes (D-04) into the Phase 2 data model. The whole batch is
// refused only when it introduces NEW structural errors (D-06). Pure: never mutates the input, never throws for bad
// input (every failure is an EditFailure). Node (director-cli) calls applyDirectorEdits; the scene script reuses
// compilePath / compileLine / compileCuts.
import type {
  DirectorDocument,
  DraftNode,
  EditSequence,
  PathWaypoint,
  ScriptClip,
  WaypointFacing,
  WaypointPathClip,
} from '../../contract/types'
import { cameraNumericAspect } from '../../contract/cameraAspect'
import type { Vec3 } from '../../contract/types'
import { buildCameraNode } from '../studioIntents'
import { safeFps } from '../timecode'
import { moveClipId } from './camera/bake'
import { createSubjectSampler } from './camera/body'
import type { HeightSource, SubjectSampler } from './camera/body'
import { CAMERA_SIDES, solveFraming } from './camera/framing'
import type { CameraSide, FramingInput, FramingRecord, FramingSolution, FramingWarning } from './camera/framing'
import { compileCutMove } from './camera/moves'
import type { MoveSpec } from './camera/moves'
import { syncCameraMoves } from './camera/sync'
import type { MoveReport, MoveSkip, SyncResult } from './camera/sync'
import { parseColorInput } from './colors'
import type { PaletteId } from './colors'
import type { DirectorCut, ShotAngle, ShotMove, ShotNote, ShotSize } from './cuts'
import {
  DIRECTOR_CUTS_SEQUENCE_ID,
  SHOT_ANGLES,
  SHOT_MOVES,
  SHOT_SIZES,
  activeCutSequence,
  nextCutId,
  overwriteCutRange,
  removeCut,
  validateMoveSpec,
  validateShotNote,
} from './cuts'
import type { NodeBounds } from './geometry'
import { findNode } from './nodes'
import type { NodeLookup, NodeRef } from './nodes'
import { newStructuralErrors } from './structure'
import { lockTargetIds } from './studio/lock'
import { createTargetContext, resolveFacing, resolveTarget } from './targets'
import type { FacingSpec, ResolvedTarget, TargetContext, TargetSpec } from './targets'
import { parseDuration, parseInstant, parseRange, rangeOut, timeOut } from './time'
import type { TimeInput } from './time'
import { buildWaypointPlan } from './waypointPath'

/** Default walking speed in m/s for waypoints without a time (D-16). */
export const DEFAULT_WALK_SPEED = 1.4

export interface WaypointSpec {
  id?: string
  at?: TimeInput
  wait?: TimeInput
  x?: number
  z?: number
  to?: NodeRef
  target?: TargetSpec
  facing?: FacingSpec
}

export interface PathSpec {
  id?: string
  character: NodeRef
  start?: TimeInput
  speed?: number
  startFacing?: FacingSpec
  waypoints: WaypointSpec[]
}

export interface LineSpec {
  id?: string
  character: NodeRef
  kind: 'action' | 'dialogue'
  text: string
  start: TimeInput
  end: TimeInput
  tone?: string
  to?: NodeRef
  offscreen?: boolean
}

/** Move parameters as written by the agent: subject / aim may be names or ids (resolved at write). */
export type MoveSpecInput = Omit<MoveSpec, 'subject' | 'aim'> & { subject?: NodeRef; aim?: NodeRef | Vec3 }

/** `end` omitted = next cut start - 1 (last cut: timeline end). `move` needs shot.move (the kind). */
export interface CutSpec {
  id?: string
  camera: NodeRef
  start: TimeInput
  end?: TimeInput
  shot?: ShotNote
  move?: MoveSpecInput
}

/** Place a camera from intent (CAM-02, D-06): one or two subjects, size, angle, side, optional over-the-shoulder. */
export interface FrameSpec {
  camera: NodeRef
  name?: string
  subject?: NodeRef
  subjects?: NodeRef[]
  size: ShotSize
  angle?: ShotAngle
  side?: CameraSide
  over?: NodeRef
  shoulder?: 'left' | 'right'
  at?: TimeInput
  lens?: number
  distance?: number
  tilt?: number
}

export type DirectorEdit =
  | { op: 'timeline'; duration: TimeInput }
  | ({ op: 'path' } & PathSpec)
  | { op: 'path-clear'; character: NodeRef }
  | ({ op: 'line' } & LineSpec)
  | { op: 'line-remove'; id: string }
  | { op: 'cuts'; sequence?: string; cuts: CutSpec[] }
  | { op: 'cut'; id?: string; camera?: NodeRef; start?: TimeInput; end?: TimeInput; shot?: ShotNote; move?: MoveSpecInput }
  | { op: 'cut-remove'; id: string }
  | ({ op: 'frame' } & FrameSpec)
  | ({ op: 'move'; cut: string; move?: ShotMove } & MoveSpecInput)
  | { op: 'move-sync'; force?: boolean }
  | ({ op: 'ref'; node?: NodeRef; scene?: true } & ReferenceSpec)
  | { op: 'ref-remove'; node?: NodeRef; scene?: true; id?: string }
  | { op: 'setting'; text: string; seed?: number }
  | { op: 'setting-clear' }
  | { op: 'character'; character: NodeRef; color: string | null }
  /** 05.1 D-04: lock or unlock set nodes (node.locked); exactly one of nodes / scope */
  | { op: 'lock'; nodes?: NodeRef[]; scope?: 'props' | 'all'; locked: boolean }

/** A reference image binding (D-09); the CLI copies the file to .topview-3d/references/<file> first. */
export interface ReferenceSpec {
  id: string
  file: string
  description: string
}

export type DirectorEditErrorCode =
  | 'DIRECTOR_EDIT_INVALID'
  | 'DIRECTOR_TARGET_NOT_FOUND'
  | 'DIRECTOR_TARGET_AMBIGUOUS'
  | 'DIRECTOR_STRUCTURE_INVALID'
  | 'DIRECTOR_SCRIPT_CONFLICT'
  | 'DIRECTOR_CUT_NOT_FOUND'
  | 'DIRECTOR_LINE_NOT_FOUND'
  | 'DIRECTOR_PATH_NOT_FOUND'
  | 'DIRECTOR_MOVE_SUBJECT_REQUIRED'
  | 'DIRECTOR_FRAME_INVALID'
  | 'DIRECTOR_CAMERA_LOCKED'
  | 'DIRECTOR_REF_NOT_FOUND'

/** details.index = edit index when known. */
export interface EditFailure {
  ok: false
  code: DirectorEditErrorCode
  message: string
  details?: unknown
}

type Instant = { seconds: number; frame: number }

export interface ResolvedWaypoint {
  id: string
  x: number
  z: number
  arrive: Instant
  depart: Instant
  timed: 'given' | 'walking-speed'
  target?: ResolvedTarget
  facing?: unknown
  rounded?: boolean
}

export type ResolvedItem =
  | {
      kind: 'path'
      id: string
      characterId: string
      characterName?: string
      start: Instant
      end: Instant
      waypoints: ResolvedWaypoint[]
      /** metresPerSecond = leg average (length / time), the number lint judges; cruise = eased peak speed. */
      legs: { from: string; to: string; metresPerSecond: number; cruiseMetresPerSecond: number }[]
    }
  | {
      kind: 'line'
      id: string
      characterId: string
      lineKind: string
      range: ReturnType<typeof rangeOut>
      addressee?: string
      offscreen?: boolean
      rounded?: boolean
    }
  | {
      kind: 'cut'
      id: string
      cameraNodeId: string
      cameraName?: string
      range: ReturnType<typeof rangeOut>
      shot?: ShotNote
      move?: MoveSpec
    }
  | { kind: 'timeline'; start: Instant; end: Instant; frames: number }
  | { kind: 'removed'; entity: 'path' | 'line' | 'cut' | 'ref' | 'setting'; id: string }
  | { kind: 'setting'; text: string; seed: number | null }
  /** identity colour (D-09); color null = cleared */
  | { kind: 'character'; id: string; name?: string; color: { hex: string; name: PaletteId } | null }
  /** 05.1 D-04: the nodes whose lock changed (empty when nothing changed) */
  | { kind: 'lock'; locked: boolean; nodes: { id: string; name?: string; type: string }[] }
  | {
      kind: 'ref'
      id: string
      file: string
      description: string
      bind: { type: 'character' | 'prop' | 'scene'; nodeId: string | null; nodeName: string | null }
    }
  | CameraResolved

/** The `frame` report (D-06); numbers rounded to 4 decimals, distance = camera to aim (m). */
export interface CameraResolved {
  kind: 'camera'
  id: string
  name?: string
  created: boolean
  position: Vec3
  lookAt: Vec3
  rotation: Vec3
  fov: number
  focalLength: number
  distance: number
  size: ShotSize
  angle: ShotAngle
  side?: CameraSide
  over?: string
  shoulder?: 'left' | 'right'
  at: Instant
  subjects: { id: string; name?: string; height: number; heightSource: HeightSource }[]
  screen: FramingSolution['screen']
  warnings: FramingWarning[]
}

/** nodeId / cutId / clipId / otherNodeId name what the warning is about (camera warnings, D-07). */
export type EditWarning = {
  code: string
  message: string
  index?: number
  nodeId?: string
  otherNodeId?: string
  cutId?: string
  clipId?: string
}

export interface EditSuccess {
  ok: true
  document: DirectorDocument
  resolved: ResolvedItem[]
  /** ids of clips / cuts the edits created or changed */
  written: string[]
  /** written ids that were tombstoned (deleted before) */
  recreated: string[]
  warnings: EditWarning[]
  /** the end-of-call move sync: one report per cut whose move clip was considered (status none omitted) */
  moves?: MoveReport[]
  skipped?: MoveSkip[]
  /** move clip ids the sync removed */
  removed?: string[]
  /** D-18 hold clip ids the sync wrote / removed (only when non-empty; never part of written) */
  holds?: { written: string[]; removed: string[] }
}

export type EditResult = EditSuccess | EditFailure

export interface DeletedRef {
  id: string
  by: 'studio' | 'cli'
}

export interface EditOptions {
  /** tombstoned clip ids from the Python store (checker B1) */
  deleted?: DeletedRef[]
  /** measured bounds per node id: heights of non-builtin `frame` subjects (`director frame --measure`) */
  bounds?: Record<string, NodeBounds>
}

type Rec = Record<string, unknown>
type DirectorScriptClip = ScriptClip & { director?: Rec }

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const CLIP_ARRAYS = ['cameraMotionClips', 'motionClips', 'pathMotionClips', 'scriptClips', 'waypointPathClips'] as const
const WAYPOINT_FIELDS = ['id', 'at', 'wait', 'x', 'z', 'to', 'target', 'facing']
const PATH_CORE = ['id', 'target', 'frameStart', 'frameEnd', 'startFacing', 'waypoints', 'director']
const LINE_CORE = ['id', 'target', 'kind', 'text', 'frameStart', 'frameEnd', 'tone', 'addressee', 'director']
const CUT_FIELDS = ['id', 'camera', 'start', 'end', 'shot', 'move']
const CUT_CORE = ['id', 'cameraNodeId', 'sourceFrameStart', 'sourceFrameEnd', 'director']
const FRAME_FIELDS = ['camera', 'name', 'subject', 'subjects', 'size', 'angle', 'side', 'over', 'shoulder', 'at', 'lens', 'distance', 'tilt']
const MOVE_PARAMS = ['subject', 'to', 'metres', 'zoom', 'lens', 'aim', 'side', 'distance', 'direction', 'lag']
/** Python entity ids are capped at 128 characters (director_operations.py); move clips are `<cutId>__move`. */
const MAX_ID = 128
const EDIT_FIELDS: Record<string, readonly string[]> = {
  timeline: ['op', 'duration'],
  path: ['op', 'id', 'character', 'start', 'speed', 'startFacing', 'waypoints'],
  'path-clear': ['op', 'character'],
  line: ['op', 'id', 'character', 'kind', 'text', 'start', 'end', 'tone', 'to', 'offscreen'],
  'line-remove': ['op', 'id'],
  cuts: ['op', 'sequence', 'cuts'],
  cut: ['op', 'id', 'camera', 'start', 'end', 'shot', 'move'],
  'cut-remove': ['op', 'id'],
  frame: ['op', ...FRAME_FIELDS],
  move: ['op', 'cut', 'move', ...MOVE_PARAMS],
  'move-sync': ['op', 'force'],
  ref: ['op', 'node', 'scene', 'id', 'file', 'description'],
  'ref-remove': ['op', 'node', 'scene', 'id'],
  setting: ['op', 'text', 'seed'],
  'setting-clear': ['op'],
  character: ['op', 'character', 'color'],
  lock: ['op', 'nodes', 'scope', 'locked'],
}
/** `ref_` + the first 12 hex digits of the image's sha256; file = id + the extension read from the magic bytes. */
const REF_ID_RE = /^ref_[0-9a-f]{12}$/
const REF_EXTS = ['png', 'jpg', 'webp']
const REF_DESCRIPTION_MAX = 200
/** Scene setting text (D-16): one line, used once per segment prompt and as the plate instruction (04-18). */
const SETTING_TEXT_MAX = 300
const SEED_MAX = 2 ** 31 - 1

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key)

/** 1e-4 precision, no negative zero. */
function round4(x: number): number {
  const r = Math.round(x * 1e4) / 1e4
  return r === 0 ? 0 : r
}

function withIndex(index: number | undefined, details: Rec = {}): Rec {
  return index === undefined ? details : { index, ...details }
}

function failure(code: DirectorEditErrorCode, message: string, details?: unknown): EditFailure {
  return details === undefined ? { ok: false, code, message } : { ok: false, code, message, details }
}

function invalid(message: string, index?: number, details: Rec = {}): EditFailure {
  return failure('DIRECTOR_EDIT_INVALID', message, withIndex(index, details))
}

function lookupFailure(hit: Extract<NodeLookup, { ok: false }>, field: string, index?: number, details: Rec = {}): EditFailure {
  return failure(hit.code, `${field}: ${hit.message}`, withIndex(index, { field, ref: hit.ref, candidates: hit.candidates, ...details }))
}

function unknownField(obj: Rec, allowed: readonly string[]): string | null {
  for (const key of Object.keys(obj)) if (!allowed.includes(key)) return key
  return null
}

function badId(id: unknown): boolean {
  return typeof id !== 'string' || !ID_RE.test(id)
}

/** Every id the Python store keys entities by: scene, nodes, clips of all kinds. */
function entityIds(doc: DirectorDocument): Set<string> {
  const ids = new Set<string>(['director'])
  for (const n of doc.content.nodes ?? []) if (n?.id) ids.add(n.id)
  const anim = doc.content.timeline.animation as unknown as Rec
  for (const key of CLIP_ARRAYS) {
    const list = anim[key]
    if (Array.isArray(list)) for (const c of list) if (isObj(c) && typeof c.id === 'string') ids.add(c.id)
  }
  return ids
}

/** Lowest unused `<prefix>_<k>` that is neither live nor tombstoned. */
function allocId(prefix: string, used: Set<string>, deleted: ReadonlySet<string>): string {
  return nextCutId([...used, ...deleted].map((id) => ({ id })), prefix)
}

function allocPathId(doc: DirectorDocument, characterId: string, deleted: ReadonlySet<string>): string {
  const used = entityIds(doc)
  const base = `wpath_${characterId}`
  if (!used.has(base) && !deleted.has(base)) return base
  let k = 2
  while (used.has(`${base}_${k}`) || deleted.has(`${base}_${k}`)) k++
  return `${base}_${k}`
}

/**
 * Replace `old` with `fresh` but keep fields the spec does not own (e.g. Studio passthrough, director.scriptId).
 * `owned` director sub-fields are dropped from the old director object before the fresh one is merged in.
 */
function keepExtras<T extends object>(old: object, fresh: T, core: readonly string[], owned: readonly string[] = []): T {
  const out: Rec = {}
  for (const [key, value] of Object.entries(old)) if (!core.includes(key)) out[key] = value
  Object.assign(out, fresh)
  const oldDirector = (old as Rec).director
  if (isObj(oldDirector)) {
    const director: Rec = { ...oldDirector }
    for (const key of owned) delete director[key]
    const freshDirector = (fresh as Rec).director
    if (isObj(freshDirector)) Object.assign(director, freshDirector)
    if (Object.keys(director).length > 0) out.director = director
    else delete out.director
  }
  return out as T
}

function nodeName(node: DraftNode): { characterName?: string } {
  return typeof node.name === 'string' && node.name !== '' ? { characterName: node.name } : {}
}

// ---------------------------------------------------------------- path

type PathOk = { ok: true; clip: WaypointPathClip; resolved: ResolvedItem; warnings: EditWarning[] }

/**
 * One character's WaypointPathClip from absolute or relative waypoints (PATH-01, PATH-07). Times: `at` given, or
 * filled at `speed` (default 1.4 m/s) from the previous departure over the straight chord. A relative waypoint
 * without `at` resolves at departure, times the leg, resolves at that arrival, re-times once, and stores the
 * position resolved at the final arrival frame. Positions are rounded to 1e-4 m.
 */
export function compilePath(
  doc: DirectorDocument,
  ctx: TargetContext,
  spec: PathSpec,
  opts: { clipId?: string; index?: number; deleted?: ReadonlySet<string> } = {},
): PathOk | EditFailure {
  const index = opts.index
  if (!isObj(spec)) return invalid('path must be an object', index)
  const tl = doc.content.timeline
  const fps = safeFps(tl.fps)
  const hit = findNode(doc, spec.character, { types: ['character'] })
  if (!hit.ok) return lookupFailure(hit, 'character', index)
  const node = hit.node
  const pos = node.transform?.position
  if (!finite(pos?.x) || !finite(pos?.z)) return invalid(`character ${node.id} has no finite position`, index)

  const id = opts.clipId ?? spec.id ?? allocPathId(doc, node.id, opts.deleted ?? new Set())
  if (badId(id)) return invalid(`path id ${JSON.stringify(id)} must match [A-Za-z0-9_-]{1,128}`, index)

  const speed = spec.speed ?? DEFAULT_WALK_SPEED
  if (!finite(speed) || speed <= 0) {
    return invalid(`speed must be a number of metres per second > 0, got ${JSON.stringify(spec.speed)}`, index)
  }
  let frameStart = tl.frameStart
  if (spec.start !== undefined) {
    const s = parseInstant(spec.start, fps)
    if (!s.ok) return invalid(`start: ${s.error}`, index)
    frameStart = s.value.frame
  }
  if (!Array.isArray(spec.waypoints) || spec.waypoints.length === 0) {
    return invalid('path needs a non-empty waypoints array', index)
  }

  let prev = { x: pos.x, z: pos.z }
  let prevDepart = frameStart
  const stored: PathWaypoint[] = []
  const resolved: ResolvedWaypoint[] = []
  const seen = new Set<string>()
  for (let k = 0; k < spec.waypoints.length; k++) {
    const w = spec.waypoints[k] as unknown
    const bad = (message: string) => invalid(`waypoint ${k}: ${message}`, index, { waypoint: k })
    if (!isObj(w)) return bad('must be an object')
    const extra = unknownField(w, WAYPOINT_FIELDS)
    if (extra !== null) return bad(`unknown field ${JSON.stringify(extra)} (allowed: ${WAYPOINT_FIELDS.join(', ')})`)
    const wid = w.id ?? `w${k + 1}`
    if (badId(wid)) return bad(`id ${JSON.stringify(wid)} must match [A-Za-z0-9_-]{1,128}`)
    if (seen.has(wid as string)) return bad(`id ${JSON.stringify(wid)} is used twice in this path`)
    seen.add(wid as string)

    const hasXZ = w.x !== undefined || w.z !== undefined
    const modes = [hasXZ, w.to !== undefined, w.target !== undefined].filter(Boolean).length
    if (modes !== 1) return bad('give exactly one of x+z (absolute), to (a node) or target (a relative target)')
    if (hasXZ && (!finite(w.x) || !finite(w.z))) return bad('x and z must both be finite numbers (metres)')
    const tspec: TargetSpec | null = w.to !== undefined ? { relation: 'to', of: w.to as NodeRef } : (w.target as TargetSpec) ?? null

    let rounded = false
    let waitFrames = 0
    if (w.wait !== undefined) {
      const d = parseDuration(w.wait, fps)
      if (!d.ok) return bad(`wait: ${d.error}`)
      waitFrames = d.value.frame
      rounded ||= d.value.rounded
    }

    const resolveAt = (frame: number) => resolveTarget(ctx, tspec as TargetSpec, frame, prev, node.id)
    const legFrames = (p: { x: number; z: number }) =>
      Math.max(1, Math.round((Math.hypot(p.x - prev.x, p.z - prev.z) / speed) * fps))
    let arrive: number
    let timed: ResolvedWaypoint['timed']
    let target: ResolvedTarget | undefined
    let x: number
    let z: number
    if (w.at !== undefined) {
      const a = parseInstant(w.at, fps)
      if (!a.ok) return bad(`at: ${a.error}`)
      arrive = a.value.frame
      rounded ||= a.value.rounded
      timed = 'given'
      if (tspec) {
        const r = resolveAt(arrive)
        if (!r.ok) return failure(r.code, `waypoint ${k}: ${r.message}`, withIndex(index, { waypoint: k, ...(isObj(r.details) ? r.details : {}) }))
        target = r.value
      }
    } else {
      timed = 'walking-speed'
      if (tspec) {
        const r1 = resolveAt(prevDepart)
        if (!r1.ok) return failure(r1.code, `waypoint ${k}: ${r1.message}`, withIndex(index, { waypoint: k, ...(isObj(r1.details) ? r1.details : {}) }))
        const t1 = prevDepart + legFrames(r1.value)
        const r2 = resolveAt(t1)
        if (!r2.ok) return failure(r2.code, `waypoint ${k}: ${r2.message}`, withIndex(index, { waypoint: k }))
        arrive = prevDepart + legFrames(r2.value)
        const r3 = arrive === t1 ? r2 : resolveAt(arrive)
        if (!r3.ok) return failure(r3.code, `waypoint ${k}: ${r3.message}`, withIndex(index, { waypoint: k }))
        target = r3.value
      } else {
        arrive = prevDepart + legFrames({ x: w.x as number, z: w.z as number })
      }
    }
    if (target) {
      x = target.x
      z = target.z
    } else {
      x = w.x as number
      z = w.z as number
    }
    x = round4(x)
    z = round4(z)

    let facing: WaypointFacing | undefined
    if (w.facing !== undefined) {
      const f = resolveFacing(ctx, w.facing, { x, z }, node.id)
      if (!f.ok) return failure(f.code, `waypoint ${k} facing: ${f.message}`, withIndex(index, { waypoint: k, ...(isObj(f.details) ? f.details : {}) }))
      facing = f.value
    }

    const wp: PathWaypoint = { id: wid as string, x, z, frame: arrive }
    if (waitFrames > 0) wp.wait = waitFrames
    if (facing) wp.facing = facing
    stored.push(wp)
    resolved.push({
      id: wp.id,
      x,
      z,
      arrive: timeOut(arrive, fps),
      depart: timeOut(arrive + waitFrames, fps),
      timed,
      ...(target ? { target } : {}),
      ...(facing ? { facing } : {}),
      ...(rounded ? { rounded: true } : {}),
    })
    prev = { x, z }
    prevDepart = arrive + waitFrames
  }

  const clip: WaypointPathClip = {
    id: id as string,
    target: { type: 'character', nodeId: node.id },
    frameStart,
    frameEnd: stored[stored.length - 1].frame,
    waypoints: stored,
  }
  if (spec.startFacing !== undefined) {
    const f = resolveFacing(ctx, spec.startFacing, { x: pos.x, z: pos.z }, node.id)
    if (!f.ok) return failure(f.code, `startFacing: ${f.message}`, withIndex(index, isObj(f.details) ? f.details : {}))
    clip.startFacing = f.value
  }

  const plan = buildWaypointPlan(node, clip, fps)
  const knotId = (k: number) => (k === 0 ? 'start' : stored[k - 1].id)
  return {
    ok: true,
    clip,
    resolved: {
      kind: 'path',
      id: clip.id,
      characterId: node.id,
      ...nodeName(node),
      start: timeOut(frameStart, fps),
      end: timeOut(clip.frameEnd, fps),
      waypoints: resolved,
      legs: (plan?.legs ?? []).map((l) => ({
        from: knotId(l.from),
        to: knotId(l.to),
        metresPerSecond: l.T > 0 ? round4((l.L / l.T) * fps) : 0,
        cruiseMetresPerSecond: round4(l.v * fps),
      })),
    },
    warnings: [],
  }
}

// ---------------------------------------------------------------- line

/** One action or dialogue ScriptClip (SCRP-01). `to` = addressee, `offscreen` = voice-over (D-15), dialogue only. */
export function compileLine(
  doc: DirectorDocument,
  spec: LineSpec,
  opts: { clipId?: string; index?: number; deleted?: ReadonlySet<string> } = {},
): { ok: true; clip: ScriptClip; resolved: ResolvedItem } | EditFailure {
  const index = opts.index
  if (!isObj(spec)) return invalid('line must be an object', index)
  const fps = safeFps(doc.content.timeline.fps)
  const hit = findNode(doc, spec.character, { types: ['character'] })
  if (!hit.ok) return lookupFailure(hit, 'character', index)
  const node = hit.node
  if (spec.kind !== 'action' && spec.kind !== 'dialogue') {
    return invalid(`kind must be "action" or "dialogue", got ${JSON.stringify(spec.kind)}`, index)
  }
  if (typeof spec.text !== 'string' || spec.text.trim() === '') return invalid('text must be a non-empty string', index)
  if (spec.tone !== undefined && typeof spec.tone !== 'string') return invalid('tone must be a string', index)
  if (spec.offscreen !== undefined && typeof spec.offscreen !== 'boolean') return invalid('offscreen must be true or false', index)
  if (spec.kind === 'action' && (spec.to !== undefined || spec.offscreen !== undefined)) {
    return invalid('"to" and "offscreen" apply to dialogue lines only', index)
  }
  if (spec.start === undefined || spec.end === undefined) return invalid('line needs start and end', index)
  const range = parseRange(spec.start, spec.end, fps)
  if (!range.ok) return invalid(range.error, index)

  let addressee: string | undefined
  if (spec.to !== undefined) {
    const to = findNode(doc, spec.to, { types: ['character'] })
    if (!to.ok) return lookupFailure(to, 'to', index)
    addressee = to.node.id
  }
  const id = opts.clipId ?? spec.id ?? allocId('line', entityIds(doc), opts.deleted ?? new Set())
  if (badId(id)) return invalid(`line id ${JSON.stringify(id)} must match [A-Za-z0-9_-]{1,128}`, index)

  const clip: DirectorScriptClip = {
    id,
    target: { type: 'character', nodeId: node.id },
    kind: spec.kind,
    text: spec.text,
    frameStart: range.frameStart,
    frameEnd: range.frameEnd,
  }
  if (spec.tone !== undefined) clip.tone = spec.tone
  if (addressee !== undefined) clip.addressee = addressee
  if (spec.offscreen === true) clip.director = { offscreen: true }
  return {
    ok: true,
    clip,
    resolved: {
      kind: 'line',
      id,
      characterId: node.id,
      lineKind: spec.kind,
      range: rangeOut(range, fps),
      ...(addressee !== undefined ? { addressee } : {}),
      ...(spec.offscreen === true ? { offscreen: true } : {}),
      ...(range.rounded ? { rounded: true } : {}),
    },
  }
}

// ---------------------------------------------------------------- cuts

function cutItem(doc: DirectorDocument, cut: DirectorCut): ResolvedItem {
  const fps = safeFps(doc.content.timeline.fps)
  const cam = doc.content.nodes.find((n) => n.id === cut.cameraNodeId)
  const shot = cut.director?.shot
  return {
    kind: 'cut',
    id: cut.id,
    cameraNodeId: cut.cameraNodeId,
    ...(typeof cam?.name === 'string' && cam.name !== '' ? { cameraName: cam.name } : {}),
    range: rangeOut({ frameStart: cut.sourceFrameStart, frameEnd: cut.sourceFrameEnd }, fps),
    ...(shot ? { shot: { ...shot } } : {}),
    ...(cut.director?.move ? { move: structuredClone(cut.director.move) } : {}),
  }
}

/** Cut ids of every editorial sequence except `skip` (upstream Studio ops require ids unique across sequences). */
function cutIds(doc: DirectorDocument, skip?: string): Set<string> {
  const ids = new Set<string>()
  for (const seq of doc.content.editorial?.sequences ?? []) {
    if (seq?.id === skip || !Array.isArray(seq?.clips)) continue
    for (const c of seq.clips) if (typeof c?.id === 'string') ids.add(c.id)
  }
  return ids
}

/** Ids of cuts in `after` that are new or differ from the cut with the same id in `before`. */
function changedCuts(before: readonly DirectorCut[], after: readonly DirectorCut[]): string[] {
  const old = new Map(before.map((c) => [c.id, JSON.stringify(c)]))
  return after.filter((c) => old.get(c.id) !== JSON.stringify(c)).map((c) => c.id)
}

/** Find or create `seqId` (creating content.editorial when absent) and make it the active sequence. */
function ensureSequence(doc: DirectorDocument, seqId: string): EditSequence {
  if (!doc.content.editorial) doc.content.editorial = { version: 1, activeSequenceId: seqId, sequences: [] }
  const editorial = doc.content.editorial
  let seq = editorial.sequences.find((s) => s?.id === seqId)
  if (!seq) {
    seq = seqId === DIRECTOR_CUTS_SEQUENCE_ID ? { id: seqId, name: 'Director cuts', clips: [] } : { id: seqId, clips: [] }
    editorial.sequences.push(seq)
  }
  editorial.activeSequenceId = seqId
  return seq
}

/**
 * A whole cut list (SHOT-01, D-04, D-05) in array order. `end` omitted = next cut start - 1, last cut: timeline end.
 * Ids: spec.id, else opts.idFor, else the lowest unused `cut_<k>` (not live in another sequence, not tombstoned).
 * `opts.sequenceId` = the sequence being replaced (its ids are free again); default the active one.
 */
export function compileCuts(
  doc: DirectorDocument,
  specs: CutSpec[],
  opts: {
    idFor?: (spec: CutSpec, k: number) => string
    index?: number
    deleted?: ReadonlySet<string>
    sequenceId?: string
  } = {},
): { ok: true; cuts: DirectorCut[]; resolved: ResolvedItem[] } | EditFailure {
  const index = opts.index
  if (!Array.isArray(specs)) return invalid('cuts must be an array', index)
  const tl = doc.content.timeline
  const fps = safeFps(tl.fps)
  const seqId = opts.sequenceId ?? activeCutSequence(doc)?.id ?? DIRECTOR_CUTS_SEQUENCE_ID
  const others = cutIds(doc, seqId)
  const parsed: { spec: Rec; camera: DraftNode; start: number; move?: MoveSpec }[] = []
  for (let k = 0; k < specs.length; k++) {
    const s = specs[k] as unknown
    const bad = (message: string) => invalid(`cut ${k}: ${message}`, index, { cut: k })
    if (!isObj(s)) return bad('must be an object')
    const extra = unknownField(s, CUT_FIELDS)
    if (extra !== null) return bad(`unknown field ${JSON.stringify(extra)} (allowed: ${CUT_FIELDS.join(', ')})`)
    if (s.id !== undefined && badId(s.id)) return bad(`id ${JSON.stringify(s.id)} must match [A-Za-z0-9_-]{1,128}`)
    if (typeof s.id === 'string' && others.has(s.id)) return bad(`id ${JSON.stringify(s.id)} is used by a cut in another sequence`)
    const cam = findNode(doc, s.camera, { types: ['camera'] })
    if (!cam.ok) return lookupFailure(cam, 'camera', index, { cut: k })
    if (s.start === undefined) return bad('needs a start')
    const st = parseInstant(s.start, fps)
    if (!st.ok) return bad(`start: ${st.error}`)
    if (s.shot !== undefined) {
      const why = validateShotNote(s.shot)
      if (why) return bad(why)
    }
    let move: MoveSpec | undefined
    if (s.move !== undefined) {
      const kind = (s.shot as ShotNote | undefined)?.move
      if (kind === undefined) return bad('move needs shot.move (the kind of move)')
      const m = resolveMoveSpec(doc, s.move, kind, index)
      if (!m.ok) return { ...m, message: `cut ${k}: ${m.message}`, details: { ...(isObj(m.details) ? m.details : {}), cut: k } }
      if (Object.keys(m.value).length > 0) move = m.value
    }
    parsed.push({ spec: s, camera: cam.node, start: st.value.frame, move })
  }

  const used = new Set<string>([...others, ...(opts.deleted ?? [])])
  for (const p of parsed) if (typeof p.spec.id === 'string') used.add(p.spec.id)
  const cuts: DirectorCut[] = []
  const resolved: ResolvedItem[] = []
  for (let k = 0; k < parsed.length; k++) {
    const p = parsed[k]
    const bad = (message: string) => invalid(`cut ${k}: ${message}`, index, { cut: k })
    let id = (p.spec.id as string | undefined) ?? opts.idFor?.(p.spec as unknown as CutSpec, k)
    if (id === undefined) id = nextCutId([...used].map((u) => ({ id: u })), 'cut')
    else if (badId(id)) return bad(`id ${JSON.stringify(id)} must match [A-Za-z0-9_-]{1,128}`)
    used.add(id)
    let end: number
    if (p.spec.end !== undefined) {
      const r = parseRange(p.spec.start, p.spec.end, fps)
      if (!r.ok) return bad(r.error)
      end = r.frameEnd
    } else {
      end = k + 1 < parsed.length ? parsed[k + 1].start - 1 : tl.frameEnd
    }
    const cut: DirectorCut = { id, cameraNodeId: p.camera.id, sourceFrameStart: p.start, sourceFrameEnd: end }
    if (p.spec.shot !== undefined) cut.director = { shot: { ...(p.spec.shot as ShotNote) } }
    if (p.move) cut.director = { ...cut.director, move: p.move }
    cuts.push(cut)
    resolved.push(cutItem(doc, cut))
  }
  return { ok: true, cuts, resolved }
}

// ---------------------------------------------------------------- camera framing + moves

const r4v = (v: Vec3): Vec3 => ({ x: round4(v.x), y: round4(v.y), z: round4(v.z) })

function lockedFailure(cameraId: string, index?: number): EditFailure {
  return failure(
    'DIRECTOR_CAMERA_LOCKED',
    `camera ${cameraId} is locked; unlock it in Studio or with \`director lock --node ${cameraId} --unlock\` before changing its framing or moves`,
    withIndex(index, { nodeId: cameraId }),
  )
}

function samplerFor(doc: DirectorDocument, fcurves: unknown, index?: number, bounds?: Record<string, NodeBounds>): SubjectSampler | EditFailure {
  try {
    return createSubjectSampler(doc, fcurves, bounds ? { bounds } : undefined)
  } catch (err) {
    return invalid(`fcurves could not be read: ${err instanceof Error ? err.message : String(err)}`, index)
  }
}

const isFailure = (v: unknown): v is EditFailure => isObj(v) && v.ok === false

/** First frame of the earliest active-sequence cut on the camera, else the timeline start (D-06 solve time). */
function defaultSolveFrame(doc: DirectorDocument, cameraId: string): number {
  const starts = ((activeCutSequence(doc)?.clips ?? []) as DirectorCut[])
    .filter((c) => c?.cameraNodeId === cameraId && Number.isInteger(c.sourceFrameStart))
    .map((c) => c.sourceFrameStart)
  return starts.length > 0 ? Math.min(...starts) : doc.content.timeline.frameStart
}

/**
 * Create or reframe a camera from intent (CAM-02, D-06, D-07). The camera ref resolves to a camera node; a plain
 * id-shaped string that names no node at all creates a new camera (name = `name` ?? id) unless `opts.create` is
 * false. Writes position, rotation, camera.lookAt and camera.fov, removes camera.subject / camera.lookAtTarget (a
 * binding would override compiled moves), stores node.director.framing (other director fields kept). D-07 warnings
 * come back with nodeId = camera id. Works on a clone; `document` is the result.
 */
export function compileFrame(
  doc: DirectorDocument,
  fcurves: unknown,
  spec: unknown,
  index?: number,
  opts: { create?: boolean; bounds?: Record<string, NodeBounds> } = {},
): { ok: true; document: DirectorDocument; resolved: CameraResolved; warnings: EditWarning[] } | EditFailure {
  if (!isObj(spec)) return invalid('frame must be an object', index)
  const extra = unknownField(spec, FRAME_FIELDS)
  if (extra !== null) return invalid(`frame: unknown field ${JSON.stringify(extra)} (allowed: ${FRAME_FIELDS.join(', ')})`, index)
  const oneOf = (field: string, allowed: readonly string[]): EditFailure | null =>
    spec[field] !== undefined && !(typeof spec[field] === 'string' && allowed.includes(spec[field] as string))
      ? invalid(`${field} ${JSON.stringify(spec[field])} is not one of ${allowed.join(', ')}`, index)
      : null
  if (spec.size === undefined) return invalid(`frame needs a size (one of ${SHOT_SIZES.join(', ')})`, index)
  const enumBad =
    oneOf('size', SHOT_SIZES) ?? oneOf('angle', SHOT_ANGLES) ?? oneOf('side', CAMERA_SIDES) ?? oneOf('shoulder', ['left', 'right'])
  if (enumBad) return enumBad
  for (const field of ['lens', 'distance', 'tilt']) {
    if (spec[field] !== undefined && !finite(spec[field])) return invalid(`${field} must be a number`, index)
  }
  if (spec.name !== undefined && (typeof spec.name !== 'string' || spec.name.trim() === '')) {
    return invalid('name must be a non-empty string', index)
  }
  if (spec.shoulder !== undefined && spec.over === undefined) return invalid('shoulder applies to over-the-shoulder shots only (give over)', index)
  if ((spec.subject === undefined) === (spec.subjects === undefined)) {
    return invalid('give subject (one character) or subjects (one or two characters)', index)
  }
  const refs = spec.subjects !== undefined ? spec.subjects : [spec.subject]
  if (!Array.isArray(refs) || refs.length < 1 || refs.length > 2) return invalid('subjects must list one or two characters', index)

  const work = structuredClone(doc)
  const tl = work.content.timeline
  const fps = safeFps(tl.fps)
  let node: DraftNode
  let created = false
  const hit = findNode(work, spec.camera, { types: ['camera'] })
  if (hit.ok) {
    node = hit.node
    if (node.locked === true) return lockedFailure(node.id, index)
  } else {
    const id = spec.camera
    const anyHit = findNode(work, id)
    const creatable =
      hit.code === 'DIRECTOR_TARGET_NOT_FOUND' && opts.create !== false && typeof id === 'string' && ID_RE.test(id) &&
      !anyHit.ok && anyHit.code === 'DIRECTOR_TARGET_NOT_FOUND'
    if (!creatable) return lookupFailure(hit, 'camera', index)
    if (entityIds(work).has(id as string)) return invalid(`camera id ${JSON.stringify(id)} is already used by a clip`, index)
    try {
      node = buildCameraNode(work, { type: 'add-camera', presetId: 'front-medium', nodeId: id as string })
    } catch (err) {
      return invalid(`camera ${id as string} could not be created: ${err instanceof Error ? err.message : String(err)}`, index)
    }
    node.name = (spec.name as string | undefined) ?? (id as string)
    work.content.nodes.push(node)
    created = true
  }
  if (!isObj(node.camera)) return invalid(`camera ${node.id} has no camera settings`, index)

  const subjects: DraftNode[] = []
  for (let k = 0; k < refs.length; k++) {
    const s = findNode(work, refs[k], { types: ['character'] })
    if (!s.ok) return lookupFailure(s, spec.subjects !== undefined ? `subjects[${k}]` : 'subject', index)
    subjects.push(s.node)
  }
  let over: DraftNode | undefined
  if (spec.over !== undefined) {
    const o = findNode(work, spec.over, { types: ['character'] })
    if (!o.ok) return lookupFailure(o, 'over', index)
    over = o.node
    if (subjects.some((s) => s.id === over!.id)) {
      return failure('DIRECTOR_FRAME_INVALID', `over (${over.id}) must be a different character than the subject`, withIndex(index, { field: 'over' }))
    }
  }
  let frame: number
  if (spec.at !== undefined) {
    const at = parseInstant(spec.at, fps)
    if (!at.ok) return invalid(`at: ${at.error}`, index)
    frame = at.value.frame
  } else {
    frame = defaultSolveFrame(work, node.id)
  }

  const sampler = samplerFor(work, fcurves, index, opts.bounds)
  if (isFailure(sampler)) return sampler
  const input: FramingInput = {
    subjects: subjects.map((s) => s.id),
    size: spec.size as ShotSize,
    frame,
    aspect: cameraNumericAspect(node.camera, work.content.aspectRatio, 16 / 9),
  }
  if (spec.angle !== undefined) input.angle = spec.angle as ShotAngle
  if (spec.side !== undefined) input.side = spec.side as CameraSide
  if (over) input.over = over.id
  if (spec.shoulder !== undefined) input.shoulder = spec.shoulder as 'left' | 'right'
  for (const field of ['lens', 'distance', 'tilt'] as const) if (spec[field] !== undefined) input[field] = spec[field] as number
  const solved = solveFraming(sampler, input)
  if (!solved.ok) return failure('DIRECTOR_FRAME_INVALID', solved.message, withIndex(index, { nodeId: node.id }))
  const sol = solved.value

  node.transform.position = { ...sol.position }
  node.transform.rotation = { ...sol.rotation }
  const cam = node.camera as NonNullable<DraftNode['camera']> & Rec
  cam.lookAt = { ...sol.lookAt }
  cam.fov = sol.fov
  delete cam.subject
  delete cam.lookAtTarget
  const request: FramingRecord['request'] = { subjects: input.subjects, size: input.size, at: frame }
  for (const field of ['angle', 'side', 'over', 'shoulder', 'lens', 'distance', 'tilt'] as const) {
    if (input[field] !== undefined) (request as Rec)[field] = input[field]
  }
  const record: FramingRecord = {
    request,
    solved: { frame: sol.frame, distance: sol.distance, focalLength: sol.focalLength },
  }
  const holder = node as DraftNode & { director?: unknown }
  holder.director = { ...(isObj(holder.director) ? holder.director : {}), framing: record }
  if (!created && spec.name !== undefined) node.name = spec.name as string

  const names = new Map(work.content.nodes.map((n) => [n.id, n.name]))
  const named = (id: string) => (typeof names.get(id) === 'string' && names.get(id) !== '' ? { name: names.get(id) as string } : {})
  const screenPoint = (p: { x: number; y: number } | null) => (p ? { x: round4(p.x), y: round4(p.y) } : null)
  const resolved: CameraResolved = {
    kind: 'camera',
    id: node.id,
    ...named(node.id),
    created,
    position: r4v(sol.position),
    lookAt: r4v(sol.lookAt),
    rotation: r4v(sol.rotation),
    fov: round4(sol.fov),
    focalLength: round4(sol.focalLength),
    distance: round4(sol.distance),
    size: input.size,
    angle: input.angle ?? 'eye-level',
    ...(over ? { over: over.id, shoulder: input.shoulder ?? 'right' } : { side: input.side ?? 'front' }),
    at: timeOut(frame, fps),
    subjects: sol.subjects.map((p) => ({ id: p.id, ...named(p.id), height: round4(p.height), heightSource: p.heightSource })),
    screen: {
      eyes: screenPoint(sol.screen.eyes),
      top: screenPoint(sol.screen.top),
      chest: screenPoint(sol.screen.chest),
      feet: screenPoint(sol.screen.feet),
    },
    warnings: sol.warnings,
  }
  const warnings: EditWarning[] = sol.warnings.map((w) => {
    const other = w.otherNodeId ?? w.nodeId
    return { code: w.code, message: `camera ${node.id}: ${w.message}`, nodeId: node.id, ...(other !== undefined ? { otherNodeId: other } : {}) }
  })
  return { ok: true, document: work, resolved, warnings }
}

/**
 * Agent-written move parameters for a cut whose shot.move is `kind`: subject -> character id, aim -> node id or
 * point, then validateMoveSpec (fields, enums, ranges, fit with the kind).
 */
export function resolveMoveSpec(doc: DirectorDocument, raw: unknown, kind: ShotMove, index?: number): { ok: true; value: MoveSpec } | EditFailure {
  if (!isObj(raw)) return invalid('move must be an object', index)
  const value: Rec = { ...raw }
  if (raw.subject !== undefined) {
    const hit = findNode(doc, raw.subject, { types: ['character'] })
    if (!hit.ok) return lookupFailure(hit, 'move.subject', index)
    value.subject = hit.node.id
  }
  const aim = raw.aim
  if (aim !== undefined && !(isObj(aim) && ('x' in aim || 'y' in aim || 'z' in aim))) {
    const hit = findNode(doc, aim)
    if (!hit.ok) return lookupFailure(hit, 'move.aim', index)
    value.aim = hit.node.id
  }
  const why = validateMoveSpec(value, kind)
  if (why) return invalid(why, index)
  return { ok: true, value: value as MoveSpec }
}

// ---------------------------------------------------------------- apply

type StepOk = { ok: true; resolved: ResolvedItem[]; written: string[]; warnings?: EditWarning[] }
type Step = StepOk | EditFailure

function stepTimeline(doc: DirectorDocument, edit: Rec, index: number): Step {
  const tl = doc.content.timeline
  const fps = safeFps(tl.fps)
  const d = parseDuration(edit.duration, fps)
  if (!d.ok) return invalid(`duration: ${d.error}`, index)
  if (d.value.frame < 1) return invalid('duration must be at least one frame', index)
  tl.frameEnd = tl.frameStart + d.value.frame - 1
  return {
    ok: true,
    resolved: [{ kind: 'timeline', start: timeOut(tl.frameStart, fps), end: timeOut(tl.frameEnd, fps), frames: d.value.frame }],
    written: [],
  }
}

function stepPath(doc: DirectorDocument, fcurves: unknown, edit: Rec, index: number, deleted: ReadonlySet<string>): Step {
  const hit = findNode(doc, edit.character, { types: ['character'] })
  if (!hit.ok) return lookupFailure(hit, 'character', index)
  const charId = hit.node.id
  const anim = doc.content.timeline.animation
  const list = anim.waypointPathClips ?? []
  const mine = list.filter((c) => c?.target?.nodeId === charId)
  if (edit.id !== undefined) {
    if (badId(edit.id)) return invalid(`path id ${JSON.stringify(edit.id)} must match [A-Za-z0-9_-]{1,128}`, index)
    if (entityIds(doc).has(edit.id as string) && !mine.some((c) => c.id === edit.id)) {
      return invalid(`id ${JSON.stringify(edit.id)} is already used by another node or clip`, index)
    }
  }
  let ctx: TargetContext
  try {
    ctx = createTargetContext(doc, fcurves)
  } catch (err) {
    return invalid(`fcurves could not be read: ${err instanceof Error ? err.message : String(err)}`, index)
  }
  const clipId = (edit.id as string | undefined) ?? mine[0]?.id
  const r = compilePath(doc, ctx, edit as unknown as PathSpec, { clipId, index, deleted })
  if (!r.ok) return r

  // one path per character: replace the first one in place, drop any duplicates
  const clip = mine[0] ? keepExtras(mine[0], r.clip, PATH_CORE) : r.clip
  const next: WaypointPathClip[] = []
  const removed: ResolvedItem[] = []
  for (const c of list) {
    if (c?.target?.nodeId !== charId) next.push(c)
    else if (c === mine[0]) next.push(clip)
    else removed.push({ kind: 'removed', entity: 'path', id: c.id })
  }
  if (!mine[0]) next.push(clip)
  anim.waypointPathClips = next
  return { ok: true, resolved: [r.resolved, ...removed], written: [clip.id], warnings: r.warnings }
}

function stepPathClear(doc: DirectorDocument, edit: Rec, index: number): Step {
  const hit = findNode(doc, edit.character, { types: ['character'] })
  if (!hit.ok) return lookupFailure(hit, 'character', index)
  const anim = doc.content.timeline.animation
  const list = anim.waypointPathClips ?? []
  const mine = list.filter((c) => c?.target?.nodeId === hit.node.id)
  if (mine.length === 0) {
    return failure('DIRECTOR_PATH_NOT_FOUND', `character ${hit.node.id} has no path`, withIndex(index, { characterId: hit.node.id }))
  }
  anim.waypointPathClips = list.filter((c) => c?.target?.nodeId !== hit.node.id)
  return { ok: true, resolved: mine.map((c) => ({ kind: 'removed', entity: 'path', id: c.id })), written: [] }
}

function stepLine(doc: DirectorDocument, edit: Rec, index: number, deleted: ReadonlySet<string>): Step {
  const anim = doc.content.timeline.animation
  const list = anim.scriptClips ?? []
  if (edit.id !== undefined) {
    if (badId(edit.id)) return invalid(`line id ${JSON.stringify(edit.id)} must match [A-Za-z0-9_-]{1,128}`, index)
    if (entityIds(doc).has(edit.id as string) && !list.some((c) => c.id === edit.id)) {
      return invalid(`id ${JSON.stringify(edit.id)} is already used by a node or a non-script clip`, index)
    }
  }
  const r = compileLine(doc, edit as unknown as LineSpec, { clipId: edit.id as string | undefined, index, deleted })
  if (!r.ok) return r
  const at = list.findIndex((c) => c.id === r.clip.id)
  const next = [...list]
  if (at >= 0) next[at] = keepExtras(list[at], r.clip, LINE_CORE, ['offscreen'])
  else next.push(r.clip)
  anim.scriptClips = next
  return { ok: true, resolved: [r.resolved], written: [r.clip.id] }
}

function stepLineRemove(doc: DirectorDocument, edit: Rec, index: number): Step {
  const anim = doc.content.timeline.animation
  const list = anim.scriptClips ?? []
  const at = typeof edit.id === 'string' ? list.findIndex((c) => c.id === edit.id) : -1
  if (at < 0) {
    return failure('DIRECTOR_LINE_NOT_FOUND', `no script line with id ${JSON.stringify(edit.id)}`, withIndex(index, { id: edit.id }))
  }
  anim.scriptClips = list.filter((_, i) => i !== at)
  return { ok: true, resolved: [{ kind: 'removed', entity: 'line', id: edit.id as string }], written: [] }
}

/** A cut spec that names the move (shot.move or move): its own move clip is regenerated even if edited in Studio. */
const setsMove = (spec: unknown): boolean =>
  isObj(spec) && (spec.move !== undefined || (isObj(spec.shot) && spec.shot.move !== undefined))

function stepCuts(doc: DirectorDocument, edit: Rec, index: number, deleted: ReadonlySet<string>, forceCuts: Set<string>): Step {
  if (edit.sequence !== undefined && badId(edit.sequence)) {
    return invalid(`sequence ${JSON.stringify(edit.sequence)} must match [A-Za-z0-9_-]{1,128}`, index)
  }
  const seqId = (edit.sequence as string | undefined) ?? activeCutSequence(doc)?.id ?? DIRECTOR_CUTS_SEQUENCE_ID
  const r = compileCuts(doc, edit.cuts as CutSpec[], { index, deleted, sequenceId: seqId })
  if (!r.ok) return r
  const seq = ensureSequence(doc, seqId)
  const old = seq.clips as DirectorCut[]
  const byId = new Map(old.map((c) => [c.id, c]))
  const next = r.cuts.map((c) => {
    const prev = byId.get(c.id)
    return prev ? keepExtras(prev, c, CUT_CORE, ['shot', 'move']) : c
  })
  seq.clips = next
  r.cuts.forEach((c, k) => {
    if (setsMove((edit.cuts as unknown[])[k])) forceCuts.add(c.id)
  })
  return { ok: true, resolved: r.resolved, written: changedCuts(old, next) }
}

/**
 * One cut on the active list. With start/end: written over its range (neighbours trimmed or split, D-05); an
 * omitted end runs to the next cut start - 1 or the timeline end; an omitted start keeps the cut's own start.
 * Without a range: change camera and/or merge the shot note of cut `id`.
 */
function stepCut(doc: DirectorDocument, edit: Rec, index: number, deleted: ReadonlySet<string>, forceCuts: Set<string>): Step {
  const tl = doc.content.timeline
  const fps = safeFps(tl.fps)
  if (edit.id !== undefined && badId(edit.id)) return invalid(`cut id ${JSON.stringify(edit.id)} must match [A-Za-z0-9_-]{1,128}`, index)
  if (edit.shot !== undefined) {
    const why = validateShotNote(edit.shot)
    if (why) return invalid(why, index)
  }
  let cameraId: string | undefined
  if (edit.camera !== undefined) {
    const cam = findNode(doc, edit.camera, { types: ['camera'] })
    if (!cam.ok) return lookupFailure(cam, 'camera', index)
    cameraId = cam.node.id
  }
  const seq0 = activeCutSequence(doc)
  const clips = (Array.isArray(seq0?.clips) ? seq0.clips : []) as DirectorCut[]
  const existing = typeof edit.id === 'string' ? clips.find((c) => c.id === edit.id) : undefined
  const notFound = () =>
    failure('DIRECTOR_CUT_NOT_FOUND', `no cut with id ${JSON.stringify(edit.id)} in the active cut list`, withIndex(index, { id: edit.id }))
  const newKind = (edit.shot as ShotNote | undefined)?.move
  let moveValue: MoveSpec | undefined
  if (edit.move !== undefined) {
    const kind = newKind ?? existing?.director?.shot?.move
    if (kind === undefined) return invalid('move needs shot.move (the kind of move)', index)
    const m = resolveMoveSpec(doc, edit.move, kind, index)
    if (!m.ok) return m
    moveValue = m.value
  }
  // move replaces director.move wholesale; a new move kind without move parameters clears the old ones
  const director = (base: DirectorCut | undefined): DirectorCut['director'] | undefined => {
    const out = { ...(base?.director ?? {}) }
    if (edit.shot !== undefined) out.shot = { ...(base?.director?.shot ?? {}), ...(edit.shot as ShotNote) }
    if (moveValue !== undefined) {
      if (Object.keys(moveValue).length > 0) out.move = moveValue
      else delete out.move
    } else if (newKind !== undefined && newKind !== base?.director?.shot?.move) {
      delete out.move
    }
    return Object.keys(out).length > 0 ? out : undefined
  }
  const forceOwn = (id: string) => {
    if (setsMove(edit)) forceCuts.add(id)
  }

  if (edit.start === undefined && edit.end === undefined) {
    if (edit.id === undefined) return invalid('cut needs an id (to change a cut) or a start (to write a range)', index)
    if (!existing || !seq0) return notFound()
    if (cameraId === undefined && edit.shot === undefined && edit.move === undefined) {
      return invalid('cut: nothing to change; give camera, shot, move, start or end', index)
    }
    forceOwn(existing.id)
    const updated: DirectorCut = { ...existing }
    if (cameraId !== undefined) updated.cameraNodeId = cameraId
    const d = director(existing)
    if (d) updated.director = d
    else delete updated.director
    const next = clips.map((c) => (c === existing ? updated : c))
    seq0.clips = next
    return { ok: true, resolved: [cutItem(doc, updated)], written: changedCuts(clips, next) }
  }

  if (!existing && edit.id !== undefined && edit.start === undefined) return notFound()
  if (!existing && edit.start === undefined) return invalid('a new cut needs a start', index)
  if (!existing && cameraId === undefined) return invalid('a new cut needs a camera', index)
  if (!existing && typeof edit.id === 'string' && cutIds(doc, seq0?.id).has(edit.id)) {
    return invalid(`cut id ${JSON.stringify(edit.id)} is used by a cut in another sequence`, index)
  }
  let start: number
  if (edit.start !== undefined) {
    const s = parseInstant(edit.start, fps)
    if (!s.ok) return invalid(`start: ${s.error}`, index)
    start = s.value.frame
  } else {
    start = (existing as DirectorCut).sourceFrameStart
  }
  let end: number
  if (edit.end !== undefined) {
    const r = parseRange(edit.start ?? `${start}f`, edit.end, fps)
    if (!r.ok) return invalid(r.error, index)
    end = r.frameEnd
  } else {
    const later = clips.filter((c) => c.id !== edit.id && c.sourceFrameStart > start).map((c) => c.sourceFrameStart)
    end = later.length > 0 ? Math.min(...later) - 1 : tl.frameEnd
    if (end < start) return invalid(`cut start frame ${start} is after the timeline end ${tl.frameEnd}`, index)
  }
  const id = (edit.id as string | undefined) ?? nextCutId([...cutIds(doc), ...deleted].map((u) => ({ id: u })), 'cut')
  const cut: DirectorCut = {
    ...(existing ?? {}),
    id,
    cameraNodeId: cameraId ?? (existing as DirectorCut).cameraNodeId,
    sourceFrameStart: start,
    sourceFrameEnd: end,
  }
  const d = director(existing)
  if (d) cut.director = d
  else delete cut.director
  forceOwn(id)
  const next = overwriteCutRange(clips, cut)
  const seq = ensureSequence(doc, seq0?.id ?? DIRECTOR_CUTS_SEQUENCE_ID)
  seq.clips = next
  const written = changedCuts(clips, next)
  const byId = new Map(next.map((c) => [c.id, c]))
  const others = written.filter((w) => w !== id).map((w) => cutItem(doc, byId.get(w) as DirectorCut))
  return { ok: true, resolved: [cutItem(doc, cut), ...others], written }
}

function stepCutRemove(doc: DirectorDocument, edit: Rec, index: number): Step {
  const seq = activeCutSequence(doc)
  const clips = (Array.isArray(seq?.clips) ? seq.clips : []) as DirectorCut[]
  const next = typeof edit.id === 'string' ? removeCut(clips, edit.id) : null
  if (!seq || !next) {
    return failure('DIRECTOR_CUT_NOT_FOUND', `no cut with id ${JSON.stringify(edit.id)} in the active cut list`, withIndex(index, { id: edit.id }))
  }
  seq.clips = next
  const written = changedCuts(clips, next)
  const byId = new Map(next.map((c) => [c.id, c]))
  return {
    ok: true,
    resolved: [
      { kind: 'removed', entity: 'cut', id: edit.id as string },
      ...written.map((w) => cutItem(doc, byId.get(w) as DirectorCut)),
    ],
    written,
  }
}

/**
 * Set one cut's move (CAM-01): shot.move = `move` (default: the cut's current kind) and cut.director.move = the
 * resolved parameters (replaced wholesale; static clears them). Fails with the compile error when the move can
 * never compile (no subject, no next size), so the agent hears it at write time; the sync then writes the clip.
 */
function stepMove(doc: DirectorDocument, fcurves: unknown, edit: Rec, index: number, forceCuts: Set<string>): Step {
  const seq = activeCutSequence(doc)
  const clips = (Array.isArray(seq?.clips) ? seq.clips : []) as DirectorCut[]
  const existing = typeof edit.cut === 'string' ? clips.find((c) => c.id === edit.cut) : undefined
  if (!seq || !existing) {
    return failure('DIRECTOR_CUT_NOT_FOUND', `no cut with id ${JSON.stringify(edit.cut)} in the active cut list`, withIndex(index, { id: edit.cut }))
  }
  if (edit.move !== undefined && !(typeof edit.move === 'string' && (SHOT_MOVES as readonly string[]).includes(edit.move))) {
    return invalid(`move ${JSON.stringify(edit.move)} is not one of ${SHOT_MOVES.join(', ')}`, index)
  }
  const kind = (edit.move as ShotMove | undefined) ?? existing.director?.shot?.move
  if (kind === undefined) return invalid(`cut ${existing.id} has no move yet; give move (one of ${SHOT_MOVES.join(', ')})`, index)
  const camera = doc.content.nodes.find((n) => n?.id === existing.cameraNodeId)
  if (camera?.locked === true) return lockedFailure(camera.id, index)
  if (kind !== 'static' && moveClipId(existing.id).length > MAX_ID) {
    return invalid(`cut id ${existing.id} is too long for a move clip (at most ${MAX_ID - 6} characters)`, index)
  }
  const params: Rec = {}
  for (const key of MOVE_PARAMS) if (edit[key] !== undefined) params[key] = edit[key]
  const director: NonNullable<DirectorCut['director']> = { ...(existing.director ?? {}) }
  director.shot = { ...(director.shot ?? {}), move: kind }
  if (kind === 'static') {
    const why = validateMoveSpec(params, 'static')
    if (why) return invalid(why, index)
    delete director.move
  } else {
    const m = resolveMoveSpec(doc, params, kind, index)
    if (!m.ok) return m
    if (Object.keys(m.value).length > 0) director.move = m.value
    else delete director.move
  }
  const updated: DirectorCut = { ...existing, director }
  const next = clips.map((c) => (c === existing ? updated : c))
  if (kind !== 'static') {
    const sampler = samplerFor(doc, fcurves, index)
    if (isFailure(sampler)) return sampler
    const c = compileCutMove(sampler, updated, { sequenceId: seq.id, fps: safeFps(doc.content.timeline.fps), fcurves })
    if (!c.ok) return failure(c.code, c.message, withIndex(index, { cutId: existing.id }))
  }
  seq.clips = next
  forceCuts.add(existing.id)
  return { ok: true, resolved: [cutItem(doc, updated)], written: changedCuts(clips, next) }
}

/** `node` xor `scene: true`; the error names the op. */
function refTarget(op: string, edit: Rec, index: number): 'node' | 'scene' | EditFailure {
  const hasNode = edit.node !== undefined
  if (edit.scene !== undefined && edit.scene !== true) return invalid(`${op}: scene must be true`, index)
  if (hasNode === (edit.scene === true)) return invalid(`${op}: give exactly one of node and scene: true`, index)
  return hasNode ? 'node' : 'scene'
}

type ContentDirector = { references?: unknown[]; [key: string]: unknown }

function contentDirector(doc: DirectorDocument): ContentDirector | undefined {
  const d = (doc.content as { director?: unknown }).director
  return isObj(d) ? (d as ContentDirector) : undefined
}

/** Set `owner[key] = value`, or drop the key when `value` is empty, so bind then remove restores the document. */
function setOrDrop(owner: Rec, key: string, value: Rec): void {
  if (Object.keys(value).length === 0) delete owner[key]
  else owner[key] = value
}

/**
 * Bind a reference image (D-09): on a character or prop node (`node.director.reference`, other director keys kept,
 * an existing binding replaced) or on the scene (`content.director.references`, appended or replaced by id).
 */
function stepRef(doc: DirectorDocument, edit: Rec, index: number): Step {
  const target = refTarget('ref', edit, index)
  if (typeof target !== 'string') return target
  if (typeof edit.id !== 'string' || !REF_ID_RE.test(edit.id)) {
    return invalid(`ref: id ${JSON.stringify(edit.id)} must be ref_ plus 12 lowercase hex digits`, index)
  }
  const id = edit.id
  if (typeof edit.file !== 'string' || !REF_EXTS.some((ext) => edit.file === `${id}.${ext}`)) {
    return invalid(`ref: file ${JSON.stringify(edit.file)} must be ${id}.png, ${id}.jpg or ${id}.webp`, index)
  }
  const file = edit.file
  const raw = edit.description
  if (typeof raw !== 'string' || /[\r\n]/.test(raw) || raw.trim().length < 1 || raw.trim().length > REF_DESCRIPTION_MAX) {
    return invalid(`ref: description must be one line of 1..${REF_DESCRIPTION_MAX} characters`, index)
  }
  const reference = { id, file, description: raw.trim() }

  if (target === 'scene') {
    const content = doc.content as unknown as Rec
    const director = contentDirector(doc) ?? {}
    const list = Array.isArray(director.references) ? [...director.references] : []
    const at = list.findIndex((r) => isObj(r) && r.id === id)
    if (at >= 0) list[at] = reference
    else list.push(reference)
    content.director = { ...director, references: list }
    return {
      ok: true,
      resolved: [{ kind: 'ref', ...reference, bind: { type: 'scene', nodeId: null, nodeName: null } }],
      written: [id],
    }
  }

  const hit = findNode(doc, edit.node)
  if (!hit.ok) return lookupFailure(hit, 'node', index)
  const node = hit.node as DraftNode & { director?: Rec }
  if (node.type !== 'character' && node.type !== 'prop') {
    return invalid(`ref: ${node.id} is a ${node.type}; references bind to a character or prop`, index, { nodeId: node.id })
  }
  node.director = { ...(isObj(node.director) ? node.director : {}), reference }
  return {
    ok: true,
    resolved: [{ kind: 'ref', ...reference, bind: { type: node.type, nodeId: node.id, nodeName: node.name ?? null } }],
    written: [node.id],
  }
}

function stepRefRemove(doc: DirectorDocument, edit: Rec, index: number): Step {
  const target = refTarget('ref-remove', edit, index)
  if (typeof target !== 'string') return target
  if (target === 'scene') {
    if (typeof edit.id !== 'string' || edit.id === '') return invalid('ref-remove: scene: true needs the reference id', index)
    const director = contentDirector(doc)
    const list = Array.isArray(director?.references) ? director.references : []
    const at = list.findIndex((r) => isObj(r) && r.id === edit.id)
    if (!director || at < 0) {
      return failure('DIRECTOR_REF_NOT_FOUND', `the scene has no reference ${JSON.stringify(edit.id)}`, withIndex(index, { id: edit.id }))
    }
    // content.director stays (references may become []): the CLI store merges scene content keys shallowly, so a
    // dropped key would never reach it and the last scene reference could not be removed.
    const content = doc.content as unknown as Rec
    content.director = { ...director, references: list.filter((_, i) => i !== at) }
    return { ok: true, resolved: [{ kind: 'removed', entity: 'ref', id: edit.id }], written: [edit.id] }
  }
  if (edit.id !== undefined) return invalid('ref-remove: id is only used with scene: true (a node has one binding)', index)
  const hit = findNode(doc, edit.node)
  if (!hit.ok) return lookupFailure(hit, 'node', index)
  const node = hit.node as DraftNode & { director?: Rec }
  const ref = isObj(node.director) ? node.director.reference : undefined
  if (!isObj(ref) || !isObj(node.director)) {
    return failure('DIRECTOR_REF_NOT_FOUND', `${node.id} has no reference binding`, withIndex(index, { nodeId: node.id }))
  }
  const next: Rec = { ...node.director }
  delete next.reference
  setOrDrop(node as unknown as Rec, 'director', next)
  return { ok: true, resolved: [{ kind: 'removed', entity: 'ref', id: String(ref.id) }], written: [node.id] }
}

/** Scene setting text (D-16): replaces `content.director.setting` = {text, seed?}; other content.director keys stay. */
function stepSetting(doc: DirectorDocument, edit: Rec, index: number): Step {
  const raw = edit.text
  if (typeof raw !== 'string' || /[\r\n]/.test(raw) || raw.trim().length < 1 || raw.trim().length > SETTING_TEXT_MAX) {
    return invalid(`setting: text must be one line of 1..${SETTING_TEXT_MAX} characters`, index)
  }
  const seed = edit.seed
  if (seed !== undefined && (!Number.isInteger(seed) || (seed as number) < 0 || (seed as number) > SEED_MAX)) {
    return invalid(`setting: seed must be an integer 0..${SEED_MAX}`, index)
  }
  const setting: Rec = { text: raw.trim() }
  if (seed !== undefined) setting.seed = seed
  const content = doc.content as unknown as Rec
  content.director = { ...(contentDirector(doc) ?? {}), setting }
  return {
    ok: true,
    resolved: [{ kind: 'setting', text: setting.text as string, seed: (seed as number | undefined) ?? null }],
    written: [],
  }
}

function stepSettingClear(doc: DirectorDocument): Step {
  const director = contentDirector(doc)
  if (!director || !has(director, 'setting')) return { ok: true, resolved: [], written: [] }
  // content.director stays even when empty: the CLI store merges scene content keys shallowly (see ref-remove).
  const next: Rec = { ...director }
  delete next.setting
  ;(doc.content as unknown as Rec).director = next
  return { ok: true, resolved: [{ kind: 'removed', entity: 'setting', id: 'setting' }], written: [] }
}

/**
 * Identity colour (D-09): `node.director.color = {hex, name}` from a palette id or #RRGGBB (name = nearest palette
 * colour), or `color: null` to clear it. Other director keys stay; a scene-script tag (scriptId / written) is dropped,
 * so the colour then counts as edited outside the script (D-14). `node.director` itself stays when emptied.
 */
function stepCharacter(doc: DirectorDocument, edit: Rec, index: number): Step {
  if (!has(edit, 'color')) return invalid('character: give color (a palette colour, #RRGGBB, or null to clear)', index)
  const parsed = edit.color === null ? null : parseColorInput(edit.color)
  if (parsed && !parsed.ok) return invalid(`character: ${parsed.message}`, index)
  const hit = findNode(doc, edit.character, { types: ['character'] })
  if (!hit.ok) return lookupFailure(hit, 'character', index)
  const node = hit.node as DraftNode & { director?: Rec }
  const color = parsed ? parsed.color : null
  if (color) node.director = { ...(isObj(node.director) ? node.director : {}), color: { ...color } }
  else if (isObj(node.director) && has(node.director, 'color')) {
    const next: Rec = { ...node.director }
    delete next.color
    node.director = next
  }
  const name = typeof node.name === 'string' && node.name !== '' ? { name: node.name } : {}
  return { ok: true, resolved: [{ kind: 'character', id: node.id, ...name, color }], written: [node.id] }
}

/**
 * Lock (05.1 D-04, D-02): set `node.locked` on the given nodes (any type, by id or name) or on a scope (`props` =
 * props and primitives, as Studio's Lock all props; `all` = every node). Only nodes whose flag differs change, so a
 * repeat writes nothing; `resolved` lists the changed nodes only.
 */
function stepLock(doc: DirectorDocument, edit: Rec, index: number): Step {
  if (typeof edit.locked !== 'boolean') return invalid('lock: locked must be true or false', index)
  const locked = edit.locked
  if (has(edit, 'nodes') === has(edit, 'scope')) return invalid('lock: give nodes (a list of node names or ids) or scope (props or all)', index)
  let ids: string[]
  if (has(edit, 'scope')) {
    if (edit.scope !== 'props' && edit.scope !== 'all') return invalid(`lock: scope ${JSON.stringify(edit.scope)} is not props or all`, index)
    ids = lockTargetIds(doc.content.nodes, edit.scope, locked)
  } else {
    if (!Array.isArray(edit.nodes) || edit.nodes.length === 0) return invalid('lock: nodes must be a non-empty list of node names or ids', index)
    ids = []
    for (const ref of edit.nodes) {
      const hit = findNode(doc, ref)
      if (!hit.ok) return lookupFailure(hit, 'nodes', index)
      if (Boolean(hit.node.locked) !== locked && !ids.includes(hit.node.id)) ids.push(hit.node.id)
    }
  }
  const changed = new Set(ids)
  const nodes: { id: string; name?: string; type: string }[] = []
  for (const node of doc.content.nodes) {
    if (!changed.has(node.id)) continue
    node.locked = locked
    nodes.push(typeof node.name === 'string' && node.name !== '' ? { id: node.id, name: node.name, type: node.type } : { id: node.id, type: node.type })
  }
  return { ok: true, resolved: [{ kind: 'lock', locked, nodes }], written: nodes.map((n) => n.id) }
}

function structureMessage(issues:{ code: string; clipId: string; message?: string }[]): string {
  const shown = issues.slice(0, 3).map((i) => i.message ?? `${i.code} on ${i.clipId}`)
  const more = issues.length > 3 ? `; and ${issues.length - 3} more` : ''
  return `the edit would introduce ${issues.length} structural error(s): ${shown.join('; ')}${more}`
}

/**
 * Stage `edits` in order on a clone of `doc` (later edits see earlier ones), run one camera move sync (D-14 rules;
 * `move` / `cut` / `cuts` edits that set a move force their own cut's clip, `move-sync` with force forces all),
 * then refuse the batch if it adds structural errors the input did not have (details.issues). `fcurves` = raw
 * compact-v1 fcurves JSON or null.
 */
export function applyDirectorEdits(doc: DirectorDocument, fcurves: unknown, edits: unknown[], opts: EditOptions = {}): EditResult {
  const content = isObj(doc) ? (doc as unknown as Rec).content : undefined
  const timeline = isObj(content) ? content.timeline : undefined
  if (!isObj(timeline) || !isObj(timeline.animation)) {
    return invalid('document has no content.timeline.animation')
  }
  if (!Array.isArray(edits)) return invalid('edits must be an array')
  const deleted = new Set<string>()
  for (const ref of Array.isArray(opts.deleted) ? opts.deleted : []) {
    if (isObj(ref) && typeof ref.id === 'string') deleted.add(ref.id)
  }

  let staged = structuredClone(doc)
  const resolved: ResolvedItem[] = []
  const written: string[] = []
  const warnings: EditWarning[] = []
  const forceCuts = new Set<string>()
  let forceAll = false
  for (let index = 0; index < edits.length; index++) {
    const edit = edits[index]
    if (!isObj(edit)) return invalid(`edit ${index} must be an object with an "op"`, index)
    const op = edit.op
    if (typeof op !== 'string' || !has(EDIT_FIELDS, op)) {
      return invalid(`unknown op ${JSON.stringify(op)} (use one of ${Object.keys(EDIT_FIELDS).join(', ')})`, index)
    }
    const allowed = EDIT_FIELDS[op]
    const extra = unknownField(edit, allowed)
    if (extra !== null) {
      return invalid(`${op}: unknown field ${JSON.stringify(extra)} (allowed: ${allowed.join(', ')})`, index)
    }
    let r: Step
    switch (op) {
      case 'timeline':
        r = stepTimeline(staged, edit, index)
        break
      case 'path':
        r = stepPath(staged, fcurves, edit, index, deleted)
        break
      case 'path-clear':
        r = stepPathClear(staged, edit, index)
        break
      case 'line':
        r = stepLine(staged, edit, index, deleted)
        break
      case 'line-remove':
        r = stepLineRemove(staged, edit, index)
        break
      case 'cuts':
        r = stepCuts(staged, edit, index, deleted, forceCuts)
        break
      case 'cut':
        r = stepCut(staged, edit, index, deleted, forceCuts)
        break
      case 'cut-remove':
        r = stepCutRemove(staged, edit, index)
        break
      case 'frame': {
        const spec: Rec = { ...edit }
        delete spec.op
        const f = compileFrame(staged, fcurves, spec, index, { bounds: opts.bounds })
        if (!f.ok) return f
        staged = f.document
        r = { ok: true, resolved: [f.resolved], written: [f.resolved.id], warnings: f.warnings }
        break
      }
      case 'move':
        r = stepMove(staged, fcurves, edit, index, forceCuts)
        break
      case 'ref':
        r = stepRef(staged, edit, index)
        break
      case 'ref-remove':
        r = stepRefRemove(staged, edit, index)
        break
      case 'setting':
        r = stepSetting(staged, edit, index)
        break
      case 'setting-clear':
        r = stepSettingClear(staged)
        break
      case 'character':
        r = stepCharacter(staged, edit, index)
        break
      case 'lock':
        r = stepLock(staged, edit, index)
        break
      default:
        if (edit.force !== undefined && typeof edit.force !== 'boolean') return invalid('move-sync: force must be true or false', index)
        if (edit.force === true) forceAll = true
        r = { ok: true, resolved: [], written: [] }
    }
    if (!r.ok) return r
    resolved.push(...r.resolved)
    written.push(...r.written)
    for (const w of r.warnings ?? []) warnings.push({ ...w, index })
  }

  let sync: SyncResult
  try {
    sync = syncCameraMoves(staged, fcurves, { force: forceAll, forceCutIds: forceCuts, deleted: opts.deleted })
  } catch (err) {
    return invalid(`fcurves could not be read: ${err instanceof Error ? err.message : String(err)}`)
  }
  staged = sync.document
  written.push(...sync.written)
  warnings.push(...sync.warnings)

  const issues = newStructuralErrors(doc, staged)
  if (issues.length > 0) return failure('DIRECTOR_STRUCTURE_INVALID', structureMessage(issues), { issues })
  const unique = [...new Set(written)]
  const result: EditSuccess = {
    ok: true,
    document: staged,
    resolved,
    written: unique,
    recreated: unique.filter((id) => deleted.has(id)),
    warnings,
  }
  const moves = sync.moves.filter((m) => m.status !== 'none')
  if (moves.length > 0) result.moves = moves
  if (sync.skipped.length > 0) result.skipped = sync.skipped
  if (sync.removed.length > 0) result.removed = sync.removed
  if (sync.holds.written.length > 0 || sync.holds.removed.length > 0) result.holds = sync.holds
  return result
}
