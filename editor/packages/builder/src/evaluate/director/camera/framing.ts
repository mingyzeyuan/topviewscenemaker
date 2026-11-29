// Topview Director: camera framing solver (CAM-02, D-04..D-07). Subject(s) + shot size + angle + side (or
// over-the-shoulder) -> camera position, aim and lens. Each size names a body band (fractions of the subject
// height) that must fill the frame height; the band is solved exactly in the vertical plane through camera and
// subject (top edge on the band top, bottom edge on the band bottom), so tilted views still fill. Composition:
// the subject is put on a third line with look room by yawing the view about world up. Placement problems
// (camera inside a box, subject blocked) are warnings, never refusals (D-07). Pure and deterministic (D-06):
// no clock, no randomness, every output number rounded.
import type { DirectorDocument, DraftNode, Vec3 } from '../../../contract/types'
import { focalLengthToFov, fovToFocalLength } from '../../camera/focalLength'
import { CAMERA_FOV_MAX, CAMERA_FOV_MIN } from '../../../data/cameraLibrary'
import { SHOT_ANGLES, SHOT_SIZES } from '../cuts'
import type { ShotAngle, ShotSize } from '../cuts'
import {
  CHARACTER_RADIUS,
  cameraView,
  forwardOf,
  nodeFootprints,
  pointInFootprint,
  projectToView,
  rayHitsCylinder,
  rayHitsFootprint,
  rightOf,
} from '../geometry'
import type { XZ } from '../geometry'
import { obstaclesOf } from '../lint/samples'
import { landmarkPoint } from './body'
import type { SubjectPose, SubjectSampler } from './body'

export const CAMERA_SIDES = ['front', 'front-left', 'left', 'behind-left', 'behind', 'behind-right', 'right', 'front-right'] as const
export type CameraSide = (typeof CAMERA_SIDES)[number]

/** Camera azimuth around the subject relative to its facing, degrees; + = the subject's left. */
export const SIDE_AZIMUTH_DEG: Record<CameraSide, number> = {
  front: 0,
  'front-left': 45,
  left: 90,
  'behind-left': 135,
  behind: 180,
  'behind-right': -135,
  right: -90,
  'front-right': -45,
}

/** Body band in frame (fractions of the subject height, bottom..top) and default lens per size (D-04). */
export const SHOT_FRAMING: Record<ShotSize, { bottom: number; top: number; lensMm: number }> = {
  wide: { bottom: -0.6, top: 2.4, lensMm: 24 },
  full: { bottom: -0.04, top: 1.08, lensMm: 35 },
  medium: { bottom: 0.52, top: 1.06, lensMm: 50 },
  close: { bottom: 0.66, top: 1.04, lensMm: 85 },
  'extreme-close': { bottom: 0.84, top: 1.0, lensMm: 100 },
}

/** high / low: elevation of the camera above / below its aim, degrees (D-05 15..30). */
export const DEFAULT_TILT_DEG = 20
export const THIRDS_NDC = 1 / 3
/** Over-the-shoulder camera offsets from the near character, metres; above = over its shoulders. */
export const OTS_OFFSET = { side: 0.35, back: 0.6, above: 0.15 }

/** Two-shot: the pair plus this margin (metres) spans TWO_SHOT_FILL of the frame width. */
const TWO_SHOT_MARGIN = 0.8
const TWO_SHOT_FILL = 0.8
/** Subjects closer than this have no defined direction between them. */
const MIN_SEPARATION = 0.05
/** Facing toward screen right/left beyond this (dot with camera right) gets look room. */
const LOOK_ROOM_DOT = 0.25
/** Near-shoulder probes for OTS (metres along the shoulder side): neck at chin height, shoulder tip. */
const OTS_PROBES: { along: number; mark: 'chin' | 'shoulders' }[] = [
  { along: 0.1, mark: 'chin' },
  { along: 0.2, mark: 'shoulders' },
]
const OBSTACLE_INFLATE = 0.1
const FOV_CLAMP_TOL_MM = 0.05

const D2R = Math.PI / 180
const R2D = 180 / Math.PI

export function frameFraction(size: ShotSize): number {
  return SHOT_FRAMING[size].top - SHOT_FRAMING[size].bottom
}

