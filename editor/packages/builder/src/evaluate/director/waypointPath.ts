// Topview Director: waypoint path motion plan (D-01, D-02, D-04, D-10, D-11, D-12). Pure math, zero three.
// Curve = centripetal Catmull-Rom through [character position, w1..wn]; per leg a trapezoid speed profile
// with smoothstep ramps at stops. Never throws: bad data -> null plan.
import type { DraftNode, WaypointFacing, WaypointPathClip } from '../../contract/types'
import {
  catmullRomKnotU,
  catmullRomLength,
  catmullRomPointAt,
  catmullRomTangentAt,
  type SampledPoint,
} from '../path/catmullRom'

export const WAYPOINT_EASE_SECONDS = 0.5
/** Used by 02-06 facing blends. */
export const WAYPOINT_TURN_SECONDS = 0.5

export interface WaypointKnot {
  x: number
  z: number
  arrive: number
  depart: number
  /** Normalised arc-length parameter of this knot on the curve. */
  u: number
  /** Arc length from the start to this knot. */
  s: number
  stop: boolean
  facing?: WaypointFacing
}

/** from/to = knot indexes; v = cruise speed (units per frame). */
export interface WaypointLeg {
  from: number
  to: number
  T: number
  L: number
  rIn: number
  rOut: number
  v: number
}

export interface WaypointPlan {
  clipId: string
  nodeId: string
  y: number
  fps: number
  points: { position: { x: number; y: number; z: number } }[]
  total: number
  knots: WaypointKnot[]
  legs: WaypointLeg[]
  easeFrames: number
  turnFrames: number
  startFacing?: WaypointFacing
}

export type WaypointPhase = 'before' | 'moving' | 'stopped' | 'after'

/** knot: 'before' 0, 'moving' the leg's start knot, 'stopped' / 'after' the knot held. leg: index into legs, -1 when not moving. */
export interface WaypointSample {
  x: number
  z: number
  travelYaw: number
  phase: WaypointPhase
  knot: number
  leg: number
}

const DEGENERATE = 1e-9
const RAD2DEG = 180 / Math.PI

