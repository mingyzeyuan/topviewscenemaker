// Topview Director: relative targets (PATH-07, D-10/D-11/D-12/D-17). "1 m in front of 掌柜", "to the door",
// "the side of the table facing 掌柜" resolve to absolute ground x,z at a frame; callers store the result as
// plain waypoints (Phase 2 data model unchanged). Characters are posed by the evaluated scene at the frame
// (a walking target is resolved where it is then) and measured centre-to-centre; props with a footprint are
// judged at their static pose and measured from the footprint edge; other nodes from their origin.
// Never throws on bad input: every failure is a TargetError.
import type { DirectorDocument, DraftNode, WaypointFacing } from '../../contract/types'
import { FCurveSet } from '../curves/FCurveSet'
import { createFrameSnapshot, prepareFrameSnapshot } from '../FrameSnapshot'
import { evaluateFrame } from '../evaluateFrame'
import { sceneFromDocument } from '../sceneFromDocument'
import { footprintExit, forwardOf, nodeFootprints } from './geometry'
import type { Footprint, XZ } from './geometry'
import { findNode, refLabel } from './nodes'
import type { NodeLookup, NodeRef } from './nodes'
import { yawOf } from './waypointPath'

export type Relation = 'at' | 'to' | 'front' | 'behind' | 'left' | 'right' | 'side-facing'
export type FrontAxis = '+x' | '-x' | '+z' | '-z'

export interface TargetSpec {
  relation: Relation
  of: NodeRef
  /** metres; default 1.0 (front/behind/left/right/side-facing, `to` a character), 0.5 for `to` a prop edge */
  distance?: number
  /** required for side-facing */
  toward?: NodeRef
  /** props only: which local axis is the front (default local +Z) */
  frontAxis?: FrontAxis
  /** alias of `distance` for `to` */
  clearance?: number
}

export interface ResolvedTarget {
  x: number
  z: number
  relation: Relation
  targetNodeId: string
  targetName?: string
  targetType: string
  targetAt: { x: number; z: number; yaw: number }
  frame: number
  distance: number
  distanceFrom: 'centre' | 'edge' | 'origin'
  frontBasis?: 'facing' | 'local+z' | FrontAxis
  towardNodeId?: string
}

export type TargetError = {
  ok: false
  code: 'DIRECTOR_TARGET_NOT_FOUND' | 'DIRECTOR_TARGET_AMBIGUOUS' | 'DIRECTOR_EDIT_INVALID'
  message: string
  details?: unknown
}

export type TargetResult = { ok: true; value: ResolvedTarget } | TargetError

export interface TargetPose {
  x: number
  y: number
  z: number
  yaw: number
}

export interface TargetContext {
  doc: DirectorDocument
  poseAt(nodeId: string, frame: number): TargetPose | null
  footprints: Map<string, Footprint>
}

export type FacingSpec = NodeRef | { yaw: number } | { x: number; z: number }

export type FacingResult = { ok: true; value: WaypointFacing; targetNodeId?: string } | TargetError

const RELATIONS: readonly Relation[] = ['at', 'to', 'front', 'behind', 'left', 'right', 'side-facing']
const FRONT_AXES: readonly FrontAxis[] = ['+x', '-x', '+z', '-z']
const DEFAULT_DISTANCE = 1
const DEFAULT_PROP_CLEARANCE = 0.5
const EPS = 1e-9

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * Evaluates the scene lazily, once per frame (poses cached by frame). `fcurves` is the raw compact-v1
 * fcurves JSON or null; a malformed fcurves file throws here (FCurveSet.parse), like `evaluate`.
 */
export function createTargetContext(doc: DirectorDocument, fcurves: unknown): TargetContext {
  const scene = sceneFromDocument(doc, fcurves ? { fcurves: FCurveSet.parse(fcurves) } : undefined)
  const snap = createFrameSnapshot()
  prepareFrameSnapshot(snap, scene.nodes.map((n) => n.id))
  const cache = new Map<number, Map<string, TargetPose>>()
  const posesAt = (frame: number): Map<string, TargetPose> => {
    const hit = cache.get(frame)
    if (hit) return hit
    evaluateFrame(scene, frame, snap)
    const poses = new Map<string, TargetPose>()
    for (const [id, xf] of snap.transforms) {
      poses.set(id, { x: xf.position.x, y: xf.position.y, z: xf.position.z, yaw: xf.rotation.y })
    }
    cache.set(frame, poses)
    return poses
  }
  return {
    doc,
    poseAt: (nodeId, frame) => (finite(frame) ? posesAt(frame).get(nodeId) ?? null : null),
    footprints: nodeFootprints(doc),
  }
}