/** Camera Euler rotation (degrees) aiming from position at lookAt, the convention `node batch` view writes. */
export function cameraRotationFor(position: Vec3, lookAt: Vec3): Vec3 {
  const dx = lookAt.x - position.x
  const dy = lookAt.y - position.y
  const dz = lookAt.z - position.z
  return { x: zero(Math.atan2(dy, Math.hypot(dx, dz)) * R2D), y: zero(Math.atan2(-dx, -dz) * R2D), z: 0 }
}

export interface FramingInput {
  /** 1 or 2 character node ids (already resolved) */
  subjects: string[]
  size: ShotSize
  /** default 'eye-level' */
  angle?: ShotAngle
  /** default 'front' (ignored with over) */
  side?: CameraSide
  /** near character id (OTS); subjects[0] = far character */
  over?: string
  /** default 'right' */
  shoulder?: 'left' | 'right'
  frame: number
  /** mm */
  lens?: number
  /** m, camera to aim */
  distance?: number
  /** degrees for high/low, default 20 (D-05 15..30) */
  tilt?: number
  aspect: number
}

export type FramingWarningCode = 'CAMERA_INSIDE_OBSTACLE' | 'CAMERA_SUBJECT_BLOCKED' | 'CAMERA_FOV_CLAMPED' | 'CAMERA_OTS_SHOULDER_OUT'

export interface FramingWarning {
  code: FramingWarningCode
  message: string
  nodeId?: string
  otherNodeId?: string
}

type ScreenPoint = { x: number; y: number } | null

export interface FramingSolution {
  position: Vec3
  lookAt: Vec3
  rotation: Vec3
  /** vertical, degrees */
  fov: number
  focalLength: number
  /** camera to aim, metres */
  distance: number
  frame: number
  subjects: SubjectPose[]
  screen: { eyes: ScreenPoint; top: ScreenPoint; chest: ScreenPoint; feet: ScreenPoint }
  warnings: FramingWarning[]
}

export type FramingResult = { ok: true; value: FramingSolution } | { ok: false; code: 'DIRECTOR_FRAME_INVALID'; message: string }

/** The record `director frame` stores on the camera node at `node.director.framing`. */
export interface FramingRecord {
  request: {
    subjects: string[]
    size: ShotSize
    angle?: ShotAngle
    side?: CameraSide
    over?: string
    shoulder?: 'left' | 'right'
    /** frame index, never seconds */
    at: number
    lens?: number
    distance?: number
    tilt?: number
  }
  solved: { frame: number; distance: number; focalLength: number }
}

// ---- small helpers ----

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const zero = (v: number): number => (v === 0 ? 0 : v)

/** Round to 1/p and fold -0 into 0 (stable JSON). */
function r(v: number, p = 1e5): number {
  const x = Math.round(v * p) / p
  return x === 0 ? 0 : x
}

const rv = (v: Vec3): Vec3 => ({ x: r(v.x), y: r(v.y), z: r(v.z) })

function unitXZ(x: number, z: number): XZ | null {
  const len = Math.hypot(x, z)
  return len > 1e-9 ? { x: x / len, z: z / len } : null
}

const yawOfXZ = (v: XZ): number => Math.atan2(v.x, v.z) * R2D

/** x in [lo, hi] with f(x) = target for increasing f; log-space for positive ranges. Deterministic, fixed steps. */
function bisect(lo: number, hi: number, f: (x: number) => number, target: number, log: boolean): number {
  let a = lo
  let b = hi
  for (let i = 0; i < 200; i++) {
    const m = log ? Math.sqrt(a * b) : (a + b) / 2
    if (f(m) < target) a = m
    else b = m
  }
  return log ? Math.sqrt(a * b) : (a + b) / 2
}

function invalid(message: string): FramingResult {
  return { ok: false, code: 'DIRECTOR_FRAME_INVALID', message }
}

// ---- vertical-plane solve ----

interface Band {
  topY: number
  botY: number
  eyeY: number
}

