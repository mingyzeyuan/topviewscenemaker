// Topview Director: camera move generators (CAM-01, D-01..D-03). A cut's move intent (shot.move + the parameters
// at cut.director.move) becomes one camera pose per frame of the cut's closed range, starting from the camera's
// placed pose: push-in / pull-out dolly (one size step, a target size or metres) or zoom (lens only), pan (keep a
// subject framed or sweep to an aim), track (truck parallel to the subject's travel, or slide by metres) and
// follow (behind or beside at a fixed distance). Moves ease in and out (trapezoid); moves on a walking subject
// trail it through a critically damped filter (operator lag). Pure and deterministic; the `inputs` hash names
// everything a move was compiled from so a sync pass can tell when to recompile.
import { cameraNumericAspect } from '../../../contract/cameraAspect'
import type { DirectorDocument, DraftNode, Vec3 } from '../../../contract/types'
import { CAMERA_FOV_MAX, CAMERA_FOV_MIN } from '../../../data/cameraLibrary'
import { evaluateCameraPose } from '../../camera/CameraRig'
import { SENSOR_HEIGHT_MM } from '../../camera/focalLength'
import { subjectLocalToWorld, subjectOverridesMotion, subjectWorldToLocal } from '../../camera/subjectBinding'
import { FCurveSet } from '../../curves/FCurveSet'
import { SHOT_SIZES } from '../cuts'
import type { DirectorCut, ShotMove, ShotSize } from '../cuts'
import { ownedHash } from '../sceneScript'
import type { CamSample } from './bake'
import { BODY_FRACTIONS, landmarkPoint } from './body'
import type { SubjectPose, SubjectSampler } from './body'
import { MOVE_EASE_SECONDS, dampSeries, easeTrapezoid } from './ease'
import { SHOT_FRAMING, frameFraction, framingRecordOf } from './framing'

export type MoveSide = 'behind' | 'left' | 'right'

/** Move parameters stored at cut.director.move (node refs already resolved to ids). */
export interface MoveSpec {
  subject?: string
  /** push-in / pull-out target size (default one step) */
  to?: ShotSize
  /** push-in / pull-out distance, or track slide distance (m) */
  metres?: number
  /** push-in / pull-out by focal length only */
  zoom?: boolean
  /** zoom target lens (mm) */
  lens?: number
  /** pan sweep end: node id or point */
  aim?: string | Vec3
  /** follow side (default behind) */
  side?: MoveSide
  /** follow distance (m) */
  distance?: number
  /** track slide direction relative to the camera (default right) */
  direction?: 'left' | 'right'
  /** operator lag (s), 0 = locked */
  lag?: number
}

export const MOVE_DEFAULTS = {
  lag: 0.25,
  followBehind: 2.0,
  followBeside: 1.8,
  followAboveEyes: 0.2,
  trackMinTravel: 0.2,
  minFrames: 2,
}

export type MoveWarningCode =
  | 'CAMERA_MOVE_SUBJECT_STATIC'
  | 'CAMERA_MOVE_SUBJECT_MISSING'
  | 'CAMERA_FOV_CLAMPED'
  | 'CAMERA_KEYFRAMES_SUSPENDED'
  | 'CAMERA_MOVE_OVERRIDDEN'

export interface MoveWarning {
  code: MoveWarningCode
  message: string
  cutId: string
  nodeId?: string
}

export interface CompiledMove {
  cutId: string
  cameraId: string
  move: ShotMove
  subject?: string
  /** one per frame of [sourceFrameStart, sourceFrameEnd] */
  samples: CamSample[]
  inputs: string
}

export type MoveResult =
  | { ok: true; value: CompiledMove | null; warnings: MoveWarning[] }
  | { ok: false; code: 'DIRECTOR_EDIT_INVALID' | 'DIRECTOR_MOVE_SUBJECT_REQUIRED'; message: string }

/** Below this the dolly would end on (or behind) its subject. */
const MIN_DOLLY_DISTANCE = 0.1
/** Follow heading is held while the filtered subject moves slower than this (m/s). */
const HEADING_MIN_SPEED = 0.05
/** Pre-roll of the lag filter, in lag times (settled to ~3e-3 at the cut start). */
const PREROLL_LAGS = 4

