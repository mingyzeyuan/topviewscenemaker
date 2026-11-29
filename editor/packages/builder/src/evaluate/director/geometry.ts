// Topview Director: small hand-written geometry kit for relative targets and director lint (no three.js
// in evaluate/). Conventions: rotation.y in degrees, 0 faces +Z, 90 faces +X (waypointPath.ts yawOf);
// Euler order XYZ like three.js; cameras look down local -Z.
// Props are judged at their static pose (node.transform), not animated: footprints come from primitive
// parameters x scale, composed with the parent group transform (grouped primitives are group-local),
// or from measured bounds passed in by the caller. Characters are not footprints: lint models them as
// vertical cylinders (CHARACTER_RADIUS x CHARACTER_HEIGHT).
import type { DirectorDocument, DraftNode, Vec3 } from '../../contract/types'

export type { Vec3 }

export interface XZ {
  x: number
  z: number
}

export const CHARACTER_RADIUS = 0.25
export const CHARACTER_HEIGHT = 1.6

const D2R = Math.PI / 180
const EPS = 1e-9
/** Segment tests ignore a hit at the end point itself ("strictly before `to`"). */
const SEGMENT_END = 1 - 1e-6

export function forwardOf(yawDeg: number): XZ {
  return { x: Math.sin(yawDeg * D2R), z: Math.cos(yawDeg * D2R) }
}

/** forward x up: a model facing +Z has its right at -X (glTF: its left is +X). */
export function rightOf(yawDeg: number): XZ {
  return { x: -Math.cos(yawDeg * D2R), z: Math.sin(yawDeg * D2R) }
}

export interface Footprint {
  nodeId: string
  center: XZ
  /** unit world XZ direction of the footprint's local +X */
  axisX: XZ
  /** unit world XZ direction of the footprint's local +Z (a prop's default front) */
  axisZ: XZ
  halfX: number
  halfZ: number
  yMin: number
  yMax: number
  source: 'primitive' | 'group' | 'bounds'
}

export interface NodeBounds {
  min: Vec3
  max: Vec3
}

// ---- affine math (row-major 3x3 + translation) ----

type Mat3 = number[]

interface Affine {
  m: Mat3
  t: Vec3
}

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

/** three.js Euler 'XYZ' rotation matrix (Rx * Ry * Rz), degrees. */
function eulerMatrix(rotation: Partial<Vec3> | undefined): Mat3 {
  const x = num(rotation?.x, 0) * D2R
  const y = num(rotation?.y, 0) * D2R
  const z = num(rotation?.z, 0) * D2R
  const a = Math.cos(x)
  const b = Math.sin(x)
  const c = Math.cos(y)
  const d = Math.sin(y)
  const e = Math.cos(z)
  const f = Math.sin(z)
  return [
    c * e, -c * f, d,
    a * f + b * e * d, a * e - b * f * d, -b * c,
    b * f - a * e * d, b * e + a * f * d, a * c,
  ]
}

function mulVec(m: Mat3, v: Vec3): Vec3 {
  return {
    x: m[0] * v.x + m[1] * v.y + m[2] * v.z,
    y: m[3] * v.x + m[4] * v.y + m[5] * v.z,
    z: m[6] * v.x + m[7] * v.y + m[8] * v.z,
  }
}

function mulMat(p: Mat3, q: Mat3): Mat3 {
  const out: Mat3 = new Array(9).fill(0)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = p[r * 3] * q[c] + p[r * 3 + 1] * q[3 + c] + p[r * 3 + 2] * q[6 + c]
    }
  }
  return out
}

function localAffine(node: DraftNode): Affine {
  const tr = node.transform
  const r = eulerMatrix(tr?.rotation)
  const sx = num(tr?.scale?.x, 1)
  const sy = num(tr?.scale?.y, 1)
  const sz = num(tr?.scale?.z, 1)
  return {
    m: [r[0] * sx, r[1] * sy, r[2] * sz, r[3] * sx, r[4] * sy, r[5] * sz, r[6] * sx, r[7] * sy, r[8] * sz],
    t: { x: num(tr?.position?.x, 0), y: num(tr?.position?.y, 0), z: num(tr?.position?.z, 0) },
  }
}

