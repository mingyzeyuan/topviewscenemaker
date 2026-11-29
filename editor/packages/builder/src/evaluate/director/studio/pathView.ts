// Topview Director: what the 3D view draws for waypoint paths (D-03, PATH-04). Per path clip: the floor polyline
// sampled from the same plan the evaluator plays (buildWaypointPlan + sampleWaypointPlan), the character's identity
// colour (characterColors) and one label per waypoint plus the departure. Seconds use the export prompt's rule: one
// decimal only when the rounded tenth is non-zero. `text` is the English form; the Studio builds the localized
// label from `seconds` / `waitSeconds`. Pure.
import type { DirectorDocument } from '../../../contract/types'
import { characterColors } from '../colors'
import { buildWaypointPlan, sampleWaypointPlan, type WaypointPlan, type WaypointSample } from '../waypointPath'

/** waypointId 'start' = the departure marker at the character's placed position. */
export interface WaypointLabel {
  clipId: string
  waypointId: string | 'start'
  x: number
  z: number
  /** arrival frame (the departure frame for 'start') */
  frame: number
  /** '6 s', '6 s · wait 2 s', 'depart 0 s' */
  text: string
  /** frame / fps rounded to 0.1 */
  seconds: number
  waitSeconds: number
}

export interface PathView {
  clipId: string
  nodeId: string
  color: string
  /** floor points [x, 0.02, z], no repeats while holding */
  points: [number, number, number][]
  /** legs[i] = leg of the segment points[i] -> points[i + 1]; leg k ends at waypoint k (insert after index k - 1) */
  legs: number[]
  labels: WaypointLabel[]
}

export const PATH_FLOOR_Y = 0.02

const tenths = (seconds: number) => Math.round(seconds * 10) / 10

/** '6', '11.5', '0': seconds with one decimal only when the rounded tenth is non-zero. */
export function secondsLabel(seconds: number): string {
  return String(tenths(seconds))
}

function sampleFrames(plan: WaypointPlan, step: number): number[] {
  const first = plan.knots[0].depart
  const last = plan.knots[plan.knots.length - 1].arrive
  const set = new Set<number>()
  for (let frame = first; frame < last; frame += step) set.add(frame)
  for (const k of plan.knots) {
    set.add(k.arrive)
    set.add(k.depart)
  }
  set.add(last)
  return [...set].filter((frame) => frame >= first && frame <= last).sort((a, b) => a - b)
}

function polyline(plan: WaypointPlan, step: number): { points: [number, number, number][]; legs: number[] } {
  const exact = new Map<number, number>()
  plan.knots.forEach((k, i) => {
    exact.set(k.arrive, i)
    exact.set(k.depart, i)
  })
  const s: WaypointSample = { x: 0, z: 0, travelYaw: 0, phase: 'before', knot: 0, leg: -1 }
  const points: [number, number, number][] = []
  const pointLegs: number[] = []
  for (const frame of sampleFrames(plan, step)) {
    let x: number
    let z: number
    let leg: number
    const k = exact.get(frame)
    if (k !== undefined) {
      x = plan.knots[k].x
      z = plan.knots[k].z
      leg = Math.max(0, k - 1)
    } else {
      sampleWaypointPlan(plan, frame, s)
      x = s.x
      z = s.z
      leg = s.leg >= 0 ? s.leg : Math.max(0, s.knot - 1)
    }
    const prev = points[points.length - 1]
    if (prev && prev[0] === x && prev[2] === z) continue
    points.push([x, PATH_FLOOR_Y, z])
    pointLegs.push(leg)
  }
  // a segment belongs to the leg of its end point (moving in it, or arriving at its knot)
  return { points, legs: pointLegs.slice(1) }
}

/** One view per evaluable waypoint path clip, in document order. `fcurves` is reserved (paths start from the node). */
export function pathViews(
  doc: DirectorDocument,
  fcurves: unknown,
  opts: { fps: number; stepFrames?: number },
): PathView[] {
  void fcurves
  const step = Math.max(1, Math.round(opts.stepFrames ?? 2))
  const colors = characterColors(doc)
  const views: PathView[] = []
  for (const clip of doc.content.timeline.animation.waypointPathClips ?? []) {
    const nodeId = clip?.target?.nodeId
    const node = doc.content.nodes.find((n) => n?.id === nodeId)
    const color = colors.get(nodeId)
    if (!node || !color) continue
    const plan = buildWaypointPlan(node, clip, opts.fps)
    if (!plan) continue
    const start = plan.knots[0]
    const labels: WaypointLabel[] = [{
      clipId: clip.id,
      waypointId: 'start',
      x: start.x,
      z: start.z,
      frame: start.depart,
      text: `depart ${secondsLabel(start.depart / opts.fps)} s`,
      seconds: tenths(start.depart / opts.fps),
      waitSeconds: 0,
    }]
    for (const w of clip.waypoints) {
      const seconds = tenths(w.frame / opts.fps)
      const waitSeconds = tenths((w.wait ?? 0) / opts.fps)
      const text = (w.wait ?? 0) > 0
        ? `${secondsLabel(seconds)} s · wait ${secondsLabel(waitSeconds)} s`
        : `${secondsLabel(seconds)} s`
      labels.push({ clipId: clip.id, waypointId: w.id, x: w.x, z: w.z, frame: w.frame, text, seconds, waitSeconds })
    }
    views.push({ clipId: clip.id, nodeId, color: color.hex, ...polyline(plan, step), labels })
  }
  return views
}