const D2R = Math.PI / 180
const R2D = 180 / Math.PI
const UP: Vec3 = { x: 0, y: 1, z: 0 }

const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z })
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
const scale = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k })
const len = (a: Vec3): number => Math.hypot(a.x, a.y, a.z)
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const vec = (a: number[]): Vec3 => ({ x: a[0], y: a[1], z: a[2] })
const r4 = (v: number): number => {
  const x = Math.round(v * 1e4) / 1e4
  return x === 0 ? 0 : x
}
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function moveSpecOf(cut: DirectorCut): MoveSpec {
  const spec = (cut.director as { move?: MoveSpec } | undefined)?.move
  return isObj(spec) ? spec : {}
}

function cameraNodeOf(doc: DirectorDocument, id: string): DraftNode | undefined {
  return doc?.content?.nodes?.find((n) => n.id === id && n.type === 'camera')
}

/** The cut's move subject: cut.director.move.subject, else the framing subject of the cut's camera. */
export function cutMoveSubject(doc: DirectorDocument, cut: DirectorCut): string | undefined {
  const spec = moveSpecOf(cut)
  if (typeof spec.subject === 'string') return spec.subject
  return framingRecordOf(cameraNodeOf(doc, cut.cameraNodeId))?.request.subjects[0]
}

/** A pan without an aim, a track without metres and a follow cannot compile without a subject. */
export function moveNeedsSubject(cut: DirectorCut): boolean {
  const move = cut.director?.shot?.move
  const spec = moveSpecOf(cut)
  return (move === 'pan' && spec.aim === undefined) || (move === 'track' && typeof spec.metres !== 'number') || move === 'follow'
}

const bandCentre = (size: ShotSize): number => (SHOT_FRAMING[size].bottom + SHOT_FRAMING[size].top) / 2

/** Size whose frame height (fractions of H) is log-nearest to what the camera covers at the subject. */
function nearestSize(d0: number, fovDeg: number, height: number): ShotSize {
  const covered = (2 * d0 * Math.tan((fovDeg * D2R) / 2)) / height
  let best: ShotSize = SHOT_SIZES[0]
  let bestErr = Infinity
  for (const size of SHOT_SIZES) {
    const err = Math.abs(Math.log(covered / frameFraction(size)))
    if (err < bestErr) {
      best = size
      bestErr = err
    }
  }
  return best
}

const yawPitch = (d: Vec3): { yaw: number; pitch: number } => ({ yaw: Math.atan2(d.x, d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) })
const fromYawPitch = (yaw: number, pitch: number): Vec3 => ({
  x: Math.sin(yaw) * Math.cos(pitch),
  y: Math.sin(pitch),
  z: Math.cos(yaw) * Math.cos(pitch),
})
/** Signed shortest angle a -> b, radians in (-pi, pi]. */
function shortest(a: number, b: number): number {
  let d = (b - a) % (2 * Math.PI)
  if (d > Math.PI) d -= 2 * Math.PI
  if (d <= -Math.PI) d += 2 * Math.PI
  return d
}

/** Unclamped vertical FOV of a lens (degrees). */
const rawLensFov = (mm: number): number => 2 * Math.atan(SENSOR_HEIGHT_MM / 2 / mm) * R2D

interface Track {
  id: string
  /** sampled frames f0..e (pre-roll included) */
  f0: number
  poses: SubjectPose[]
  /** band-centre point per sampled frame, raw and filtered */
  raw: Vec3[]
  filtered: Vec3[]
}

interface Ctx {
  cut: DirectorCut
  move: ShotMove
  spec: MoveSpec
  s: number
  e: number
  n: number
  fps: number
  P0: Vec3
  L0: Vec3
  fov0: number
  /** shot.size, else the camera's framing size */
  size?: ShotSize
  /** fraction of H the subject point sits at */
  band: number
  track: Track | null
  u: (k: number) => number
  warnings: MoveWarning[]
}

