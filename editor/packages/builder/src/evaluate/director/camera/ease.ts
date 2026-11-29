// Topview Director: move easing and operator lag (D-03). A trapezoid velocity profile starts and stops every move
// at zero speed (same 0.5 s ramp feel as waypoint legs); a critically damped filter makes the camera trail a
// moving subject by about `lag` seconds. Both are closed form and deterministic (no clock, no randomness).
import type { Vec3 } from '../../../contract/types'

/** Ramp length of a move's ease in and out, seconds (capped at a third of the cut). */
export const MOVE_EASE_SECONDS = 0.5
/** Operator lag behind a moving subject, seconds (steady-state delay on a constant-speed walk). */
export const DEFAULT_LAG_SECONDS = 0.25

/**
 * Progress 0..1 at step k of n with linear ramps of `ramp` steps (capped at n / 3) at both ends: velocity rises
 * linearly, cruises, falls linearly; the area is 1, so u(0) = 0, u(n) = 1 and u(k) + u(n - k) = 1.
 */
export function easeTrapezoid(k: number, n: number, ramp: number): number {
  if (n <= 0) return 1
  const r = Math.max(0, Math.min(ramp, n / 3))
  const t = Math.min(Math.max(k, 0), n)
  const vmax = 1 / (n - r)
  if (t < r) return (0.5 * vmax * t * t) / r
  if (t > n - r) return 1 - (0.5 * vmax * (n - t) * (n - t)) / r
  return vmax * (t - r / 2)
}

/** One exact step of a critically damped spring toward a held target: returns [position, velocity]. */
export function dampStep(x: number, v: number, target: number, omega: number, dt: number): [number, number] {
  const e = x - target
  const k = Math.exp(-omega * dt)
  const j = (v + omega * e) * dt
  return [target + (e + j) * k, (v - omega * j) * k]
}

/**
 * Critically damped follow of a per-frame target series, per axis, omega = 2 / lag (the steady-state delay on a
 * constant-speed target is then exactly `lag` seconds). Starts at rest on targets[0]. Between frames the target
 * is taken as moving linearly (exact first-order-hold step: dampStep on the offset from the moving equilibrium),
 * so the delay does not depend on the frame rate. lag <= 0 returns a copy of the targets.
 */
export function dampSeries(targets: Vec3[], lagSeconds: number, fps: number): Vec3[] {
  if (!(lagSeconds > 0) || targets.length === 0) return targets.map((t) => ({ x: t.x, y: t.y, z: t.z }))
  const omega = 2 / lagSeconds
  const dt = 1 / fps
  const axes = ['x', 'y', 'z'] as const
  const pos = { x: targets[0].x, y: targets[0].y, z: targets[0].z }
  const vel = { x: 0, y: 0, z: 0 }
  const out: Vec3[] = [{ ...pos }]
  for (let i = 1; i < targets.length; i++) {
    for (const a of axes) {
      const t0 = targets[i - 1][a]
      const t1 = targets[i][a]
      const c = (t1 - t0) / dt
      const shift = (2 * c) / omega
      const [y, yv] = dampStep(pos[a] - t0 + shift, vel[a] - c, 0, omega, dt)
      pos[a] = y + t1 - shift
      vel[a] = yv + c
    }
    out.push({ ...pos })
  }
  return out
}
