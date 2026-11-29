// Topview Director: whole-scene lint (CHK-01, PATH-06, AGNT-02, D-06/D-07/D-09/D-15). Structural errors and
// warnings (validateDirectorStructure) plus problems over time, each with a message and a fix hint, in one
// machine-readable report. Every frame frameStart..frameEnd is evaluated once; consecutive bad frames merge into
// one issue with a closed frame range and prompt seconds. ok = no errors. Never throws: if the scene cannot be
// evaluated (e.g. malformed fcurves), the over-time checks are left out of coverage.checks. Phase 3.1 adds the
// camera checks (cameraChecks.ts: moves over time, placement, compiled-move state) after the Phase 3 ones. Phase 5
// adds CHARACTER_COLORS_CLOSE (identity colours, D-09) to the 'structure' check, so coverage.checks is unchanged.
import type { DirectorDocument, Vec3 } from '../../../contract/types'
import { promptSeconds } from '../../frameRange'
import { safeFps } from '../../timecode'
import { createSubjectSampler } from '../camera/body'
import type { SubjectSampler } from '../camera/body'
import { COLOR_CLOSE_DELTA_E, characterColors, deltaE2000 } from '../colors'
import type { DeletedRef } from '../edits'
import { nodeFootprints } from '../geometry'
import type { NodeBounds } from '../geometry'
import type { DirectorIssue } from '../issues'
import { validateDirectorStructure } from '../structure'
import { cameraMoveIssues, cameraPlacementIssues } from './cameraChecks'
import type { CameraLintContext } from './cameraChecks'
import { describeDirectorIssue } from './describe'
import { collisionIssues, obstacleIssues, speedIssues } from './pathChecks'
import { obstaclesOf, sampleScene } from './samples'
import { axisIssues, visibilityIssues } from './shotChecks'

export interface DirectorLintIssue extends DirectorIssue {
  message: string
  hint: string
  seconds?: { start: number; end: number }
}

export interface DirectorLintResult {
  ok: boolean
  errorCount: number
  warningCount: number
  issues: DirectorLintIssue[]
  coverage: { checks: string[]; unmeasured: string[]; sampledFrames: number; frameStart: number; frameEnd: number }
}

/** Same shape director-cli evaluate.mjs accepts: frame -> nodeId -> bounds. Lint reads frame '0' (static props). */
export interface LintOptions {
  nodeBounds?: Record<string, Record<string, { min: Vec3; max: Vec3 }>>
  /** Python store tombstones: a move clip the user deleted in Studio reads as 'deleted-in-studio', not 'missing' */
  deleted?: DeletedRef[]
}

/** Check names reported in coverage.checks, in run order. */
export const LINT_CHECKS = [
  'structure',
  'leg-speed',
  'path-through-obstacle',
  'character-collision',
  'speaker-visible',
  'axis-180',
  'camera-move',
  'camera-placement',
] as const

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

/**
 * Two characters whose resolved identity colours are closer than ΔE2000 15: one warning per pair, on the later
 * character in node order (value = ΔE rounded to 0.1).
 */
function colorIssues(doc: DirectorDocument): DirectorIssue[] {
  const colors = [...characterColors(doc).values()]
  const out: DirectorIssue[] = []
  for (let j = 1; j < colors.length; j++) {
    for (let i = 0; i < j; i++) {
      const e = deltaE2000(colors[i].hex, colors[j].hex)
      if (e >= COLOR_CLOSE_DELTA_E) continue
      out.push({
        code: 'CHARACTER_COLORS_CLOSE',
        severity: 'warning',
        clipId: colors[j].nodeId,
        nodeId: colors[j].nodeId,
        otherNodeId: colors[i].nodeId,
        value: Math.round(e * 10) / 10,
        detail: `${colors[j].name} ${colors[j].hex} / ${colors[i].name} ${colors[i].hex}`,
      })
    }
  }
  return out
}