function worldAffine(node: DraftNode, byId: Map<string, DraftNode>, depth = 0): Affine {
  const local = localAffine(node)
  const parent = node.parentId ? byId.get(node.parentId) : undefined
  if (!parent || depth > 8) return local
  const p = worldAffine(parent, byId, depth + 1)
  const t = mulVec(p.m, local.t)
  return { m: mulMat(p.m, local.m), t: { x: t.x + p.t.x, y: t.y + p.t.y, z: t.z + p.t.z } }
}

function applyAffine(a: Affine, v: Vec3): Vec3 {
  const p = mulVec(a.m, v)
  return { x: p.x + a.t.x, y: p.y + a.t.y, z: p.z + a.t.z }
}

// ---- footprints ----

/** Half extents of a primitive in its own frame, same table as director-cli evaluate.mjs primitiveWorldBox. */
function primitiveHalf(node: DraftNode): Vec3 | null {
  if (node.type !== 'primitive') return null
  const p = (node.primitive?.parameters ?? {}) as Record<string, unknown>
  switch (node.primitive?.kind) {
    case 'BoxGeometry':
      return { x: num(p.width, 0) / 2, y: num(p.height, 0) / 2, z: num(p.depth, 0) / 2 }
    case 'SphereGeometry': {
      const r = num(p.radius, 0)
      return { x: r, y: r, z: r }
    }
    case 'CylinderGeometry': {
      const r = Math.max(num(p.radiusTop, 0), num(p.radiusBottom, 0))
      return { x: r, y: num(p.height, 0) / 2, z: r }
    }
    case 'ConeGeometry': {
      const r = num(p.radius, 0)
      return { x: r, y: num(p.height, 0) / 2, z: r }
    }
    default:
      return null
  }
}

function corners(a: Affine, h: Vec3): Vec3[] {
  const out: Vec3[] = []
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    out.push(applyAffine(a, { x: sx * h.x, y: sy * h.y, z: sz * h.z }))
  }
  return out
}

function unitXZ(v: XZ): XZ | null {
  const len = Math.hypot(v.x, v.z)
  return len > EPS ? { x: v.x / len, z: v.z / len } : null
}

/** OBB axes from a world transform: local +Z projected to the ground (local +X if +Z is vertical). */
function axesOf(a: Affine): { axisX: XZ; axisZ: XZ } {
  const z = unitXZ({ x: a.m[2], z: a.m[8] })
  if (z) return { axisZ: z, axisX: { x: z.z, z: -z.x } }
  const x = unitXZ({ x: a.m[0], z: a.m[6] })
  if (x) return { axisX: x, axisZ: { x: -x.z, z: x.x } }
  return { axisX: { x: 1, z: 0 }, axisZ: { x: 0, z: 1 } }
}

function footprintFrom(nodeId: string, pts: Vec3[], axisX: XZ, axisZ: XZ, source: Footprint['source']): Footprint {
  let uMin = Infinity
  let uMax = -Infinity
  let vMin = Infinity
  let vMax = -Infinity
  let yMin = Infinity
  let yMax = -Infinity
  for (const p of pts) {
    const u = p.x * axisX.x + p.z * axisX.z
    const v = p.x * axisZ.x + p.z * axisZ.z
    uMin = Math.min(uMin, u)
    uMax = Math.max(uMax, u)
    vMin = Math.min(vMin, v)
    vMax = Math.max(vMax, v)
    yMin = Math.min(yMin, p.y)
    yMax = Math.max(yMax, p.y)
  }
  const uMid = (uMin + uMax) / 2
  const vMid = (vMin + vMax) / 2
  return {
    nodeId,
    center: { x: axisX.x * uMid + axisZ.x * vMid, z: axisX.z * uMid + axisZ.z * vMid },
    axisX,
    axisZ,
    halfX: (uMax - uMin) / 2,
    halfZ: (vMax - vMin) / 2,
    yMin,
    yMax,
    source,
  }
}

function validBounds(b: NodeBounds | undefined): b is NodeBounds {
  if (!b?.min || !b?.max) return false
  return [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].every((v) => typeof v === 'number' && Number.isFinite(v))
}

const NO_FOOTPRINT = new Set(['character', 'camera', 'path'])

