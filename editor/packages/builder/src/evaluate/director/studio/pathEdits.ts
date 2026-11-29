// Topview Director: viewport / lane waypoint gestures as director edits (D-03, PATH-05). Each gesture is one `path`
// edit built from the stored clip with explicit waypoint ids and exact `${n}f` times, so an insert never renumbers
// and a stop facing never gets lost (Pitfall 3); removing the last waypoint is `path-clear`. Applying
// `storedToSpec(clip)` leaves the clip unchanged. New waypoints without a time get the CLI's walking speed. Pure.
// 05-24 (D-13, D-14): the departure time on the lane (setDeparture), "Add 1 s wait" (addWaitSeconds) and the start
// handle's staged document (placeStart: the character's placed position, which is the path start).
import type { DirectorDocument, WaypointFacing, WaypointPathClip } from '../../../contract/types'
import { patchNodeTransformInPlace } from '../../studioIntents'
import type { PathSpec, WaypointSpec } from '../edits'
import type { FacingSpec } from '../targets'
import { buildWaypointPlan, sampleWaypointPlan, type WaypointSample } from '../waypointPath'

export type PathEdit = { op: 'path' } & PathSpec & { waypoints: WaypointSpec[] }
export interface PathClearEdit {
  op: 'path-clear'
  character: { node: string }
}

const f = (frame: number) => `${Math.round(frame)}f`

function facingSpec(facing: WaypointFacing): FacingSpec {
  return facing.kind === 'node' ? { node: facing.nodeId } : { yaw: facing.yaw }
}

function waypointSpec(w: WaypointPathClip['waypoints'][number]): WaypointSpec {
  const spec: WaypointSpec = { id: w.id, x: w.x, z: w.z, at: f(w.frame) }
  if ((w.wait ?? 0) > 0) spec.wait = f(w.wait as number)
  if (w.facing) spec.facing = facingSpec(w.facing)
  return spec
}

/** The `path` edit that rewrites `clip` exactly as stored (explicit ids, frame times, facings converted). */
export function storedToSpec(clip: WaypointPathClip): PathEdit {
  const edit: PathEdit = {
    op: 'path',
    id: clip.id,
    character: { node: clip.target.nodeId },
    start: f(clip.frameStart),
    waypoints: clip.waypoints.map(waypointSpec),
  }
  if (clip.startFacing) edit.startFacing = facingSpec(clip.startFacing)
  return edit
}

/** Lowest `w<k>` (k >= 1) no waypoint of the clip uses. */
function freeWaypointId(clip: WaypointPathClip | null): string {
  const used = new Set((clip?.waypoints ?? []).map((w) => w.id))
  let k = 1
  while (used.has(`w${k}`)) k++
  return `w${k}`
}

function withWaypoints(clip: WaypointPathClip, change: (list: WaypointSpec[], index: number) => void, waypointId: string): PathEdit {
  const edit = storedToSpec(clip)
  const index = clip.waypoints.findIndex((w) => w.id === waypointId)
  if (index >= 0) change(edit.waypoints, index)
  return edit
}

/** Departure frame of waypoint `index - 1` (the clip start for index 0). */
function previousDeparture(clip: WaypointPathClip, index: number): number {
  if (index === 0) return clip.frameStart
  const prev = clip.waypoints[index - 1]
  return prev.frame + (prev.wait ?? 0)
}

/** Move one waypoint on the ground; every time stays. */
export function moveWaypoint(clip: WaypointPathClip, waypointId: string, x: number, z: number): PathEdit {
  return withWaypoints(clip, (list, i) => {
    list[i] = { ...list[i], x, z }
  }, waypointId)
}

/**
 * Insert a waypoint after `clip.waypoints[afterIndex]` (-1 = between the start position and the first waypoint).
 * Its arrival is the frame at which the character currently passes closest to (x, z) on that leg, inside
 * (departure, next arrival); after the last waypoint it has no time (walking speed). Null when the leg has no free
 * frame or the path does not evaluate.
 */
export function insertWaypoint(
  clip: WaypointPathClip,
  afterIndex: number,
  x: number,
  z: number,
  doc: DirectorDocument,
  fps: number,
): PathEdit | null {
  const n = clip.waypoints.length
  if (!Number.isInteger(afterIndex) || afterIndex < -1 || afterIndex >= n) return null
  const id = freeWaypointId(clip)
  const edit = storedToSpec(clip)
  if (afterIndex === n - 1) {
    edit.waypoints.push({ id, x, z })
    return edit
  }
  const depart = previousDeparture(clip, afterIndex + 1)
  const arrive = clip.waypoints[afterIndex + 1].frame
  if (arrive - depart < 2) return null
  const node = doc.content.nodes.find((nd) => nd?.id === clip.target.nodeId)
  const plan = node ? buildWaypointPlan(node, clip, fps) : null
  if (!plan) return null
  const s: WaypointSample = { x: 0, z: 0, travelYaw: 0, phase: 'before', knot: 0, leg: -1 }
  let best = depart + 1
  let bestD = Infinity
  for (let frame = depart + 1; frame < arrive; frame++) {
    sampleWaypointPlan(plan, frame, s)
    const d = Math.hypot(s.x - x, s.z - z)
    if (d < bestD) {
      bestD = d
      best = frame
    }
  }
  edit.waypoints.splice(afterIndex + 1, 0, { id, x, z, at: f(best) })
  return edit
}

