// Topview Director: director cut list (SHOT-01/02/05, D-04..D-06). The cut list is the active editorial sequence
// read as one continuous take: array order = cut order, cut i+1 starts at cut i end + 1 (closed ranges).
// Stricter than upstream validateEditorial (montage model), which stays untouched. Shot notes live under
// cut.director.shot (zod editSequenceClipSchema is passthrough). Pure; never throws.
import type { DirectorDocument, DraftNode, EditSequence, EditSequenceClip } from '../../contract/types'
import type { MoveSpec } from './camera/moves'
import type { DirectorIssue } from './issues'

export const SHOT_SIZES = ['wide', 'full', 'medium', 'close', 'extreme-close'] as const
export const SHOT_MOVES = ['static', 'push-in', 'pull-out', 'pan', 'track', 'follow'] as const
export const SHOT_ANGLES = ['high', 'eye-level', 'low'] as const

export type ShotSize = (typeof SHOT_SIZES)[number]
export type ShotMove = (typeof SHOT_MOVES)[number]
export type ShotAngle = (typeof SHOT_ANGLES)[number]

export interface ShotNote {
  size?: ShotSize
  move?: ShotMove
  angle?: ShotAngle
  intent?: string
}

export interface DirectorTag {
  scriptId?: string
  written?: string
}

/** director.move = the move parameters (CAM-01), node refs resolved to ids; shot.move names the kind. */
export type DirectorCut = EditSequenceClip & { director?: DirectorTag & { shot?: ShotNote; move?: MoveSpec } }

export const DIRECTOR_CUTS_SEQUENCE_ID = 'director_cuts'

const SHOT_ENUMS: Record<'size' | 'move' | 'angle', readonly string[]> = {
  size: SHOT_SIZES,
  move: SHOT_MOVES,
  angle: SHOT_ANGLES,
}
const SHOT_FIELDS = ['size', 'move', 'angle', 'intent']

export function activeCutSequence(doc: DirectorDocument): EditSequence | null {
  const editorial = doc?.content?.editorial
  if (!editorial || !Array.isArray(editorial.sequences)) return null
  return editorial.sequences.find((s) => s?.id === editorial.activeSequenceId) ?? null
}

/** null = valid; otherwise a message naming the bad field and the allowed values. */
export function validateShotNote(note: unknown): string | null {
  if (!note || typeof note !== 'object' || Array.isArray(note)) {
    return `shot must be an object with optional fields ${SHOT_FIELDS.join(', ')}`
  }
  for (const [key, value] of Object.entries(note as Record<string, unknown>)) {
    if (key === 'intent') {
      if (typeof value !== 'string') return 'shot.intent must be a string'
      continue
    }
    const allowed = SHOT_ENUMS[key as keyof typeof SHOT_ENUMS]
    if (!allowed) return `shot has unknown field ${JSON.stringify(key)} (allowed: ${SHOT_FIELDS.join(', ')})`
    if (typeof value !== 'string' || !allowed.includes(value)) {
      return `shot.${key} ${JSON.stringify(value)} is not one of ${allowed.join(', ')}`
    }
  }
  return null
}

