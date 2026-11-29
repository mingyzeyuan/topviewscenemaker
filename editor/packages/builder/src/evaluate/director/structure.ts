// Topview Director: one structural check for director writes (D-06, RESEARCH Pattern 4). Aggregates script,
// waypoint and cut validators plus timeline out-of-range checks; writes refuse only errors that are NEW
// (a scene edited in Studio may already carry errors that the edit did not cause). Pure; never throws.
import type { DirectorDocument } from '../../contract/types'
import { validateDirectorCuts } from './cuts'
import type { DirectorIssue } from './issues'
import { validateScriptClips } from './script'
import { validateWaypointPaths } from './waypointValidate'

function outOfRange(doc: DirectorDocument): DirectorIssue[] {
  const tl = doc?.content?.timeline
  const tlStart = tl?.frameStart
  const tlEnd = tl?.frameEnd
  if (!Number.isFinite(tlStart) || !Number.isFinite(tlEnd)) return []
  const outside = (f: number) => f < tlStart || f > tlEnd
  const issues: DirectorIssue[] = []

  for (const clip of tl.animation?.scriptClips ?? []) {
    if (!clip || typeof clip !== 'object') continue
    const { frameStart, frameEnd } = clip
    // Invalid ranges are already SCRIPT_RANGE_INVALID.
    if (!Number.isInteger(frameStart) || !Number.isInteger(frameEnd) || frameEnd < frameStart) continue
    if (outside(frameStart) || outside(frameEnd)) {
      issues.push({
        code: 'SCRIPT_OUT_OF_RANGE',
        severity: 'error',
        clipId: clip.id,
        nodeId: clip.target?.nodeId,
        frameStart,
        frameEnd,
        message: `script segment ${clip.id} [${frameStart}, ${frameEnd}] leaves the timeline [${tlStart}, ${tlEnd}]`,
      })
    }
  }

  for (const clip of tl.animation?.waypointPathClips ?? []) {
    if (!clip || typeof clip !== 'object') continue
    const frames: number[] = []
    if (Number.isFinite(clip.frameStart)) frames.push(clip.frameStart)
    for (const w of Array.isArray(clip.waypoints) ? clip.waypoints : []) {
      if (!w || !Number.isFinite(w.frame)) continue
      frames.push(w.frame)
      if (typeof w.wait === 'number' && Number.isFinite(w.wait)) frames.push(w.frame + w.wait)
    }
    if (frames.length === 0 || !frames.some(outside)) continue
    const lo = Math.min(...frames)
    const hi = Math.max(...frames)
    issues.push({
      code: 'PATH_OUT_OF_RANGE',
      severity: 'error',
      clipId: clip.id,
      nodeId: clip.target?.nodeId,
      frameStart: lo,
      frameEnd: hi,
      message: `path ${clip.id} spans frames [${lo}, ${hi}] (incl. waits) but the timeline is [${tlStart}, ${tlEnd}]`,
    })
  }
  return issues
}

/** Errors and warnings of script, waypoint and active-sequence cut validators plus out-of-range checks. */
export function validateDirectorStructure(doc: DirectorDocument): DirectorIssue[] {
  return [...validateScriptClips(doc), ...validateWaypointPaths(doc), ...validateDirectorCuts(doc), ...outOfRange(doc)]
}

export function issueKey(issue: DirectorIssue): string {
  return [issue.code, issue.clipId, issue.otherClipId ?? '', issue.waypointId ?? '', issue.nodeId ?? ''].join('|')
}

/** Error issues in `after` whose key does not appear in `before`. */
export function newStructuralErrors(before: DirectorDocument, after: DirectorDocument): DirectorIssue[] {
  const known = new Set(validateDirectorStructure(before).map(issueKey))
  return validateDirectorStructure(after).filter((i) => i.severity === 'error' && !known.has(issueKey(i)))
}