/**
 * Static footprints keyed by node id: each primitive (world space), each node that parents primitives
 * (union of its children, OBB in the parent's frame) and each node with measured `bounds` (axis-aligned).
 */
export function nodeFootprints(doc: DirectorDocument, opts?: { bounds?: Record<string, NodeBounds> }): Map<string, Footprint> {
  const nodes = doc?.content?.nodes ?? []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const out = new Map<string, Footprint>()
  const childCorners = new Map<string, Vec3[]>()
  for (const node of nodes) {
    const half = primitiveHalf(node)
    if (!half) continue
    const a = worldAffine(node, byId)
    const pts = corners(a, half)
    const { axisX, axisZ } = axesOf(a)
    out.set(node.id, footprintFrom(node.id, pts, axisX, axisZ, 'primitive'))
    if (node.parentId && byId.has(node.parentId)) {
      const list = childCorners.get(node.parentId) ?? []
      list.push(...pts)
      childCorners.set(node.parentId, list)
    }
  }
  for (const [groupId, pts] of childCorners) {
    const group = byId.get(groupId)
    if (!group || NO_FOOTPRINT.has(group.type)) continue
    const { axisX, axisZ } = axesOf(worldAffine(group, byId))
    out.set(groupId, footprintFrom(groupId, pts, axisX, axisZ, 'group'))
  }
  for (const [nodeId, b] of Object.entries(opts?.bounds ?? {})) {
    const node = byId.get(nodeId)
    if (!node || NO_FOOTPRINT.has(node.type) || !validBounds(b)) continue
    const pts = [b.min, b.max]
    out.set(nodeId, footprintFrom(nodeId, pts, { x: 1, z: 0 }, { x: 0, z: 1 }, 'bounds'))
  }
  return out
}

/** Distance from the footprint centre to its edge along the unit direction `dir`. */
export function footprintExit(fp: Footprint, dir: XZ): number {
  const dx = Math.abs(dir.x * fp.axisX.x + dir.z * fp.axisX.z)
  const dz = Math.abs(dir.x * fp.axisZ.x + dir.z * fp.axisZ.z)
  const tx = dx > EPS ? fp.halfX / dx : Infinity
  const tz = dz > EPS ? fp.halfZ / dz : Infinity
  const t = Math.min(tx, tz)
  return Number.isFinite(t) ? t : 0
}

export function pointInFootprint(fp: Footprint, p: XZ, inflate: number): boolean {
  const rx = p.x - fp.center.x
  const rz = p.z - fp.center.z
  const u = rx * fp.axisX.x + rz * fp.axisX.z
  const v = rx * fp.axisZ.x + rz * fp.axisZ.z
  return Math.abs(u) <= fp.halfX + inflate && Math.abs(v) <= fp.halfZ + inflate
}

// ---- camera ----

export interface CameraView {
  position: Vec3
  forward: Vec3
  right: Vec3
  up: Vec3
  /** vertical field of view, degrees */
  fovDeg: number
  aspect: number
}

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z
const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x })
const scale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s })
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z })

function unit(v: Vec3): Vec3 | null {
  const len = Math.hypot(v.x, v.y, v.z)
  return len > EPS ? scale(v, 1 / len) : null
}

const DEFAULT_FOV = 50

/**
 * Camera basis from a snapshot slot, like applySnapshot: lookAt with world up unless `useEuler`;
 * a lookAt camera keeps its roll (rotation.z) as director-cli evaluate.mjs frustumFor does.
 */
export function cameraView(
  xf: { position: Vec3; rotation: Vec3; lookAt?: Vec3; fov?: number; useEuler?: boolean },
  aspect: number,
): CameraView {
  const position = { x: xf.position.x, y: xf.position.y, z: xf.position.z }
  const fovDeg = num(xf.fov, DEFAULT_FOV)
  const look = !xf.useEuler && xf.lookAt ? unit(sub(xf.lookAt, position)) : null
  if (look) {
    const right = unit(cross(look, { x: 0, y: 1, z: 0 })) ?? { x: 1, y: 0, z: 0 }
    const up = cross(right, look)
    const roll = num(xf.rotation?.z, 0) * D2R
    if (roll === 0) return { position, forward: look, right, up, fovDeg, aspect }
    const c = Math.cos(roll)
    const s = Math.sin(roll)
    return {
      position,
      forward: look,
      right: add(scale(right, c), scale(up, s)),
      up: add(scale(right, -s), scale(up, c)),
      fovDeg,
      aspect,
    }
  }
  const m = eulerMatrix(xf.rotation)
  return {
    position,
    forward: mulVec(m, { x: 0, y: 0, z: -1 }),
    right: mulVec(m, { x: 1, y: 0, z: 0 }),
    up: mulVec(m, { x: 0, y: 1, z: 0 }),
    fovDeg,
    aspect,
  }
}