type Gen = { ok: true; samples: CamSample[] | null } | { ok: false; code: 'DIRECTOR_EDIT_INVALID'; message: string }

const invalid = (message: string): Gen => ({ ok: false, code: 'DIRECTOR_EDIT_INVALID', message })

/** Filtered subject point on cut frame k (0..n). */
const Q = (c: Ctx, k: number): Vec3 => c.track!.filtered[c.s - c.track!.f0 + k]
const S = (c: Ctx, k: number): Vec3 => c.track!.raw[c.s - c.track!.f0 + k]

function frames(c: Ctx, at: (k: number) => CamSample): CamSample[] {
  const out: CamSample[] = []
  for (let k = 0; k <= c.n; k++) out.push(at(k))
  return out
}

/** Frame-height ratio target / current for push-in / pull-out, and the target size when sizes are known. */
function pushRatio(c: Ctx, d0: number | null): { ok: true; ratio: number; target?: ShotSize; current?: ShotSize } | { ok: false; message: string } {
  const tighter = c.move === 'push-in'
  const current = c.size ?? (c.track && d0 !== null ? nearestSize(d0, c.fov0, c.track.poses[0].height) : undefined)
  if (c.spec.to !== undefined) {
    if (!current) return { ok: false, message: `cut ${c.cut.id}: the current shot size is unknown; give the cut a size or use metres` }
    return { ok: true, ratio: frameFraction(c.spec.to) / frameFraction(current), target: c.spec.to, current }
  }
  if (typeof c.spec.metres === 'number' && d0 !== null) {
    return { ok: true, ratio: (d0 + (tighter ? -c.spec.metres : c.spec.metres)) / d0 }
  }
  if (!current) return { ok: false, message: `cut ${c.cut.id}: the current shot size is unknown; give the cut a size, a target size (to) or metres` }
  const next = SHOT_SIZES[SHOT_SIZES.indexOf(current) + (tighter ? 1 : -1)]
  if (!next) {
    return { ok: false, message: `cut ${c.cut.id}: no ${tighter ? 'tighter' : 'looser'} size than ${current}; give metres instead` }
  }
  return { ok: true, ratio: frameFraction(next) / frameFraction(current), target: next, current }
}

function genPushPull(c: Ctx): Gen {
  const anchor = c.track ? Q(c, 0) : c.L0
  const d0 = len(sub(anchor, c.P0))
  if (d0 < 1e-6) return invalid(`cut ${c.cut.id}: the camera sits on its ${c.track ? 'subject' : 'aim point'}`)

  if (c.spec.zoom) {
    let fov1: number
    if (typeof c.spec.lens === 'number') {
      fov1 = rawLensFov(c.spec.lens)
    } else {
      const step = pushRatio(c, d0)
      if (!step.ok) return invalid(step.message)
      fov1 = 2 * Math.atan(Math.tan((c.fov0 * D2R) / 2) * step.ratio) * R2D
    }
    if (fov1 < CAMERA_FOV_MIN - 1e-9 || fov1 > CAMERA_FOV_MAX + 1e-9) {
      c.warnings.push({
        code: 'CAMERA_FOV_CLAMPED',
        message: `cut ${c.cut.id}: the zoom needs a ${fov1.toFixed(1)} degree field of view; clamped to ${CAMERA_FOV_MIN}..${CAMERA_FOV_MAX}`,
        cutId: c.cut.id,
      })
      fov1 = Math.min(CAMERA_FOV_MAX, Math.max(CAMERA_FOV_MIN, fov1))
    }
    const t0 = Math.tan((c.fov0 * D2R) / 2)
    const t1 = Math.tan((fov1 * D2R) / 2)
    return { ok: true, samples: frames(c, (k) => ({ position: { ...c.P0 }, lookAt: { ...c.L0 }, fov: 2 * Math.atan(lerp(t0, t1, c.u(k))) * R2D })) }
  }

  const step = pushRatio(c, d0)
  if (!step.ok) return invalid(step.message)
  const d1 = d0 * step.ratio
  if (d1 < MIN_DOLLY_DISTANCE) return invalid(`cut ${c.cut.id}: the move ends ${d1.toFixed(2)} m from its ${c.track ? 'subject' : 'aim point'}; use fewer metres`)
  const dir = scale(sub(anchor, c.P0), 1 / d0)
  if (!c.track) {
    return { ok: true, samples: frames(c, (k) => ({ position: sub(c.L0, scale(dir, lerp(d0, d1, c.u(k)))), lookAt: { ...c.L0 }, fov: c.fov0 })) }
  }
  const aimOffset = sub(c.L0, anchor)
  const lift = step.target ? (bandCentre(step.target) - c.band) * c.track.poses[0].height : 0
  return {
    ok: true,
    samples: frames(c, (k) => {
      const u = c.u(k)
      const dist = lerp(d0, d1, u)
      const a = add(Q(c, k), scale(UP, lift * u))
      return { position: sub(a, scale(dir, dist)), lookAt: add(a, scale(aimOffset, dist / d0)), fov: c.fov0 }
    }),
  }
}