const MOVE_SIDES = ['behind', 'left', 'right']
const MOVE_DIRECTIONS = ['left', 'right']
const PUSH_PULL: readonly ShotMove[] = ['push-in', 'pull-out']
const MOVING: readonly ShotMove[] = ['push-in', 'pull-out', 'pan', 'track', 'follow']
/** Which move kinds each parameter fits (exported for the Studio cut inspector, 05-12). */
export const MOVE_FIELD_KINDS: Record<string, readonly ShotMove[]> = {
  subject: MOVING,
  to: PUSH_PULL,
  metres: [...PUSH_PULL, 'track'],
  zoom: PUSH_PULL,
  lens: PUSH_PULL,
  aim: ['pan'],
  side: ['follow'],
  distance: ['follow'],
  direction: ['track'],
  lag: MOVING,
}
const MOVE_FIELDS = Object.keys(MOVE_FIELD_KINDS)

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** null = `value` is in range for move field `key` (any key not listed is checked as `lag`); else the message. */
export function moveValueError(key: string, value: unknown): string | null {
  switch (key) {
    case 'subject':
      return typeof value === 'string' && value !== '' ? null : 'move.subject must be a character node id'
    case 'to':
      return typeof value === 'string' && (SHOT_SIZES as readonly string[]).includes(value)
        ? null
        : `move.to ${JSON.stringify(value)} is not one of ${SHOT_SIZES.join(', ')}`
    case 'metres':
      return isFiniteNumber(value) && value > 0 ? null : 'move.metres must be a number of metres > 0'
    case 'zoom':
      return typeof value === 'boolean' ? null : 'move.zoom must be true or false'
    case 'lens':
      return isFiniteNumber(value) && value >= 8 && value <= 300 ? null : 'move.lens must be a focal length between 8 and 300 mm'
    case 'aim': {
      if (typeof value === 'string' && value !== '') return null
      const p = value as Record<string, unknown> | null
      const point = !!p && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).every((k) => ['x', 'y', 'z'].includes(k))
      return point && isFiniteNumber(p.x) && isFiniteNumber(p.y) && isFiniteNumber(p.z)
        ? null
        : 'move.aim must be a node id or a point {x, y, z}'
    }
    case 'side':
      return typeof value === 'string' && MOVE_SIDES.includes(value) ? null : `move.side ${JSON.stringify(value)} is not one of ${MOVE_SIDES.join(', ')}`
    case 'distance':
      return isFiniteNumber(value) && value >= 0.3 && value <= 20 ? null : 'move.distance must be between 0.3 and 20 metres'
    case 'direction':
      return typeof value === 'string' && MOVE_DIRECTIONS.includes(value)
        ? null
        : `move.direction ${JSON.stringify(value)} is not one of ${MOVE_DIRECTIONS.join(', ')}`
    default:
      return isFiniteNumber(value) && value >= 0 && value <= 2 ? null : 'move.lag must be between 0 and 2 seconds'
  }
}

/**
 * Move parameters for a cut whose shot.move is `kind` (ids already resolved). null = valid; otherwise a message
 * naming the bad field: unknown fields, enums, ranges, and fields that do not fit the kind (e.g. zoom on a pan).
 */
export function validateMoveSpec(spec: unknown, kind: ShotMove): string | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return `move must be an object with optional fields ${MOVE_FIELDS.join(', ')}`
  }
  if (!(SHOT_MOVES as readonly string[]).includes(kind)) return `move kind ${JSON.stringify(kind)} is not one of ${SHOT_MOVES.join(', ')}`
  const entries = Object.entries(spec as Record<string, unknown>)
  for (const [key, value] of entries) {
    const kinds = MOVE_FIELD_KINDS[key]
    if (!kinds) return `move has unknown field ${JSON.stringify(key)} (allowed: ${MOVE_FIELDS.join(', ')})`
    if (!kinds.includes(kind)) return `move.${key} applies to ${kinds.join(', ')} only, not ${kind}`
    const why = moveValueError(key, value)
    if (why) return why
  }
  const s = spec as Record<string, unknown>
  if (s.lens !== undefined && s.zoom !== true) return 'move.lens needs zoom: true'
  return null
}

function rangeValid(c: EditSequenceClip): boolean {
  return (
    Number.isInteger(c.sourceFrameStart) && Number.isInteger(c.sourceFrameEnd) && c.sourceFrameEnd >= c.sourceFrameStart
  )
}