const NEAR = 0.05

/** Point inside the view frustum (vertical fov, horizontal = vertical x aspect; no far plane). */
export function inFrame(view: CameraView, p: Vec3): boolean {
  const d = sub(p, view.position)
  const depth = dot(d, view.forward)
  if (depth <= NEAR) return false
  const t = Math.tan((view.fovDeg * D2R) / 2)
  return Math.abs(dot(d, view.up) / depth) <= t && Math.abs(dot(d, view.right) / depth) <= t * view.aspect
}

/** NDC of a point (x right, y up, +-1 = frame edge; same basis as inFrame); null when depth <= NEAR. */
export function projectToView(view: CameraView, p: Vec3): { x: number; y: number; depth: number } | null {
  const d = sub(p, view.position)
  const depth = dot(d, view.forward)
  if (depth <= NEAR) return null
  const t = Math.tan((view.fovDeg * D2R) / 2)
  return { x: dot(d, view.right) / (depth * t * view.aspect), y: dot(d, view.up) / (depth * t), depth }
}

// ---- segment tests ----

/** Clip the parameter range [t0, t1] to lo <= o + t d <= hi; null when empty. */
function slab(o: number, d: number, lo: number, hi: number, range: [number, number]): [number, number] | null {
  if (Math.abs(d) < 1e-12) return o < lo || o > hi ? null : range
  let a = (lo - o) / d
  let b = (hi - o) / d
  if (a > b) [a, b] = [b, a]
  const t0 = Math.max(range[0], a)
  const t1 = Math.min(range[1], b)
  return t0 <= t1 ? [t0, t1] : null
}

/** The segment from `from` hits the box (footprint OBB x Y range) strictly before reaching `to`. */
export function rayHitsFootprint(from: Vec3, to: Vec3, fp: Footprint): boolean {
  const ox = from.x - fp.center.x
  const oz = from.z - fp.center.z
  const dx = to.x - from.x
  const dz = to.z - from.z
  let range: [number, number] | null = [0, SEGMENT_END]
  range = slab(ox * fp.axisX.x + oz * fp.axisX.z, dx * fp.axisX.x + dz * fp.axisX.z, -fp.halfX, fp.halfX, range)
  if (!range) return false
  range = slab(ox * fp.axisZ.x + oz * fp.axisZ.z, dx * fp.axisZ.x + dz * fp.axisZ.z, -fp.halfZ, fp.halfZ, range)
  if (!range) return false
  return slab(from.y, to.y - from.y, fp.yMin, fp.yMax, range) !== null
}

/** The segment from `from` hits a vertical cylinder (centre c, radius, yMin..yMax) strictly before `to`. */
export function rayHitsCylinder(from: Vec3, to: Vec3, c: XZ, radius: number, yMin: number, yMax: number): boolean {
  const ox = from.x - c.x
  const oz = from.z - c.z
  const dx = to.x - from.x
  const dz = to.z - from.z
  const a = dx * dx + dz * dz
  const b = ox * dx + oz * dz
  const cc = ox * ox + oz * oz - radius * radius
  let range: [number, number] = [0, SEGMENT_END]
  if (a < 1e-12) {
    if (cc > 0) return false
  } else {
    const disc = b * b - a * cc
    if (disc < 0) return false
    const root = Math.sqrt(disc)
    const t0 = Math.max(range[0], (-b - root) / a)
    const t1 = Math.min(range[1], (-b + root) / a)
    if (t0 > t1) return false
    range = [t0, t1]
  }
  return slab(from.y, to.y - from.y, yMin, yMax, range) !== null
}