function genPan(c: Ctx, doc: DirectorDocument, sampler: SubjectSampler): Gen {
  const look = sub(c.L0, c.P0)
  const D = len(look)
  if (D < 1e-6) return invalid(`cut ${c.cut.id}: the camera aim point is on the camera`)
  const start = yawPitch(look)
  if (c.spec.aim !== undefined) {
    const end = aimPoint(c, doc, sampler)!
    const to = sub(end, c.P0)
    if (len(to) < 1e-6) return invalid(`cut ${c.cut.id}: the pan aim is on the camera`)
    const stop = yawPitch(to)
    const dYaw = shortest(start.yaw, stop.yaw)
    return {
      ok: true,
      samples: frames(c, (k) => {
        const u = c.u(k)
        return { position: { ...c.P0 }, lookAt: add(c.P0, scale(fromYawPitch(start.yaw + dYaw * u, lerp(start.pitch, stop.pitch, u)), D)), fov: c.fov0 }
      }),
    }
  }
  const s0 = yawPitch(sub(Q(c, 0), c.P0))
  const dYaw = shortest(s0.yaw, start.yaw)
  const dPitch = start.pitch - s0.pitch
  return {
    ok: true,
    samples: frames(c, (k) => {
      const q = yawPitch(sub(Q(c, k), c.P0))
      return { position: { ...c.P0 }, lookAt: add(c.P0, scale(fromYawPitch(q.yaw + dYaw, q.pitch + dPitch), D)), fov: c.fov0 }
    }),
  }
}

function genTrack(c: Ctx): Gen {
  if (c.track) {
    const travel = sub(S(c, c.n), S(c, 0))
    const flat = Math.hypot(travel.x, travel.z)
    if (flat >= MOVE_DEFAULTS.trackMinTravel) {
      const t = { x: travel.x / flat, y: 0, z: travel.z / flat }
      const q0 = Q(c, 0)
      const offset = sub(c.L0, c.P0)
      return {
        ok: true,
        samples: frames(c, (k) => {
          const d = sub(Q(c, k), q0)
          const position = add(c.P0, scale(t, d.x * t.x + d.z * t.z))
          return { position, lookAt: add(position, offset), fov: c.fov0 }
        }),
      }
    }
    if (typeof c.spec.metres !== 'number') {
      c.warnings.push({
        code: 'CAMERA_MOVE_SUBJECT_STATIC',
        message: `cut ${c.cut.id}: ${c.track.id} moves ${flat.toFixed(2)} m during the cut; nothing to track (give metres to slide)`,
        cutId: c.cut.id,
        nodeId: c.track.id,
      })
      return { ok: true, samples: null }
    }
  }
  const look = sub(c.L0, c.P0)
  const flat = Math.hypot(look.x, look.z)
  if (flat < 1e-6) return invalid(`cut ${c.cut.id}: a camera looking straight up or down has no sideways direction`)
  const right = { x: -look.z / flat, y: 0, z: look.x / flat }
  const side = scale(right, (c.spec.direction === 'left' ? -1 : 1) * (c.spec.metres as number))
  return {
    ok: true,
    samples: frames(c, (k) => {
      const shift = scale(side, c.u(k))
      return { position: add(c.P0, shift), lookAt: add(c.L0, shift), fov: c.fov0 }
    }),
  }
}