function invalid(message: string, details?: unknown): TargetError {
  return details === undefined
    ? { ok: false, code: 'DIRECTOR_EDIT_INVALID', message }
    : { ok: false, code: 'DIRECTOR_EDIT_INVALID', message, details }
}

function lookupError(hit: Extract<NodeLookup, { ok: false }>): TargetError {
  return { ok: false, code: hit.code, message: hit.message, details: { ref: hit.ref, candidates: hit.candidates } }
}

interface Anchor {
  node: DraftNode
  centre: XZ
  yaw: number
  /** world XZ of the node's front: a character's facing, a prop's local +Z */
  forward: XZ
  fp: Footprint | null
  isCharacter: boolean
}

function anchorOf(ctx: TargetContext, node: DraftNode, frame: number): Anchor {
  const pose = ctx.poseAt(node.id, frame)
  const tr = node.transform
  const x = pose?.x ?? (finite(tr?.position?.x) ? tr.position.x : 0)
  const z = pose?.z ?? (finite(tr?.position?.z) ? tr.position.z : 0)
  const yaw = pose?.yaw ?? (finite(tr?.rotation?.y) ? tr.rotation.y : 0)
  if (node.type === 'character') {
    return { node, centre: { x, z }, yaw, forward: forwardOf(yaw), fp: null, isCharacter: true }
  }
  const fp = ctx.footprints.get(node.id) ?? null
  if (fp && fp.source !== 'bounds') {
    // primitives and groups: static OBB, its local +Z is the front
    return { node, centre: fp.center, yaw: yawOf(fp.axisZ.x, fp.axisZ.z), forward: fp.axisZ, fp, isCharacter: false }
  }
  // measured bounds are axis-aligned, so the front comes from the node's own yaw
  return { node, centre: fp ? fp.center : { x, z }, yaw, forward: forwardOf(yaw), fp, isCharacter: false }
}

function frontDir(a: Anchor, axis: FrontAxis | undefined): XZ {
  const f = a.forward
  switch (axis) {
    case '-z':
      return { x: -f.x, z: -f.z }
    case '+x':
      return { x: f.z, z: -f.x }
    case '-x':
      return { x: -f.z, z: f.x }
    default:
      return f
  }
}

const rightOfDir = (f: XZ): XZ => ({ x: -f.z, z: f.x })
const neg = (v: XZ): XZ => ({ x: -v.x, z: -v.z })

function unitXZ(x: number, z: number): XZ | null {
  const len = Math.hypot(x, z)
  return len > EPS ? { x: x / len, z: z / len } : null
}

