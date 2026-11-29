// Topview Director: waypoint facing (D-05, D-06). Pure yaw math, zero three.
// Moving = travel direction; at a stop the character turns smoothly (smoothstep over TURN frames) from its
// arrival direction to the stop facing, holds it, and blends back into the travel direction when it leaves.
import type { WaypointFacing } from '../../contract/types'
import { sampleWaypointPlan, yawOf, type WaypointPlan, type WaypointSample } from './waypointPath'

export type FacingTransforms = ReadonlyMap<string, { position: { x: number; z: number } }>

const COINCIDENT = 1e-6

/** Degrees to (-180, 180]. */
export function normalizeYaw(deg: number): number {
  const r = (((deg + 180) % 360) + 360) % 360 - 180
  return r === -180 ? 180 : r
}

/** Shortest-arc interpolation between two yaws (degrees); result normalised. */
export function lerpYaw(a: number, b: number, w: number): number {
  return normalizeYaw(a + normalizeYaw(b - a) * w)
}

export function smoothstep01(t: number): number {
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t
  return c * c * (3 - 2 * c)
}

/** 'angle' -> its yaw; 'node' -> yaw toward that node's evaluated position, null if missing or coincident. */
export function resolveFacingYaw(
  f: WaypointFacing | undefined,
  x: number,
  z: number,
  transforms: FacingTransforms,
): number | null {
  if (!f) return null
  if (f.kind === 'angle') return Number.isFinite(f.yaw) ? f.yaw : null
  if (f.kind !== 'node') return null
  const target = transforms.get(f.nodeId)
  if (!target) return null
  const dx = target.position.x - x
  const dz = target.position.z - z
  if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.hypot(dx, dz) < COINCIDENT) return null
  return yawOf(dx, dz)
}

const _knotSample: WaypointSample = { x: 0, z: 0, travelYaw: 0, phase: 'before', knot: 0, leg: -1 }

/**
 * Yaw for a sampled path character on `frame`, or null to leave the evaluated rotation alone.
 * baseYaw = rotation.y from the earlier steps (static + fcurves / user keys), used when leaving W0 without startFacing.
 * Known approximation: evaluation is stateless, so the departure blend after a tracked ('node') stop starts from
 * the yaw toward the target's position on the current frame, not where it stood when the character left.
 */
export function facingYawAt(
  plan: WaypointPlan,
  sample: WaypointSample,
  frame: number,
  baseYaw: number,
  transforms: FacingTransforms,
): number | null {
  const turn = Math.max(1, plan.turnFrames)
  const knots = plan.knots
  if (sample.phase === 'before') return resolveFacingYaw(plan.startFacing, sample.x, sample.z, transforms)

  if (sample.phase === 'moving') {
    const leg = plan.legs[sample.leg]
    if (!leg) return sample.travelYaw
    const j = leg.from
    const from = knots[j]
    if (!from.stop) return sample.travelYaw
    const w = smoothstep01((frame - from.depart) / Math.max(1, Math.min(turn, leg.T)))
    if (w >= 1) return sample.travelYaw
    let fromYaw: number
    if (j === 0) {
      fromYaw = resolveFacingYaw(plan.startFacing, from.x, from.z, transforms) ?? baseYaw
    } else {
      const facing = resolveFacingYaw(from.facing, from.x, from.z, transforms)
      if (facing !== null) fromYaw = facing
      else {
        sampleWaypointPlan(plan, from.depart, _knotSample)
        fromYaw = _knotSample.travelYaw
      }
    }
    return lerpYaw(fromYaw, sample.travelYaw, w)
  }

  // 'stopped' at an intermediate stop or 'after' at the last knot
  const knot = knots[sample.knot]
  if (!knot) return sample.travelYaw
  const arrivalYaw = sample.travelYaw
  const target = resolveFacingYaw(knot.facing, sample.x, sample.z, transforms) ?? arrivalYaw
  const dur = sample.phase === 'stopped' ? Math.max(1, Math.min(turn, knot.depart - knot.arrive)) : turn
  return lerpYaw(arrivalYaw, target, smoothstep01((frame - knot.arrive) / dur))
}