/** rotation.y convention: 0 faces +Z, 90 faces +X. */
export function yawOf(dx: number, dz: number): number {
  return Math.atan2(dx, dz) * RAD2DEG
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

export function buildWaypointPlan(node: DraftNode, clip: WaypointPathClip, fps: number): WaypointPlan | null {
  const pos = node?.transform?.position
  const wps = clip?.waypoints
  if (!pos || !Array.isArray(wps) || wps.length === 0) return null
  if (!finite(fps) || fps <= 0 || !finite(clip.frameStart)) return null
  if (!finite(pos.x) || !finite(pos.y) || !finite(pos.z)) return null

  const knots: WaypointKnot[] = [
    { x: pos.x, z: pos.z, arrive: clip.frameStart, depart: clip.frameStart, u: 0, s: 0, stop: true },
  ]
  for (let i = 0; i < wps.length; i++) {
    const w = wps[i]
    if (!w) return null
    const wait = w.wait ?? 0
    if (!finite(w.x) || !finite(w.z) || !finite(w.frame) || !finite(wait) || wait < 0) return null
    const prev = knots[knots.length - 1]
    if (w.frame <= prev.depart) return null
    const knot: WaypointKnot = {
      x: w.x,
      z: w.z,
      arrive: w.frame,
      depart: w.frame + wait,
      u: 0,
      s: 0,
      stop: wait > 0 || i === wps.length - 1,
    }
    if (w.facing) knot.facing = w.facing
    knots.push(knot)
  }

  const y = pos.y
  const points = knots.map((k) => ({ position: { x: k.x, y, z: k.z } }))
  const total = catmullRomLength(points, false)
  const u = catmullRomKnotU(points, false)
  for (let k = 0; k < knots.length; k++) {
    knots[k].u = u[k]
    knots[k].s = u[k] * total
  }

  const easeFrames = Math.max(1, Math.round(WAYPOINT_EASE_SECONDS * fps))
  const turnFrames = Math.max(1, Math.round(WAYPOINT_TURN_SECONDS * fps))
  const legs: WaypointLeg[] = []
  for (let k = 1; k < knots.length; k++) {
    const a = knots[k - 1]
    const b = knots[k]
    const T = b.arrive - a.depart
    const L = Math.max(0, b.s - a.s)
    const rIn = a.stop ? Math.min(easeFrames, T / 2) : 0
    const rOut = b.stop ? Math.min(easeFrames, T / 2) : 0
    const v = L / (T - (rIn + rOut) / 2)
    legs.push({ from: k - 1, to: k, T, L, rIn, rOut, v })
  }

  const plan: WaypointPlan = {
    clipId: clip.id,
    nodeId: node.id,
    y,
    fps,
    points,
    total,
    knots,
    legs,
    easeFrames,
    turnFrames,
  }
  if (clip.startFacing) plan.startFacing = clip.startFacing
  return plan
}

const MEMO_LIMIT = 256
const memo = new Map<string, WaypointPlan | null>()

/** Memoised by content, so the same points array (catmullRom arc-length cache key) is reused every frame. */
export function waypointPlanFor(node: DraftNode, clip: WaypointPathClip, fps: number): WaypointPlan | null {
  const key = JSON.stringify([clip, node?.transform?.position, fps])
  const hit = memo.get(key)
  if (hit !== undefined) return hit
  if (memo.size >= MEMO_LIMIT) memo.clear()
  const plan = buildWaypointPlan(node, clip, fps)
  memo.set(key, plan)
  return plan
}

/** ∫ smoothstep: F(1) = 1/2. */
const F = (u: number): number => u * u * u - (u * u * u * u) / 2

function legDistance(leg: WaypointLeg, tau: number): number {
  const { T, L, rIn, rOut, v } = leg
  if (tau <= 0) return 0
  if (tau >= T) return L
  if (rIn > 0 && tau < rIn) return v * rIn * F(tau / rIn)
  if (rOut > 0 && tau > T - rOut) return L - v * rOut * F((T - tau) / rOut)
  return (v * rIn) / 2 + v * (tau - rIn)
}

function legDegenerate(plan: WaypointPlan, leg: WaypointLeg): boolean {
  if (plan.total < DEGENERATE || leg.L < DEGENERATE) return true
  const a = plan.knots[leg.from]
  const b = plan.knots[leg.to]
  return Math.hypot(b.x - a.x, b.z - a.z) < DEGENERATE
}

const _tan: SampledPoint = { x: 0, y: 0, z: 0 }
const _pt: SampledPoint = { x: 0, y: 0, z: 0 }

function tangentYaw(plan: WaypointPlan, u: number): number | null {
  if (plan.total < DEGENERATE) return null
  catmullRomTangentAt(plan.points, false, u, _tan)
  if (_tan.x * _tan.x + _tan.z * _tan.z < 1e-18) return null
  return yawOf(_tan.x, _tan.z)
}

/** Yaw at the end of the last non-degenerate leg up to legIndex (inclusive), else 0. */
function fallbackYaw(plan: WaypointPlan, legIndex: number): number {
  for (let i = Math.min(legIndex, plan.legs.length - 1); i >= 0; i--) {
    const leg = plan.legs[i]
    if (legDegenerate(plan, leg)) continue
    const yaw = tangentYaw(plan, plan.knots[leg.to].u)
    if (yaw !== null) return yaw
  }
  return 0
}

/** Yaw while holding at knot k: tangent at its u (arrival direction). */
function knotYaw(plan: WaypointPlan, k: number): number {
  const legIndex = k - 1
  if (legIndex >= 0 && !legDegenerate(plan, plan.legs[legIndex])) {
    const yaw = tangentYaw(plan, plan.knots[k].u)
    if (yaw !== null) return yaw
  }
  if (k === 0) {
    const first = plan.legs[0]
    if (first && !legDegenerate(plan, first)) return tangentYaw(plan, 0) ?? 0
    return 0
  }
  return fallbackYaw(plan, legIndex)
}

function hold(plan: WaypointPlan, k: number, phase: WaypointPhase, out: WaypointSample): void {
  const knot = plan.knots[k]
  out.x = knot.x
  out.z = knot.z
  out.travelYaw = knotYaw(plan, k)
  out.phase = phase
  out.knot = k
  out.leg = -1
}

export function sampleWaypointPlan(plan: WaypointPlan, frame: number, out: WaypointSample): void {
  const knots = plan.knots
  const last = knots.length - 1
  const f = Number.isFinite(frame) ? frame : frame > 0 ? Infinity : -Infinity
  if (!(f >= knots[0].depart)) {
    hold(plan, 0, 'before', out)
    return
  }
  if (f >= knots[last].arrive) {
    hold(plan, last, 'after', out)
    return
  }
  for (let k = 1; k < last; k++) {
    const knot = knots[k]
    if (knot.stop && f >= knot.arrive && f <= knot.depart) {
      hold(plan, k, 'stopped', out)
      return
    }
  }
  for (let i = 0; i < plan.legs.length; i++) {
    const leg = plan.legs[i]
    if (f >= knots[leg.to].arrive) continue
    const a = knots[leg.from]
    out.phase = 'moving'
    out.knot = leg.from
    out.leg = i
    if (legDegenerate(plan, leg)) {
      out.x = a.x
      out.z = a.z
      out.travelYaw = fallbackYaw(plan, i - 1)
      return
    }
    const u = Math.min(1, Math.max(0, (a.s + legDistance(leg, f - a.depart)) / plan.total))
    catmullRomPointAt(plan.points, false, u, _pt)
    out.x = _pt.x
    out.z = _pt.z
    out.travelYaw = tangentYaw(plan, u) ?? fallbackYaw(plan, i - 1)
    return
  }
  hold(plan, last, 'after', out)
}
