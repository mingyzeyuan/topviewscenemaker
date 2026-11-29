// Topview Director: waypoint path validator (D-01, D-04, D-06, D-11, D-12, D-15). Pure, report-only, never throws.
// Structural / ordering checks do not need a plan, so they report even when buildWaypointPlan rejects the clip;
// zero-length legs and speed ratios read the plan's legs when it builds.
import type { DirectorDocument, DraftNode, WaypointFacing, WaypointPathClip } from '../../contract/types'
import type { DirectorIssue } from './issues'
import { buildWaypointPlan } from './waypointPath'

/** Max/min cruise speed ratio of the two legs at a pass-through waypoint above which we warn (D-15). */
export const WAYPOINT_SPEED_RATIO_WARN = 1.25

const GROUND_TOLERANCE = 1e-3
const DEGENERATE = 1e-9

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

function facingTargetMissing(f: WaypointFacing | undefined, nodes: Map<string, DraftNode>): string | null {
  if (!f || f.kind !== 'node') return null
  return nodes.has(f.nodeId) ? null : f.nodeId
}

export function validateWaypointPaths(doc: DirectorDocument): DirectorIssue[] {
  const clips = doc?.content?.timeline?.animation?.waypointPathClips
  if (!Array.isArray(clips) || clips.length === 0) return []
  const nodes = new Map<string, DraftNode>()
  for (const node of doc.content.nodes ?? []) if (node?.id) nodes.set(node.id, node)
  const groundHeight = doc.content.environment?.display?.groundHeight ?? 0
  const fps = doc.content.timeline?.fps

  const issues: DirectorIssue[] = []
  const firstClipFor = new Map<string, string>()
  for (const clip of clips as (WaypointPathClip | null | undefined)[]) {
    if (!clip || typeof clip !== 'object') continue
    const clipId = clip.id
    const nodeId = clip.target?.nodeId
    const target = typeof nodeId === 'string' ? nodes.get(nodeId) : undefined
    const character = target?.type === 'character' ? target : null
    if (!target) issues.push({ code: 'PATH_TARGET_MISSING', severity: 'error', clipId, nodeId })
    else if (!character) issues.push({ code: 'PATH_TARGET_NOT_CHARACTER', severity: 'error', clipId, nodeId })
    else {
      const first = firstClipFor.get(character.id)
      if (first !== undefined) {
        issues.push({ code: 'PATH_DUPLICATE_FOR_CHARACTER', severity: 'error', clipId, nodeId, otherClipId: first })
      } else firstClipFor.set(character.id, clipId)
    }

    const wps = clip.waypoints
    if (!Array.isArray(wps) || wps.length === 0) {
      issues.push({ code: 'PATH_EMPTY', severity: 'error', clipId, nodeId })
      continue
    }

    const last = wps[wps.length - 1]
    if (clip.frameEnd !== last?.frame) {
      issues.push({
        code: 'PATH_RANGE_MISMATCH',
        severity: 'error',
        clipId,
        nodeId,
        detail: `frameEnd ${clip.frameEnd} != last waypoint frame ${last?.frame}`,
      })
    }

    const y = character?.transform?.position?.y
    if (character && finite(y) && finite(groundHeight) && Math.abs(y - groundHeight) > GROUND_TOLERANCE) {
      issues.push({
        code: 'PATH_CHARACTER_OFF_GROUND',
        severity: 'warning',
        clipId,
        nodeId,
        detail: `character y ${y} != ground height ${groundHeight}`,
      })
    }

    const startMissing = facingTargetMissing(clip.startFacing, nodes)
    if (startMissing !== null) {
      issues.push({
        code: 'WAYPOINT_FACING_TARGET_MISSING',
        severity: 'warning',
        clipId,
        nodeId: startMissing,
        detail: 'startFacing',
      })
    }

    let prevDepart = clip.frameStart
    for (let i = 0; i < wps.length; i++) {
      const w = wps[i]
      if (!w || typeof w !== 'object') continue
      const waypointId = w.id
      if (!finite(w.frame) || !finite(prevDepart) || w.frame <= prevDepart) {
        issues.push({
          code: 'WAYPOINT_FRAMES_NOT_INCREASING',
          severity: 'error',
          clipId,
          waypointId,
          detail: `frame ${w.frame} must be after ${i === 0 ? 'frameStart' : 'previous departure'} ${prevDepart}`,
        })
      }
      prevDepart = (finite(w.frame) ? w.frame : prevDepart) + (finite(w.wait) ? w.wait : 0)
      const missing = facingTargetMissing(w.facing, nodes)
      if (missing !== null) {
        issues.push({ code: 'WAYPOINT_FACING_TARGET_MISSING', severity: 'warning', clipId, nodeId: missing, waypointId })
      }
      const isStop = (finite(w.wait) && w.wait > 0) || i === wps.length - 1
      if (w.facing && !isStop) {
        issues.push({ code: 'WAYPOINT_FACING_ON_PASS_THROUGH', severity: 'warning', clipId, waypointId })
      }
    }

    const plan = character && finite(fps) ? buildWaypointPlan(character, clip, fps) : null
    if (!plan) continue
    for (const leg of plan.legs) {
      const a = plan.knots[leg.from]
      const b = plan.knots[leg.to]
      if (leg.L < DEGENERATE || Math.hypot(b.x - a.x, b.z - a.z) < DEGENERATE) {
        issues.push({ code: 'WAYPOINT_ZERO_LENGTH_LEG', severity: 'warning', clipId, waypointId: wps[leg.to - 1].id })
      }
    }
    for (let k = 1; k < plan.knots.length - 1; k++) {
      if (plan.knots[k].stop) continue
      const vIn = plan.legs[k - 1].v
      const vOut = plan.legs[k].v
      if (!finite(vIn) || !finite(vOut) || vIn < DEGENERATE || vOut < DEGENERATE) continue
      const ratio = Math.max(vIn, vOut) / Math.min(vIn, vOut)
      if (ratio > WAYPOINT_SPEED_RATIO_WARN) {
        issues.push({ code: 'PATH_LEG_SPEED_RATIO', severity: 'warning', clipId, waypointId: wps[k - 1].id, ratio })
      }
    }
  }
  return issues
}