/** Append at walking speed (no time). `clip` null = a new path for `character` (node id). */
export function appendWaypoint(clip: WaypointPathClip | null, character: string, x: number, z: number): PathEdit {
  if (!clip) return { op: 'path', character: { node: character }, waypoints: [{ id: 'w1', x, z }] }
  const edit = storedToSpec(clip)
  edit.waypoints.push({ id: freeWaypointId(clip), x, z })
  return edit
}

/** New arrival frame, clamped to (previous departure, next arrival - own wait). */
export function retimeWaypoint(clip: WaypointPathClip, waypointId: string, frame: number): PathEdit {
  return withWaypoints(clip, (list, i) => {
    const lo = previousDeparture(clip, i) + 1
    const next = clip.waypoints[i + 1]
    const hi = next ? next.frame - (clip.waypoints[i].wait ?? 0) - 1 : Infinity
    const at = Math.max(lo, Math.min(hi, Math.round(frame)))
    list[i] = { ...list[i], at: f(at) }
  }, waypointId)
}

/** Hold frames after arrival (>= 0, clamped so the next arrival stays later); 0 removes the wait. */
export function setWaypointWait(clip: WaypointPathClip, waypointId: string, frames: number): PathEdit {
  return withWaypoints(clip, (list, i) => {
    const next = clip.waypoints[i + 1]
    const hi = next ? next.frame - clip.waypoints[i].frame - 1 : Infinity
    const wait = Math.max(0, Math.min(hi, Math.round(Number.isFinite(frames) ? frames : 0)))
    const spec = { ...list[i] }
    if (wait > 0) spec.wait = f(wait)
    else delete spec.wait
    list[i] = spec
  }, waypointId)
}

/** D-13: departure (clip.frameStart) at `frame`, clamped to [bounds.first, firstArrival - 1]; arrivals stay. */
export function setDeparture(clip: WaypointPathClip, frame: number, bounds: { first: number }): PathEdit {
  const edit = storedToSpec(clip)
  const hi = (clip.waypoints[0]?.frame ?? Infinity) - 1
  if (hi < bounds.first) return edit
  const at = Math.round(Number.isFinite(frame) ? frame : clip.frameStart)
  edit.start = f(Math.max(bounds.first, Math.min(hi, at)))
  return edit
}

/** D-14: wait + seconds*fps frames, through setWaypointWait's clamp. */
export function addWaitSeconds(clip: WaypointPathClip, waypointId: string, seconds: number, fps: number): PathEdit {
  const w = clip.waypoints.find((p) => p.id === waypointId)
  return setWaypointWait(clip, waypointId, (w?.wait ?? 0) + Math.round(seconds * fps))
}

/**
 * D-13: the staged document with the character's transform.position x/z set (y and rotation kept), or null when
 * the node is missing or not a character. The path starts at that position (waypointPath.ts), so this moves it.
 */
export function placeStart(doc: DirectorDocument, nodeId: string, x: number, z: number): DirectorDocument | null {
  const node = doc.content.nodes.find((n) => n?.id === nodeId)
  if (!node || node.type !== 'character' || !Number.isFinite(x) || !Number.isFinite(z)) return null
  const staged = structuredClone(doc)
  patchNodeTransformInPlace(staged, { type: 'patch-transform', nodeId, position: { x, z } })
  return staged
}

/** Stop facing at one waypoint (toward a node, or a yaw in degrees); null removes it (the walking direction stays). */
export function setWaypointFacing(clip: WaypointPathClip, waypointId: string, facing: WaypointFacing | null): PathEdit {
  return withWaypoints(clip, (list, i) => {
    const spec = { ...list[i] }
    if (facing) spec.facing = facingSpec(facing)
    else delete spec.facing
    list[i] = spec
  }, waypointId)
}

/** Remove one waypoint (the others keep ids and times); the last one clears the character's path. */
export function deleteWaypoint(clip: WaypointPathClip, waypointId: string): PathEdit | PathClearEdit {
  const rest = clip.waypoints.filter((w) => w.id !== waypointId)
  if (rest.length === 0) return { op: 'path-clear', character: { node: clip.target.nodeId } }
  return storedToSpec({ ...clip, waypoints: rest })
}

/** Nearest segment of a screen polyline within `tolPx` of `px`, with t in [0, 1] along it; null when none. */
export function hitPolyline(
  points2d: readonly { x: number; y: number }[],
  px: { x: number; y: number },
  tolPx = 8,
): { segment: number; t: number } | null {
  let best: { segment: number; t: number } | null = null
  let bestD = tolPx
  for (let i = 0; i + 1 < points2d.length; i++) {
    const a = points2d[i]
    const b = points2d[i + 1]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    if (len2 < 1e-12) continue
    const t = Math.max(0, Math.min(1, ((px.x - a.x) * dx + (px.y - a.y) * dy) / len2))
    const d = Math.hypot(a.x + t * dx - px.x, a.y + t * dy - px.y)
    if (d <= bestD) {
      bestD = d
      best = { segment: i, t }
    }
  }
  return best
}