/** Director rules over one sequence (default: the active one). No editorial or no cuts -> []. */
export function validateDirectorCuts(doc: DirectorDocument, sequenceId?: string): DirectorIssue[] {
  const editorial = doc?.content?.editorial
  if (!editorial || !Array.isArray(editorial.sequences)) return []
  const seq =
    sequenceId === undefined
      ? activeCutSequence(doc)
      : (editorial.sequences.find((s) => s?.id === sequenceId) ?? null)
  const clips = seq?.clips
  if (!seq || !Array.isArray(clips) || clips.length === 0) return []
  const seqId = seq.id
  const nodes = new Map<string, DraftNode>()
  for (const node of doc.content.nodes ?? []) if (node?.id) nodes.set(node.id, node)
  const tlStart = doc.content.timeline?.frameStart
  const tlEnd = doc.content.timeline?.frameEnd
  const hasTimeline = Number.isFinite(tlStart) && Number.isFinite(tlEnd)

  const issues: DirectorIssue[] = []
  const push = (issue: Omit<DirectorIssue, 'severity' | 'sequenceId'> & { severity?: DirectorIssue['severity'] }) =>
    issues.push({ severity: 'error', sequenceId: seqId, ...issue })

  const seen = new Set<string>()
  const valid: DirectorCut[] = []
  for (const cut of clips as (DirectorCut | null | undefined)[]) {
    if (!cut || typeof cut !== 'object') continue
    const clipId = cut.id
    if (seen.has(clipId)) {
      push({ code: 'CUT_DUPLICATE_ID', clipId, message: `cut id ${JSON.stringify(clipId)} is used more than once` })
    }
    seen.add(clipId)

    const camera = nodes.get(cut.cameraNodeId)
    if (camera?.type !== 'camera') {
      push({
        code: 'CUT_CAMERA_MISSING',
        clipId,
        nodeId: cut.cameraNodeId,
        message: camera
          ? `cut ${clipId}: node ${cut.cameraNodeId} is a ${camera.type}, not a camera`
          : `cut ${clipId}: camera ${cut.cameraNodeId} does not exist`,
      })
    }

    const shot = cut.director?.shot
    if (shot !== undefined) {
      const why = validateShotNote(shot)
      if (why) push({ code: 'CUT_SHOT_INVALID', clipId, message: `cut ${clipId}: ${why}` })
    }

    if (!rangeValid(cut)) {
      push({
        code: 'CUT_RANGE_INVALID',
        clipId,
        message: `cut ${clipId}: range [${cut.sourceFrameStart}, ${cut.sourceFrameEnd}] must be whole frames with end >= start`,
      })
      continue
    }
    if (hasTimeline && (cut.sourceFrameStart < tlStart || cut.sourceFrameEnd > tlEnd)) {
      push({
        code: 'CUT_OUT_OF_RANGE',
        clipId,
        frameStart: cut.sourceFrameStart,
        frameEnd: cut.sourceFrameEnd,
        message: `cut ${clipId}: [${cut.sourceFrameStart}, ${cut.sourceFrameEnd}] leaves the timeline [${tlStart}, ${tlEnd}]`,
      })
    }
    valid.push(cut)
  }

  for (let i = 1; i < valid.length; i++) {
    const prev = valid[i - 1]
    const cut = valid[i]
    if (cut.sourceFrameStart > prev.sourceFrameEnd + 1) {
      push({
        code: 'CUT_GAP',
        clipId: cut.id,
        otherClipId: prev.id,
        frameStart: prev.sourceFrameEnd + 1,
        frameEnd: cut.sourceFrameStart - 1,
        message: `frames ${prev.sourceFrameEnd + 1}..${cut.sourceFrameStart - 1} between cut ${prev.id} and cut ${cut.id} have no cut`,
        hint: `start cut ${cut.id} at frame ${prev.sourceFrameEnd + 1}`,
      })
    } else if (cut.sourceFrameStart <= prev.sourceFrameEnd) {
      push({
        code: 'CUT_OVERLAP',
        clipId: cut.id,
        otherClipId: prev.id,
        frameStart: cut.sourceFrameStart,
        frameEnd: prev.sourceFrameEnd,
        message: `cut ${cut.id} starts at frame ${cut.sourceFrameStart}, not after cut ${prev.id} ends (${prev.sourceFrameEnd})`,
        hint: `start cut ${cut.id} at frame ${prev.sourceFrameEnd + 1}`,
      })
    }
  }

  if (hasTimeline && valid.length > 0) {
    const first = valid[0]
    const last = valid[valid.length - 1]
    if (first.sourceFrameStart > tlStart || last.sourceFrameEnd < tlEnd) {
      const head = first.sourceFrameStart > tlStart
      push({
        code: 'CUTS_DO_NOT_COVER_TIMELINE',
        severity: 'warning',
        clipId: head ? first.id : last.id,
        frameStart: tlStart,
        frameEnd: tlEnd,
        message: `cuts cover [${first.sourceFrameStart}, ${last.sourceFrameEnd}] but the timeline is [${tlStart}, ${tlEnd}]`,
      })
    }
  }
  return issues
}