interface Vertical {
  /** horizontal distance camera -> subject axis */
  r: number
  /** camera height */
  h: number
  /** aim height on the subject axis */
  lookY: number
  /** vertical fov, degrees (clamped) */
  v: number
  /** lens the geometry asked for before clamping (mm), when solved from the band */
  solvedMm?: number
}

/** Ray elevation angles (radians) from camera (r, h) to the band top and bottom. */
const topAngle = (b: Band, r0: number, h: number): number => Math.atan2(b.topY - h, r0)
const botAngle = (b: Band, r0: number, h: number): number => Math.atan2(b.botY - h, r0)

const clampFov = (v: number): number => Math.min(CAMERA_FOV_MAX, Math.max(CAMERA_FOV_MIN, v))

/** From a fixed camera (r, h): aim bisects the band; lens from the band unless given. */
function fromFixedCamera(b: Band, r0: number, h: number, lensFov?: number): Vertical {
  const at = topAngle(b, r0, h)
  const ab = botAngle(b, r0, h)
  const pitch = (at + ab) / 2
  const raw = (at - ab) * R2D
  const v = lensFov ?? clampFov(raw)
  return { r: r0, h, lookY: h + r0 * Math.tan(pitch), v, solvedMm: lensFov === undefined ? fovToFocalLength(raw) : undefined }
}

function solveVertical(
  b: Band,
  angle: ShotAngle,
  tiltDeg: number,
  lensFov: number | undefined,
  distance: number | undefined,
): Vertical | string {
  const centreY = (b.topY + b.botY) / 2
  const F = b.topY - b.botY
  if (angle === 'eye-level') {
    // camera at eye height (kept inside the band so the band can be split around it)
    const h = Math.min(b.topY - 0.05 * F, Math.max(b.botY + 0.05 * F, b.eyeY))
    const subtended = (r0: number): number => topAngle(b, r0, h) - botAngle(b, r0, h)
    const pitchAt = (r0: number): number => (topAngle(b, r0, h) + botAngle(b, r0, h)) / 2
    if (distance !== undefined && lensFov !== undefined) {
      const dy = Math.max(-0.95 * distance, Math.min(0.95 * distance, h - centreY))
      return { r: Math.sqrt(distance * distance - dy * dy), h, lookY: h - dy, v: lensFov }
    }
    if (distance !== undefined) {
      const r0 = bisect(1e-4, 1e5, (x) => x / Math.cos(pitchAt(x)), distance, true)
      const raw = subtended(r0) * R2D
      const v = clampFov(raw)
      if (v === raw) return { r: r0, h, lookY: h + r0 * Math.tan(pitchAt(r0)), v, solvedMm: fovToFocalLength(raw) }
      const dy = Math.max(-0.95 * distance, Math.min(0.95 * distance, h - centreY))
      return { r: Math.sqrt(distance * distance - dy * dy), h, lookY: h - dy, v, solvedMm: fovToFocalLength(raw) }
    }
    const v = lensFov as number
    const r0 = bisect(1e-4, 1e5, (x) => -subtended(x), -v * D2R, true)
    return { r: r0, h, lookY: h + r0 * Math.tan(pitchAt(r0)), v }
  }
  // high looks down at the aim (camera above it), low looks up
  const theta = (angle === 'high' ? -tiltDeg : tiltDeg) * D2R
  if (distance !== undefined && lensFov !== undefined) {
    const r0 = distance * Math.cos(theta)
    return { r: r0, h: centreY - r0 * Math.tan(theta), lookY: centreY, v: lensFov }
  }
  if (distance !== undefined) {
    const r0 = distance * Math.cos(theta)
    const span = (vDeg: number): number => Math.tan(theta + (vDeg * D2R) / 2) - Math.tan(theta - (vDeg * D2R) / 2)
    const vMax = 2 * (90 - Math.abs(theta) * R2D) - 1e-6
    const raw = bisect(1e-6, vMax, span, F / r0, false)
    const v = clampFov(raw)
    if (v === raw) {
      const h = b.topY - r0 * Math.tan(theta + (v * D2R) / 2)
      return { r: r0, h, lookY: h + r0 * Math.tan(theta), v, solvedMm: fovToFocalLength(raw) }
    }
    return { r: r0, h: centreY - r0 * Math.tan(theta), lookY: centreY, v, solvedMm: fovToFocalLength(raw) }
  }
  const v = lensFov as number
  const a = theta + (v * D2R) / 2
  const c = theta - (v * D2R) / 2
  if (a >= Math.PI / 2 - 1e-6 || c <= -Math.PI / 2 + 1e-6) {
    return `tilt ${tiltDeg} plus half the field of view (${r(v / 2, 1e3)}) must stay below 90 degrees`
  }
  const r0 = F / (Math.tan(a) - Math.tan(c))
  const h = b.topY - r0 * Math.tan(a)
  return { r: r0, h, lookY: h + r0 * Math.tan(theta), v }
}