function genFollow(c: Ctx): Gen {
  const tr = c.track!
  // heading of the filtered subject over the whole sampled range (pre-roll included), held when slow
  const heading: number[] = [tr.poses[0].yawDeg]
  for (let i = 1; i < tr.filtered.length; i++) {
    const vx = (tr.filtered[i].x - tr.filtered[i - 1].x) * c.fps
    const vz = (tr.filtered[i].z - tr.filtered[i - 1].z) * c.fps
    heading.push(Math.hypot(vx, vz) >= HEADING_MIN_SPEED ? Math.atan2(vx, vz) * R2D : heading[i - 1])
  }
  const at = (k: number) => c.s - tr.f0 + k
  let offset: Vec3
  if (c.spec.side !== undefined || typeof c.spec.distance === 'number') {
    const side = c.spec.side ?? 'behind'
    const dist = typeof c.spec.distance === 'number' ? c.spec.distance : side === 'behind' ? MOVE_DEFAULTS.followBehind : MOVE_DEFAULTS.followBeside
    const h = tr.poses[0].height
    const y = (BODY_FRACTIONS.eyes - c.band) * h + MOVE_DEFAULTS.followAboveEyes
    // subject-local: +Z = facing, +X = the subject's left
    offset = side === 'behind' ? { x: 0, y, z: -dist } : { x: side === 'left' ? dist : -dist, y, z: 0 }
  } else {
    offset = subjectWorldToLocal(c.P0, Q(c, 0), heading[at(0)])
  }
  return {
    ok: true,
    samples: frames(c, (k) => {
      const q = Q(c, k)
      return { position: subjectLocalToWorld(offset, q, heading[at(k)]), lookAt: { ...q }, fov: c.fov0 }
    }),
  }
}

/** Pan sweep end point: a point, a character's band centre at the last frame, or a node's placed position. */
function aimPoint(c: Ctx, doc: DirectorDocument, sampler: SubjectSampler): Vec3 | null {
  const aim = c.spec.aim
  if (typeof aim === 'object' && aim !== null) return { x: aim.x, y: aim.y, z: aim.z }
  if (typeof aim !== 'string') return null
  const pose = sampler.pose(aim, c.e)
  if (pose) return landmarkPoint(pose, c.band)
  const node = doc.content.nodes.find((nd) => nd.id === aim)
  return node ? { ...node.transform.position } : null
}

function cameraHasKeys(fcurves: unknown, cameraId: string): boolean {
  if (!fcurves) return false
  if (FCurveSet.parse(fcurves).tracksForNode(cameraId).length > 0) return true
  return FCurveSet.parseUserKeys(fcurves)[cameraId] !== undefined
}

/**
 * Compile the cut's move into per-frame camera samples. ok:false only for a request that can never compile
 * (missing subject or amount); stale data (subject deleted, static subject) gives value null plus a warning, so a
 * sync pass never fails on it. value null without warnings: static, shorter than 2 frames, or no camera node.
 */
