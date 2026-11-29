// Topview Director: environment plate planning for export (D-15 part 1, RESEARCH-ADDENDUM Q3). Per cut, which
// frames of the cut camera become grey plates (the empty set, characters hidden, rendered in 04-21), deduplicated per
// camera pose, plus the anchor plate (the wide master view, used as the single environment image by `--plates anchor`); styling
// happens outside the tool (D-24). Pure; camera poses come from the same
// sampleScene / viewAt evaluation the shot list uses.
// - Frame rule 'auto': turn = angle between the first and last view directions; lateral = sideways travel (the part
//   of p1 - p0 off the first view axis; a dolly along the view does not count); zoom is ignored (same background,
//   cropped). turn < 10 deg and lateral < 0.5 m -> 1 plate (first frame); turn < 30 deg and lateral < 2 m -> 2 (first,
//   last); otherwise 3 (first, floor((s + e) / 2), last). 'first' -> the first frame of every cut; 'none' -> none.
// - Dedupe per camera: a candidate within 1 cm, 0.5 deg and 0.1 deg fov of an earlier plate of the same camera joins
//   that plate (its cutIds grow); the plate keeps the first occurrence's frame, role and id.
// - Ids: plate_<cameraNodeId>_f<frame>, file-safe like review ids; a case-insensitive clash gets the plate index.
// - Anchor: the plate at the first frame of the static cut (turn < 10 deg and total travel < 0.5 m) with the widest
//   horizontal fov, ties to the earlier cut; no static cut -> the same over every cut; no plates -> null.
// - 'anchor' (D-20, 04-23): only the anchor plate (chosen as under 'auto'), serving every cut: the one environment
//   picture of every segment.
import type { DirectorDocument } from '../../../contract/types'
import type { CameraView } from '../geometry'
import { sampleScene } from '../lint/samples'
import { liveCuts, viewAt } from '../lint/shotChecks'
import type { Shot } from './shotList'

export type PlateRule = 'auto' | 'first' | 'none' | 'anchor'
export const PLATE_RULES: readonly PlateRule[] = ['auto', 'first', 'none', 'anchor']

export type PlateRole = 'first' | 'middle' | 'last'

export interface PlatePlan {
  id: string
  cameraNodeId: string
  frame: number
  role: PlateRole
  cutIds: string[]
}

export interface PlatesResult {
  plates: PlatePlan[]
  anchor: string | null
  /** cutId -> its plate ids in frame order of that cut (a deduplicated plate appears under every cut it serves) */
  byCut: Record<string, string[]>
}

export const PLATE_TURN_ONE_DEG = 10
export const PLATE_TURN_TWO_DEG = 30
export const PLATE_LATERAL_ONE_M = 0.5
export const PLATE_LATERAL_TWO_M = 2
const DEDUPE_POSITION_M = 0.01
const DEDUPE_DIRECTION_DEG = 0.5
const DEDUPE_FOV_DEG = 0.1

const DEG = 180 / Math.PI

interface Pose {
  view: CameraView
  hfovDeg: number
}

function angleDeg(a: CameraView['forward'], b: CameraView['forward']): number {
  const la = Math.hypot(a.x, a.y, a.z)
  const lb = Math.hypot(b.x, b.y, b.z)
  if (!(la > 0 && lb > 0)) return 0
  const c = (a.x * b.x + a.y * b.y + a.z * b.z) / (la * lb)
  return Math.acos(Math.min(1, Math.max(-1, c))) * DEG
}

function horizontalFov(view: CameraView): number {
  return 2 * Math.atan(Math.tan(view.fovDeg / 2 / DEG) * view.aspect) * DEG
}

/** Turn, sideways travel and total travel of a camera between two poses (RESEARCH-ADDENDUM Q3). */
export function cameraTravel(a: CameraView, b: CameraView): { turnDeg: number; lateral: number; travel: number } {
  const d = { x: b.position.x - a.position.x, y: b.position.y - a.position.y, z: b.position.z - a.position.z }
  const lf = Math.hypot(a.forward.x, a.forward.y, a.forward.z) || 1
  const f = { x: a.forward.x / lf, y: a.forward.y / lf, z: a.forward.z / lf }
  const along = d.x * f.x + d.y * f.y + d.z * f.z
  const lateral = Math.hypot(d.x - along * f.x, d.y - along * f.y, d.z - along * f.z)
  return { turnDeg: angleDeg(a.forward, b.forward), lateral, travel: Math.hypot(d.x, d.y, d.z) }
}