function uniqueId(base: string, taken: Set<string>): string {
  let id = `${base}_r`
  for (let k = 2; taken.has(id); k++) id = `${base}_r${k}`
  taken.add(id)
  return id
}

function copyCut(c: DirectorCut, patch: Partial<DirectorCut>): DirectorCut {
  const out: DirectorCut = { ...c, ...patch }
  if (c.director !== undefined) out.director = structuredClone(c.director)
  return out
}

/**
 * Write `cut` over its range: neighbours are trimmed, fully covered cuts dropped, a cut spanning the range is split
 * (the remainder copies camera and director note under a new `<id>_r` id). An existing cut with the same id as
 * `cut` is replaced. Result is ordered by start. Pure list op; does not validate.
 */
export function overwriteCutRange(clips: readonly DirectorCut[], cut: DirectorCut): DirectorCut[] {
  const s = cut.sourceFrameStart
  const e = cut.sourceFrameEnd
  const taken = new Set<string>(clips.map((c) => c.id))
  taken.add(cut.id)
  const out: DirectorCut[] = []
  for (const c of clips) {
    if (c.id === cut.id) continue
    if (c.sourceFrameEnd < s || c.sourceFrameStart > e) {
      out.push(c)
      continue
    }
    if (c.sourceFrameStart < s) out.push(copyCut(c, { sourceFrameEnd: s - 1 }))
    if (c.sourceFrameEnd > e) {
      const id = c.sourceFrameStart < s ? uniqueId(c.id, taken) : c.id
      out.push(copyCut(c, { id, sourceFrameStart: e + 1 }))
    }
  }
  out.push(cut)
  return out
    .map((c, i) => ({ c, i }))
    .sort((a, b) => a.c.sourceFrameStart - b.c.sourceFrameStart || a.i - b.i)
    .map(({ c }) => c)
}

/** Remove a cut and close the hole: the previous cut extends to its end (or the next cut to its start). */
export function removeCut(clips: readonly DirectorCut[], cutId: string): DirectorCut[] | null {
  const idx = clips.findIndex((c) => c.id === cutId)
  if (idx < 0) return null
  const removed = clips[idx]
  const out = clips.filter((_, i) => i !== idx)
  if (idx > 0) {
    out[idx - 1] = { ...out[idx - 1], sourceFrameEnd: removed.sourceFrameEnd }
  } else if (out.length > 0) {
    out[0] = { ...out[0], sourceFrameStart: removed.sourceFrameStart }
  }
  return out
}

/** Lowest unused `<prefix>_<k>` with k >= 1. */
export function nextCutId(clips: readonly { id: string }[], prefix = 'cut'): string {
  const ids = new Set(clips.map((c) => c.id))
  let k = 1
  while (ids.has(`${prefix}_${k}`)) k++
  return `${prefix}_${k}`
}