/**
 * Yaw angle (radians, + = turn left) that puts a point now dead ahead at NDC x = n, for a view pitched by
 * `pitch`: solves cos(p) sin(a) = k (cos^2(p) cos(a) + sin^2(p)) with k = n tan(v/2) aspect.
 */
function thirdsYaw(n: number, pitch: number, vDeg: number, aspect: number): number {
  if (n === 0) return 0
  const k = n * Math.tan((vDeg * D2R) / 2) * aspect
  const c = Math.cos(pitch)
  const s = Math.sin(pitch)
  const A = c
  const B = -k * c * c
  const R = Math.hypot(A, B)
  return Math.asin(Math.max(-1, Math.min(1, (k * s * s) / R))) - Math.atan2(B, A)
}

// ---- solver ----

function poseOrError(sampler: SubjectSampler, id: unknown, frame: number, field: string): SubjectPose | string {
  if (typeof id !== 'string' || !id) return `${field} must be a character node id`
  const pose = sampler.pose(id, frame)
  return pose ?? `${field} '${id}' is not a character in this scene`
}

function bandOf(s: SubjectPose, size: ShotSize): Band {
  const f = SHOT_FRAMING[size]
  return { topY: s.y + f.top * s.height, botY: s.y + f.bottom * s.height, eyeY: landmarkPoint(s, 'eyes').y }
}