function samePose(a: Pose, b: Pose): boolean {
  const p = a.view.position
  const q = b.view.position
  return (
    Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) <= DEDUPE_POSITION_M &&
    angleDeg(a.view.forward, b.view.forward) <= DEDUPE_DIRECTION_DEG &&
    Math.abs(a.view.fovDeg - b.view.fovDeg) <= DEDUPE_FOV_DEG
  )
}

/** The plate frames of one cut under `rule` (auto: the turn / lateral table). */
export function cutPlateFrames(s: number, e: number, a: CameraView, b: CameraView, rule: 'auto' | 'first'): { frame: number; role: PlateRole }[] {
  if (rule === 'first' || e === s) return [{ frame: s, role: 'first' }]
  const { turnDeg, lateral } = cameraTravel(a, b)
  if (turnDeg < PLATE_TURN_ONE_DEG && lateral < PLATE_LATERAL_ONE_M) return [{ frame: s, role: 'first' }]
  if (turnDeg < PLATE_TURN_TWO_DEG && lateral < PLATE_LATERAL_TWO_M) return [{ frame: s, role: 'first' }, { frame: e, role: 'last' }]
  const mid = Math.floor((s + e) / 2)
  const out: { frame: number; role: PlateRole }[] = [{ frame: s, role: 'first' }]
  if (mid !== s && mid !== e) out.push({ frame: mid, role: 'middle' })
  out.push({ frame: e, role: 'last' })
  return out
}

function plateStem(cameraNodeId: string, frame: number): string {
  return `plate_${cameraNodeId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100)}_f${frame}`
}

export function planPlates(doc: DirectorDocument, fcurves: unknown, shots: Shot[], rule: PlateRule): PlatesResult {
  const byCut: Record<string, string[]> = {}
  if (rule === 'none' || shots.length === 0) return { plates: [], anchor: null, byCut }
  if (rule === 'anchor') {
    const auto = planPlates(doc, fcurves, shots, 'auto')
    const plate = auto.plates.find((p) => p.id === auto.anchor)
    if (!plate) return { plates: [], anchor: null, byCut }
    const cutIds = shots.map((s) => s.cutId)
    for (const id of cutIds) byCut[id] = [plate.id]
    return { plates: [{ ...plate, cutIds }], anchor: plate.id, byCut }
  }
  const live = new Map((liveCuts(doc)?.cuts ?? []).map((lc) => [lc.cut.id, lc]))
  const first = Math.min(...shots.map((s) => s.source.frameStart))
  const last = Math.max(...shots.map((s) => s.source.frameEnd))
  const samples = sampleScene(doc, fcurves, first, last)

  const plates: PlatePlan[] = []
  const poses: Pose[] = []
  const used = new Set<string>()
  const anchorCandidates: { plateId: string; hfov: number; static: boolean }[] = []
  for (const shot of shots) {
    const lc = live.get(shot.cutId)
    const { frameStart: s, frameEnd: e } = shot.source
    const a = lc ? viewAt(lc, samples, s) : null
    const b = lc ? viewAt(lc, samples, e) : null
    const ids: string[] = []
    byCut[shot.cutId] = ids
    if (!lc || !a || !b) continue
    for (const { frame, role } of cutPlateFrames(s, e, a, b, rule)) {
      const view = viewAt(lc, samples, frame)!
      const pose: Pose = { view, hfovDeg: horizontalFov(view) }
      const at = plates.findIndex((p, i) => p.cameraNodeId === shot.cameraNodeId && samePose(poses[i], pose))
      if (at >= 0) {
        const plate = plates[at]
        if (!plate.cutIds.includes(shot.cutId)) plate.cutIds.push(shot.cutId)
        if (!ids.includes(plate.id)) ids.push(plate.id)
        continue
      }
      let id = plateStem(shot.cameraNodeId, frame)
      if (used.has(id.toLowerCase())) id = `${id}-${plates.length}`
      used.add(id.toLowerCase())
      plates.push({ id, cameraNodeId: shot.cameraNodeId, frame, role, cutIds: [shot.cutId] })
      poses.push(pose)
      ids.push(id)
    }
    const travel = cameraTravel(a, b)
    anchorCandidates.push({
      plateId: ids[0],
      hfov: horizontalFov(a),
      static: travel.turnDeg < PLATE_TURN_ONE_DEG && travel.travel < PLATE_LATERAL_ONE_M,
    })
  }
  const pool = anchorCandidates.some((c) => c.static) ? anchorCandidates.filter((c) => c.static) : anchorCandidates
  let anchor: string | null = null
  let widest = -Infinity
  for (const c of pool) {
    if (c.hfov > widest + 1e-9) {
      widest = c.hfov
      anchor = c.plateId
    }
  }
  return { plates, anchor, byCut }
}