/** Resolve a relative target to ground x,z at `frame`. `from` = the walker's previous position, `self` = its id. */
export function resolveTarget(ctx: TargetContext, spec: TargetSpec, frame: number, from?: XZ, self?: string): TargetResult {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return invalid('target must be an object like {"relation": "front", "of": "<name or id>", "distance": 1}')
  }
  const relation = spec.relation
  if (!RELATIONS.includes(relation)) {
    return invalid(`unknown relation ${JSON.stringify(relation)}; use one of ${RELATIONS.join(', ')}`)
  }
  if (!finite(frame)) return invalid(`target frame must be a finite number, got ${JSON.stringify(frame)}`)
  for (const key of ['distance', 'clearance'] as const) {
    const v = spec[key]
    if (v !== undefined && (!finite(v) || v < 0)) {
      return invalid(`${key} must be a finite number of metres >= 0, got ${JSON.stringify(v)}`)
    }
  }
  if (spec.frontAxis !== undefined && !FRONT_AXES.includes(spec.frontAxis)) {
    return invalid(`frontAxis must be one of ${FRONT_AXES.join(', ')}, got ${JSON.stringify(spec.frontAxis)}`)
  }
  const hit = findNode(ctx.doc, spec.of)
  if (!hit.ok) return lookupError(hit)
  const node = hit.node
  if (self !== undefined && node.id === self) {
    return invalid(`${refLabel(spec.of)} is the walking character itself; pick another target`)
  }
  const a = anchorOf(ctx, node, frame)
  if (a.isCharacter && spec.frontAxis !== undefined) {
    return invalid(`frontAxis applies to props only; a character's front is the way it faces (${node.id})`)
  }

  const exit = (dir: XZ): number => (a.fp ? footprintExit(a.fp, dir) : 0)
  const basis: ResolvedTarget['frontBasis'] = a.isCharacter ? 'facing' : spec.frontAxis ?? 'local+z'
  const distanceFrom: ResolvedTarget['distanceFrom'] = a.isCharacter ? 'centre' : a.fp ? 'edge' : 'origin'
  const base = {
    relation,
    targetNodeId: node.id,
    targetType: node.type,
    targetAt: { x: a.centre.x, z: a.centre.z, yaw: a.yaw },
    frame,
    ...(typeof node.name === 'string' && node.name !== '' ? { targetName: node.name } : {}),
  }
  const place = (dir: XZ, d: number, extra: Partial<ResolvedTarget>): TargetResult => {
    const reach = exit(dir) + d
    return {
      ok: true,
      value: { ...base, x: a.centre.x + dir.x * reach, z: a.centre.z + dir.z * reach, distance: d, distanceFrom, ...extra },
    }
  }

  switch (relation) {
    case 'at':
      return {
        ok: true,
        value: { ...base, x: a.centre.x, z: a.centre.z, distance: 0, distanceFrom: a.isCharacter || a.fp ? 'centre' : 'origin' },
      }
    case 'front':
    case 'behind':
    case 'left':
    case 'right': {
      const f = frontDir(a, spec.frontAxis)
      const dir = relation === 'front' ? f : relation === 'behind' ? neg(f) : relation === 'right' ? rightOfDir(f) : neg(rightOfDir(f))
      return place(dir, spec.distance ?? DEFAULT_DISTANCE, { frontBasis: basis })
    }
    case 'to': {
      const d = spec.distance ?? spec.clearance ?? (a.fp && !a.isCharacter ? DEFAULT_PROP_CLEARANCE : DEFAULT_DISTANCE)
      const fromDir = from && finite(from.x) && finite(from.z) ? unitXZ(from.x - a.centre.x, from.z - a.centre.z) : null
      if (fromDir) return place(fromDir, d, {})
      // no usable previous position: approach from the target's front
      return place(frontDir(a, spec.frontAxis), d, { frontBasis: basis })
    }
    case 'side-facing': {
      if (spec.toward === undefined || spec.toward === null) {
        return invalid('side-facing needs "toward": the node the chosen side faces')
      }
      const other = findNode(ctx.doc, spec.toward)
      if (!other.ok) return lookupError(other)
      if (other.node.id === node.id) return invalid(`side-facing: "toward" must be a different node than ${node.id}`)
      const t = anchorOf(ctx, other.node, frame)
      const dir = unitXZ(t.centre.x - a.centre.x, t.centre.z - a.centre.z)
      if (!dir) return invalid(`side-facing: ${other.node.id} stands at the centre of ${node.id} at frame ${frame}`)
      return place(dir, spec.distance ?? DEFAULT_DISTANCE, { towardNodeId: other.node.id })
    }
  }
}

/** Stop facing: a node ref (tracked every frame), `{yaw}` (angle) or a point `{x, z}` (angle from `at`). */
export function resolveFacing(ctx: TargetContext, facing: unknown, at: XZ, self?: string): FacingResult {
  if (facing && typeof facing === 'object' && !Array.isArray(facing)) {
    const f = facing as Record<string, unknown>
    if ('yaw' in f) {
      if (!finite(f.yaw)) return invalid(`facing yaw must be a finite number of degrees, got ${JSON.stringify(f.yaw)}`)
      return { ok: true, value: { kind: 'angle', yaw: f.yaw } }
    }
    if ('x' in f || 'z' in f) {
      if (!finite(f.x) || !finite(f.z) || !finite(at?.x) || !finite(at?.z)) {
        return invalid(`facing point needs finite x and z, got ${JSON.stringify(facing)}`)
      }
      const dx = f.x - at.x
      const dz = f.z - at.z
      if (Math.hypot(dx, dz) <= EPS) return invalid('facing point is the stop position itself; give another point or a yaw')
      return { ok: true, value: { kind: 'angle', yaw: yawOf(dx, dz) } }
    }
  }
  const hit = findNode(ctx.doc, facing)
  if (!hit.ok) return lookupError(hit)
  if (self !== undefined && hit.node.id === self) return invalid(`a character cannot face itself (${hit.node.id})`)
  return { ok: true, value: { kind: 'node', nodeId: hit.node.id }, targetNodeId: hit.node.id }
}