function finish(raw: DirectorIssue, fps: number): DirectorLintIssue {
  const text = describeDirectorIssue(raw, fps)
  const issue: DirectorLintIssue = { ...raw, message: raw.message || text.message, hint: raw.hint || text.hint }
  if (finite(raw.frameStart)) {
    issue.seconds = promptSeconds({ frameStart: raw.frameStart, frameEnd: finite(raw.frameEnd) ? raw.frameEnd : raw.frameStart }, fps)
  }
  return issue
}

function order(a: DirectorLintIssue, b: DirectorLintIssue): number {
  const fa = finite(a.frameStart) ? a.frameStart : -1
  const fb = finite(b.frameStart) ? b.frameStart : -1
  if (fa !== fb) return fa - fb
  if (a.code !== b.code) return a.code < b.code ? -1 : 1
  const ca = a.clipId ?? ''
  const cb = b.clipId ?? ''
  return ca < cb ? -1 : ca > cb ? 1 : 0
}

export function lintDirectorScene(doc: DirectorDocument, fcurves: unknown, opts: LintOptions = {}): DirectorLintResult {
  const tl = doc?.content?.timeline
  const fps = finite(tl?.fps) && tl.fps > 0 ? safeFps(tl.fps) : 24
  const frameStart = finite(tl?.frameStart) ? Math.ceil(tl.frameStart) : 0
  const frameEnd = finite(tl?.frameEnd) ? Math.floor(tl.frameEnd) : frameStart - 1
  const raw: DirectorIssue[] = []
  const checks: string[] = []
  const unmeasured: string[] = []
  let sampledFrames = 0

  const run = (name: string, fn: () => DirectorIssue[]): void => {
    try {
      raw.push(...fn())
      checks.push(name)
    } catch {
      // A check that cannot run is reported by its absence from coverage.checks.
    }
  }

  if (doc?.content && Array.isArray(doc.content.nodes)) {
    run('structure', () => [...validateDirectorStructure(doc), ...colorIssues(doc)])
    run('leg-speed', () => speedIssues(doc, fps))
    try {
      const ground = doc.content.environment?.display?.groundHeight ?? 0
      const bounds = (opts.nodeBounds?.['0'] ?? {}) as Record<string, NodeBounds>
      const footprints = nodeFootprints(doc, { bounds })
      for (const node of doc.content.nodes) {
        if (node?.type === 'prop' && !footprints.has(node.id)) unmeasured.push(node.id)
      }
      const obstacles = obstaclesOf(doc, footprints)
      const samples = sampleScene(doc, fcurves, frameStart, frameEnd)
      sampledFrames = Math.max(0, frameEnd - frameStart + 1)
      run('path-through-obstacle', () => obstacleIssues(doc, samples, obstacles, finite(ground) ? ground : 0))
      run('character-collision', () => collisionIssues(doc, samples))
      run('speaker-visible', () => visibilityIssues(doc, samples, obstacles))
      run('axis-180', () => axisIssues(doc, samples, fps))
      let sampler: SubjectSampler | null = null
      const camera: CameraLintContext = {
        fps,
        obstacles,
        sampler: () => {
          if (!sampler) sampler = createSubjectSampler(doc, fcurves, { bounds })
          return sampler
        },
        deleted: opts.deleted,
        unmeasured,
      }
      run('camera-move', () => cameraMoveIssues(doc, fcurves, samples, camera))
      run('camera-placement', () => cameraPlacementIssues(doc, fcurves, samples, camera))
    } catch {
      sampledFrames = 0
    }
  }

  const issues = raw.map((i) => finish(i, fps)).sort(order)
  const errorCount = issues.filter((i) => i.severity === 'error').length
  return {
    ok: errorCount === 0,
    errorCount,
    warningCount: issues.length - errorCount,
    issues,
    coverage: { checks, unmeasured: unmeasured.sort(), sampledFrames, frameStart, frameEnd },
  }
}