export function compileCutMove(sampler: SubjectSampler, cut: DirectorCut, opts: { sequenceId: string; fps: number; fcurves?: unknown }): MoveResult {
  const doc = sampler.doc
  const fps = opts.fps
  const shot = cut.director?.shot
  const move = shot?.move
  const s = cut.sourceFrameStart
  const e = cut.sourceFrameEnd
  const none: MoveResult = { ok: true, value: null, warnings: [] }
  if (!move || move === 'static' || e - s + 1 < MOVE_DEFAULTS.minFrames) return none
  const camera = cameraNodeOf(doc, cut.cameraNodeId)
  if (!camera) return none
  const spec = moveSpecOf(cut)
  const subject = cutMoveSubject(doc, cut)

  if (moveNeedsSubject(cut) && subject === undefined) {
    return { ok: false, code: 'DIRECTOR_MOVE_SUBJECT_REQUIRED', message: `cut ${cut.id}: a ${move} needs a subject${move === 'pan' ? ' or an aim' : move === 'track' ? ' or metres' : ''}` }
  }
  const missing = (nodeId: string): MoveResult => ({
    ok: true,
    value: null,
    warnings: [{ code: 'CAMERA_MOVE_SUBJECT_MISSING', message: `cut ${cut.id}: the ${move} target ${nodeId} no longer exists`, cutId: cut.id, nodeId }],
  })
  if (subject !== undefined && !sampler.pose(subject, s)) return missing(subject)
  if (move === 'pan' && typeof spec.aim === 'string' && !sampler.pose(spec.aim, e) && !doc.content.nodes.some((nd) => nd.id === spec.aim)) {
    return missing(spec.aim)
  }

  const start = evaluateCameraPose(camera, [], s, fps)
  const P0 = vec(start.position)
  const L0 = vec(start.lookAt)
  const fov0 = start.fov
  const size = shot?.size ?? framingRecordOf(camera)?.request.size
  const band = size ? bandCentre(size) : BODY_FRACTIONS.chest
  const lag = typeof spec.lag === 'number' ? spec.lag : MOVE_DEFAULTS.lag

  let track: Track | null = null
  if (subject !== undefined) {
    const tlStart = doc.content.timeline.frameStart
    const f0 = Math.min(s, Math.max(tlStart, s - Math.ceil(PREROLL_LAGS * Math.max(lag, 0) * fps)))
    const poses: SubjectPose[] = []
    for (let f = f0; f <= e; f++) poses.push(sampler.pose(subject, f) ?? poses[poses.length - 1])
    const raw = poses.map((p) => landmarkPoint(p, band))
    track = { id: subject, f0, poses, raw, filtered: dampSeries(raw, lag, fps) }
  }

  const n = e - s
  const ramp = MOVE_EASE_SECONDS * fps
  const ctx: Ctx = { cut, move, spec, s, e, n, fps, P0, L0, fov0, size, band, track, u: (k) => easeTrapezoid(k, n, ramp), warnings: [] }
  let gen: Gen
  if (move === 'push-in' || move === 'pull-out') gen = genPushPull(ctx)
  else if (move === 'pan') gen = genPan(ctx, doc, sampler)
  else if (move === 'track') gen = genTrack(ctx)
  else gen = genFollow(ctx)
  if (!gen.ok) return gen
  if (!gen.samples) return { ok: true, value: null, warnings: ctx.warnings }

  if (cameraHasKeys(opts.fcurves, camera.id)) {
    ctx.warnings.push({
      code: 'CAMERA_KEYFRAMES_SUSPENDED',
      message: `cut ${cut.id}: camera ${camera.id} has keyframes; a camera move suspends all of them`,
      cutId: cut.id,
      nodeId: camera.id,
    })
  }
  const binding = camera.camera?.subject
  if (binding?.follow && subjectOverridesMotion(binding)) {
    ctx.warnings.push({
      code: 'CAMERA_MOVE_OVERRIDDEN',
      message: `cut ${cut.id}: camera ${camera.id} follows ${binding.nodeId}; the binding overrides the move`,
      cutId: cut.id,
      nodeId: camera.id,
    })
  }

  const aimEnd = move === 'pan' && spec.aim !== undefined ? aimPoint(ctx, doc, sampler) : null
  const inputs = ownedHash({
    fps,
    range: [s, e],
    camera: camera.id,
    move,
    spec,
    shot,
    size: size ?? null,
    pose: {
      position: P0,
      lookAt: L0,
      fov: fov0,
      aspect: r4(cameraNumericAspect(camera.camera, doc.content.aspectRatio, 16 / 9)),
    },
    subject: track ? { id: track.id, f0: track.f0, poses: track.poses.map((p) => [p.x, p.y, p.z, p.yawDeg, p.height].map(r4)) } : null,
    aim: aimEnd ? [aimEnd.x, aimEnd.y, aimEnd.z].map(r4) : null,
  })
  const value: CompiledMove = { cutId: cut.id, cameraId: camera.id, move, samples: gen.samples, inputs }
  if (subject !== undefined) value.subject = subject
  return { ok: true, value, warnings: ctx.warnings }
}