export function solveFraming(sampler: SubjectSampler, input: FramingInput): FramingResult {
  const subjects = input?.subjects
  if (!Array.isArray(subjects) || subjects.length < 1 || subjects.length > 2) {
    return invalid('subjects must list 1 or 2 characters')
  }
  if (!SHOT_SIZES.includes(input.size)) return invalid(`size ${JSON.stringify(input.size)} is not one of ${SHOT_SIZES.join(', ')}`)
  const angle: ShotAngle = input.angle ?? 'eye-level'
  if (!SHOT_ANGLES.includes(angle)) return invalid(`angle ${JSON.stringify(input.angle)} is not one of ${SHOT_ANGLES.join(', ')}`)
  const side: CameraSide = input.side ?? 'front'
  if (!CAMERA_SIDES.includes(side)) return invalid(`side ${JSON.stringify(input.side)} is not one of ${CAMERA_SIDES.join(', ')}`)
  const shoulder = input.shoulder ?? 'right'
  if (shoulder !== 'left' && shoulder !== 'right') return invalid(`shoulder ${JSON.stringify(input.shoulder)} is not one of left, right`)
  const frame = input.frame
  if (!Number.isInteger(frame)) return invalid('frame must be an integer frame index')
  if (!finite(input.aspect) || input.aspect <= 0) return invalid('aspect must be a positive number')
  if (input.lens !== undefined && (!finite(input.lens) || input.lens <= 0)) return invalid('lens must be a positive number of millimetres')
  if (input.distance !== undefined && (!finite(input.distance) || input.distance <= 0)) {
    return invalid('distance must be a positive number of metres')
  }
  const tilt = input.tilt ?? DEFAULT_TILT_DEG
  if (!finite(tilt) || tilt <= 0 || tilt >= 90) return invalid('tilt must be between 0 and 90 degrees')

  const poses: SubjectPose[] = []
  for (let k = 0; k < subjects.length; k++) {
    const p = poseOrError(sampler, subjects[k], frame, `subjects[${k}]`)
    if (typeof p === 'string') return invalid(p)
    poses.push(p)
  }
  if (poses.length === 2) {
    if (poses[0].id === poses[1].id) return invalid('subjects must be two different characters')
    if (Math.hypot(poses[1].x - poses[0].x, poses[1].z - poses[0].z) < MIN_SEPARATION) {
      return invalid('subjects stand on the same spot; the two-shot has no direction')
    }
  }
  let near: SubjectPose | null = null
  if (input.over !== undefined) {
    if (poses.length !== 1) return invalid('over takes exactly one subject (the far character)')
    if (input.over === poses[0].id) return invalid('over must be a different character than the subject')
    const n = poseOrError(sampler, input.over, frame, 'over')
    if (typeof n === 'string') return invalid(n)
    if (Math.hypot(poses[0].x - n.x, poses[0].z - n.z) < MIN_SEPARATION) {
      return invalid('over and the subject stand on the same spot')
    }
    near = n
  }

  const warnings: FramingWarning[] = []
  const lensFov = input.lens !== undefined ? focalLengthToFov(input.lens) : undefined
  if (input.lens !== undefined && Math.abs(input.lens - fovToFocalLength(lensFov as number)) > FOV_CLAMP_TOL_MM) {
    warnings.push(clampedWarning(input.lens, lensFov as number))
  }

  const S = poses[0]
  let axis: XZ
  let camXZ: XZ
  let vert: Vertical
  let n = 0
  if (near) {
    // OTS: fixed spot behind and above the near character's shoulder, aim at the far character's band
    const u = unitXZ(S.x - near.x, S.z - near.z) as XZ
    const rgt = rightOf(yawOfXZ(u))
    const sgn = shoulder === 'right' ? 1 : -1
    camXZ = {
      x: near.x + sgn * rgt.x * OTS_OFFSET.side - u.x * OTS_OFFSET.back,
      z: near.z + sgn * rgt.z * OTS_OFFSET.side - u.z * OTS_OFFSET.back,
    }
    axis = { x: S.x, z: S.z }
    const h = landmarkPoint(near, 'shoulders').y + OTS_OFFSET.above
    const band = bandOf(S, input.size)
    vert = fromFixedCamera(band, Math.hypot(axis.x - camXZ.x, axis.z - camXZ.z), h, lensFov)
    n = sgn * THIRDS_NDC
  } else {
    let band: Band
    let baseYaw: number
    if (poses.length === 2) {
      const [A, B] = poses
      const bA = bandOf(A, input.size)
      const bB = bandOf(B, input.size)
      const gap = Math.hypot(B.x - A.x, B.z - A.z)
      const F = Math.max(bA.topY - bA.botY, bB.topY - bB.botY, (gap + TWO_SHOT_MARGIN) / input.aspect / TWO_SHOT_FILL)
      const centreY = ((bA.topY + bA.botY) / 2 + (bB.topY + bB.botY) / 2) / 2
      band = { topY: centreY + F / 2, botY: centreY - F / 2, eyeY: (bA.eyeY + bB.eyeY) / 2 }
      axis = { x: (A.x + B.x) / 2, z: (A.z + B.z) / 2 }
      const u = unitXZ(B.x - A.x, B.z - A.z) as XZ
      const perp = { x: -u.z, z: u.x }
      const fa = forwardOf(A.yawDeg)
      const fb = forwardOf(B.yawDeg)
      const facing = (fa.x + fb.x) * perp.x + (fa.z + fb.z) * perp.z
      baseYaw = yawOfXZ(facing < -1e-6 ? { x: -perp.x, z: -perp.z } : perp)
    } else {
      band = bandOf(S, input.size)
      axis = { x: S.x, z: S.z }
      baseYaw = S.yawDeg
    }
    const solved = solveVertical(
      band,
      angle,
      tilt,
      lensFov ?? (input.distance === undefined ? focalLengthToFov(SHOT_FRAMING[input.size].lensMm) : undefined),
      input.distance,
    )
    if (typeof solved === 'string') return invalid(solved)
    vert = solved
    const dir = forwardOf(baseYaw + SIDE_AZIMUTH_DEG[side])
    camXZ = { x: axis.x + dir.x * vert.r, z: axis.z + dir.z * vert.r }
    if (poses.length === 1) {
      const fwd = forwardOf(S.yawDeg)
      // camera right for a heading g (camera -> subject) is (-g.z, g.x); g = -dir
      const look = fwd.x * dir.z + fwd.z * -dir.x
      n = look > LOOK_ROOM_DOT ? -THIRDS_NDC : look < -LOOK_ROOM_DOT ? THIRDS_NDC : 0
    }
  }
  if (vert.solvedMm !== undefined && Math.abs(vert.solvedMm - fovToFocalLength(vert.v)) > FOV_CLAMP_TOL_MM) {
    warnings.push(clampedWarning(vert.solvedMm, vert.v))
  }

  // aim on the subject axis, then yaw the view about world up so the subject lands on its third
  const position: Vec3 = { x: camXZ.x, y: vert.h, z: camXZ.z }
  let gx = axis.x - camXZ.x
  let gz = axis.z - camXZ.z
  const pitch = Math.atan2(vert.lookY - vert.h, Math.hypot(gx, gz))
  const alpha = thirdsYaw(n, pitch, vert.v, input.aspect)
  if (alpha !== 0) {
    // left of heading (gx, gz) is (gz, -gx)
    const c = Math.cos(alpha)
    const s = Math.sin(alpha)
    const nx = gx * c + gz * s
    const nz = gz * c - gx * s
    gx = nx
    gz = nz
  }
  const lookAt: Vec3 = { x: camXZ.x + gx, y: vert.lookY, z: camXZ.z + gz }
  const fov = r(vert.v)
  const pos = rv(position)
  const aim = rv(lookAt)
  const rotation = cameraRotationFor(pos, aim)
  const view = cameraView({ position: pos, rotation, lookAt: aim, fov }, input.aspect)

  if (near) {
    const sgn = shoulder === 'right' ? 1 : -1
    const u = unitXZ(S.x - near.x, S.z - near.z) as XZ
    const rgt = rightOf(yawOfXZ(u))
    const visible = OTS_PROBES.some(({ along, mark }) => {
      const base = landmarkPoint(near as SubjectPose, mark)
      const q = projectToView(view, { x: base.x + sgn * rgt.x * along, y: base.y, z: base.z + sgn * rgt.z * along })
      return q !== null && Math.abs(q.x) <= 1 && Math.abs(q.y) <= 1
    })
    if (!visible) {
      warnings.push({
        code: 'CAMERA_OTS_SHOULDER_OUT',
        message: `${near.id}'s ${shoulder} shoulder is outside the frame; use a wider lens or a looser size`,
        nodeId: near.id,
      })
    }
  }

  const seen = new Set(warnings.map(warningKey))
  for (let k = 0; k < poses.length; k++) {
    const exclude = poses.filter((_, j) => j !== k).map((p) => p.id)
    if (near) exclude.push(near.id)
    for (const w of placementWarnings(sampler.doc, sampler, { position: pos, frame, subjectId: poses[k].id, excludeIds: exclude })) {
      const key = warningKey(w)
      if (seen.has(key)) continue
      seen.add(key)
      warnings.push(w)
    }
  }

  const screenOf = (mark: 'eyes' | 'top' | 'chest' | 'feet'): ScreenPoint => {
    const q = projectToView(view, landmarkPoint(S, mark))
    return q ? { x: r(q.x), y: r(q.y) } : null
  }
  return {
    ok: true,
    value: {
      position: pos,
      lookAt: aim,
      rotation: { x: r(rotation.x), y: r(rotation.y), z: 0 },
      fov,
      focalLength: r(fovToFocalLength(fov), 1e4),
      distance: r(Math.hypot(aim.x - pos.x, aim.y - pos.y, aim.z - pos.z), 1e4),
      frame,
      subjects: poses.map((p) => ({ ...p, x: r(p.x), y: r(p.y), z: r(p.z), yawDeg: r(p.yawDeg), height: r(p.height) })),
      screen: { eyes: screenOf('eyes'), top: screenOf('top'), chest: screenOf('chest'), feet: screenOf('feet') },
      warnings,
    },
  }
}

