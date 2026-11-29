// Topview Director: lint over time for walking characters (CHK-01, PATH-06, D-07, D-09): leg speed bands,
// path through a prop or wall, characters bumping. Thresholds (Claude's discretion, RESEARCH Pattern 10):
// - speed = average speed of the leg (curve length / leg time); warn above 2.5 m/s (quick run), stronger code
//   above 6 m/s. Average, not the eased cruise peak, so a path timed at the 1.4 m/s default walk never warns.
// - characters are vertical cylinders (radius 0.25 m, height 1.6 m x scale.y); an obstacle counts only when its
//   Y range overlaps the body band [ground + 0.1, ground + height] (skips rugs and overhead lamps).
// - two characters bump when their centres are closer than 0.5 m while at least one of them walks its path.
import type { DirectorDocument, DraftNode, WaypointPathClip } from '../../../contract/types'
import { CHARACTER_HEIGHT, CHARACTER_RADIUS, pointInFootprint } from '../geometry'
import type { DirectorIssue } from '../issues'
import { buildWaypointPlan } from '../waypointPath'
import type { LintSamples, Obstacle } from './samples'

export const SPEED_FAST_MPS = 2.5
export const SPEED_IMPLAUSIBLE_MPS = 6
/** 2 x CHARACTER_RADIUS, centre to centre */
export const COLLISION_DISTANCE = 0.5
/** Obstacles lower than this above the ground (rugs, floor slabs) are walked over. */
const STEP_OVER = 0.1

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)
const round2 = (v: number): number => Math.round(v * 100) / 100

export interface WalkingPath {
  clip: WaypointPathClip
  node: DraftNode
}

/** First path per existing character (duplicates and bad targets are structural errors already). */
export function walkingPaths(doc: DirectorDocument): WalkingPath[] {
  const clips = doc.content.timeline?.animation?.waypointPathClips
  if (!Array.isArray(clips)) return []
  const byId = new Map<string, DraftNode>((doc.content.nodes ?? []).map((n) => [n.id, n]))
  const seen = new Set<string>()
  const out: WalkingPath[] = []
  for (const clip of clips) {
    const node = clip && typeof clip === 'object' ? byId.get(clip.target?.nodeId) : undefined
    if (!node || node.type !== 'character' || seen.has(node.id)) continue
    if (!finite(clip.frameStart) || !finite(clip.frameEnd)) continue
    seen.add(node.id)
    out.push({ clip, node })
  }
  return out
}

/** Consecutive true flags -> closed frame runs (flags[k] is frame offset + k). */
export function frameRuns(flags: boolean[], offset: number): [number, number][] {
  const runs: [number, number][] = []
  let start = -1
  for (let k = 0; k <= flags.length; k++) {
    if (k < flags.length && flags[k]) {
      if (start < 0) start = k
    } else if (start >= 0) {
      runs.push([offset + start, offset + k - 1])
      start = -1
    }
  }
  return runs
}

export function speedIssues(doc: DirectorDocument, fps: number): DirectorIssue[] {
  const issues: DirectorIssue[] = []
  for (const { clip, node } of walkingPaths(doc)) {
    const plan = buildWaypointPlan(node, clip, fps)
    if (!plan) continue
    for (const leg of plan.legs) {
      if (!(leg.T > 0) || !finite(leg.L)) continue
      const mps = (leg.L / leg.T) * fps
      if (mps <= SPEED_FAST_MPS) continue
      issues.push({
        code: mps > SPEED_IMPLAUSIBLE_MPS ? 'PATH_LEG_SPEED_IMPLAUSIBLE' : 'PATH_LEG_SPEED_FAST',
        severity: 'warning',
        clipId: clip.id,
        nodeId: node.id,
        waypointId: clip.waypoints[leg.to - 1]?.id,
        frameStart: plan.knots[leg.from].depart,
        frameEnd: plan.knots[leg.to].arrive,
        value: round2(mps),
      })
    }
  }
  return issues
}

function clampRange(a: number, b: number, s: LintSamples): [number, number] | null {
  const lo = Math.max(Math.ceil(a), s.frameStart)
  const hi = Math.min(Math.floor(b), s.frameEnd)
  return lo <= hi ? [lo, hi] : null
}

export function obstacleIssues(
  doc: DirectorDocument,
  samples: LintSamples,
  obstacles: Obstacle[],
  ground: number,
): DirectorIssue[] {
  const issues: DirectorIssue[] = []
  for (const { clip, node } of walkingPaths(doc)) {
    const range = clampRange(clip.frameStart, clip.frameEnd, samples)
    if (!range) continue
    const mine = obstacles.filter((o) => !o.chain.has(node.id))
    const flags = new Map<string, boolean[]>()
    for (let f = range[0]; f <= range[1]; f++) {
      const p = samples.pose(node.id, f)
      if (!p) continue
      const top = ground + CHARACTER_HEIGHT * (finite(p.sy) ? p.sy : 1)
      for (const o of mine) {
        if (o.fp.yMax < ground + STEP_OVER || o.fp.yMin > top) continue
        if (!pointInFootprint(o.fp, p, CHARACTER_RADIUS)) continue
        let list = flags.get(o.reportId)
        if (!list) {
          list = new Array(range[1] - range[0] + 1).fill(false)
          flags.set(o.reportId, list)
        }
        list[f - range[0]] = true
      }
    }
    for (const [obstacleId, list] of flags) {
      for (const [frameStart, frameEnd] of frameRuns(list, range[0])) {
        issues.push({
          code: 'PATH_THROUGH_OBSTACLE',
          severity: 'warning',
          clipId: clip.id,
          nodeId: node.id,
          otherNodeId: obstacleId,
          frameStart,
          frameEnd,
        })
      }
    }
  }
  return issues
}

export function collisionIssues(doc: DirectorDocument, samples: LintSamples): DirectorIssue[] {
  const pathOf = new Map(walkingPaths(doc).map((w) => [w.node.id, w.clip]))
  const walking = (id: string, f: number): boolean => {
    const c = pathOf.get(id)
    return Boolean(c && f >= c.frameStart && f <= c.frameEnd)
  }
  const ids = samples.characterIds
  const issues: DirectorIssue[] = []
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i]
      const b = ids[j]
      if (!pathOf.has(a) && !pathOf.has(b)) continue
      let run: { start: number; mover: string; other: string; min: number } | null = null
      const close = (end: number) => {
        if (!run) return
        issues.push({
          code: 'CHARACTER_COLLISION',
          severity: 'warning',
          clipId: pathOf.get(run.mover)?.id ?? '',
          nodeId: run.mover,
          otherNodeId: run.other,
          frameStart: run.start,
          frameEnd: end,
          value: round2(run.min),
        })
        run = null
      }
      for (let f = samples.frameStart; f <= samples.frameEnd; f++) {
        const pa = samples.pose(a, f)
        const pb = samples.pose(b, f)
        const aWalks = walking(a, f)
        const d = pa && pb && (aWalks || walking(b, f)) ? Math.hypot(pa.x - pb.x, pa.z - pb.z) : Infinity
        if (d < COLLISION_DISTANCE) {
          if (!run) run = aWalks ? { start: f, mover: a, other: b, min: d } : { start: f, mover: b, other: a, min: d }
          else run.min = Math.min(run.min, d)
        } else close(f - 1)
      }
      close(samples.frameEnd)
    }
  }
  return issues
}