function clampedWarning(mm: number, fov: number): FramingWarning {
  return {
    code: 'CAMERA_FOV_CLAMPED',
    message: `lens ${r(mm, 10)} mm is outside the camera range; clamped to ${r(fovToFocalLength(fov), 10)} mm (fov ${r(fov, 100)} degrees)`,
  }
}

const warningKey = (w: FramingWarning): string => `${w.code}|${w.nodeId ?? ''}|${w.otherNodeId ?? ''}`

// ---- placement checks (D-07) ----

function nameOf(doc: DirectorDocument, id: string): string {
  const node = (doc?.content?.nodes ?? []).find((nd) => nd?.id === id)
  return node?.name && node.name !== id ? `${node.name} (${id})` : id
}

/**
 * Camera inside an obstacle (footprint inflated 0.1 m, y inside its range) and subject blocked (both rays to eyes
 * and chest hit the same obstacle box or another character's cylinder). Never refuses; one warning per node.
 */
export function placementWarnings(
  doc: DirectorDocument,
  sampler: SubjectSampler,
  at: { position: Vec3; frame: number; subjectId?: string; excludeIds?: string[] },
): FramingWarning[] {
  const out: FramingWarning[] = []
  const p = at.position
  const exclude = new Set(at.excludeIds ?? [])
  const obstacles = obstaclesOf(doc, nodeFootprints(doc))
  const inside = new Set<string>()
  for (const ob of obstacles) {
    if (inside.has(ob.reportId)) continue
    if (pointInFootprint(ob.fp, p, OBSTACLE_INFLATE) && p.y >= ob.fp.yMin && p.y <= ob.fp.yMax) {
      inside.add(ob.reportId)
      out.push({
        code: 'CAMERA_INSIDE_OBSTACLE',
        message: `the camera sits inside ${nameOf(doc, ob.reportId)}`,
        nodeId: ob.reportId,
      })
    }
  }
  const subject = at.subjectId ? sampler.pose(at.subjectId, at.frame) : null
  if (!subject) return out
  const eyes = landmarkPoint(subject, 'eyes')
  const chest = landmarkPoint(subject, 'chest')
  const blocked = (id: string): void => {
    out.push({
      code: 'CAMERA_SUBJECT_BLOCKED',
      message: `${nameOf(doc, id)} blocks the camera's view of ${nameOf(doc, subject.id)}`,
      nodeId: subject.id,
      otherNodeId: id,
    })
  }
  const reported = new Set<string>()
  for (const ob of obstacles) {
    if (inside.has(ob.reportId) || reported.has(ob.reportId) || ob.chain.has(subject.id)) continue
    if ([...ob.chain].some((id) => exclude.has(id))) continue
    if (rayHitsFootprint(p, eyes, ob.fp) && rayHitsFootprint(p, chest, ob.fp)) {
      reported.add(ob.reportId)
      blocked(ob.reportId)
    }
  }
  for (const node of doc?.content?.nodes ?? []) {
    if (node?.type !== 'character' || node.id === subject.id || exclude.has(node.id)) continue
    const other = sampler.pose(node.id, at.frame)
    if (!other) continue
    const c = { x: other.x, z: other.z }
    const top = other.y + other.height
    if (rayHitsCylinder(p, eyes, c, CHARACTER_RADIUS, other.y, top) && rayHitsCylinder(p, chest, c, CHARACTER_RADIUS, other.y, top)) {
      blocked(node.id)
    }
  }
  return out
}

// ---- framing record ----

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** `node.director.framing` when it has the FramingRecord shape (loose check), else null. */
export function framingRecordOf(node: DraftNode | undefined): FramingRecord | null {
  const director = (node as (DraftNode & { director?: unknown }) | undefined)?.director
  const rec = isObject(director) ? director.framing : undefined
  if (!isObject(rec) || !isObject(rec.request) || !isObject(rec.solved)) return null
  const q = rec.request
  const s = rec.solved
  if (!Array.isArray(q.subjects) || q.subjects.length < 1 || !q.subjects.every((id) => typeof id === 'string')) return null
  if (typeof q.size !== 'string' || !(SHOT_SIZES as readonly string[]).includes(q.size)) return null
  if (!finite(q.at)) return null
  if (!finite(s.frame) || !finite(s.distance) || !finite(s.focalLength)) return null
  return rec as unknown as FramingRecord
}

