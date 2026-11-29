// Topview Director: shot list for export (EXP-02, RESEARCH Pattern 3). Per cut of the active sequence: its source and
// edit ranges, camera, shot note, move, the characters (and bound props) in frame and the script items that start in
// it. The prompt compiler, reference map and export plan read shots, never the raw document. Pure.
// - Edit time: the director cut list is one continuous take (validator: cut i+1 starts at cut i end + 1), so
//   edit frame = source frame - first cut sourceFrameStart.
// - Visibility: one sampleScene over the cut frames and the speaker-visible rule from lint/shotChecks.ts; a character
//   counts when its share of the cut's frames >= VISIBLE_SHARE_MIN. Side = head NDC x at the middle frame
//   (< -0.33 left, > 0.33 right); moving = average ground speed over the cut > 0.3 m/s; position = ground x/z at the
//   middle frame (04-25, scene.json; rounded to 1 mm).
// - Props count only with a reference binding (node.director.reference) and their origin in frame at the middle
//   frame (share 1 or 0). The origin is the node's own transform.position (props are top-level in practice).
// - Script: a clip belongs to the cut where it starts and is kept whole; one that runs past its cut is flagged
//   continuesIntoNext (+ LINE_CROSSES_CUT). A clip that starts before the first cut but reaches into it goes to the
//   first cut it overlaps (continuesFromPrevious). Clips in no cut are dropped (SCRIPT_OUTSIDE_CUTS).
// - Framing (04-03): during a camera's cuts its framing subjects (node.director.framing.request.subjects) count as
//   visible when in frame and not hidden by anything but the framing's `over` character, which never blocks them;
//   the over character counts when in frame (it stands in front by construction) and is flagged foreground. Lint
//   keeps the plain speaker-visible rule.
// - Refusals: no cuts -> DIRECTOR_NO_CUTS; any error-severity structural issue -> DIRECTOR_STRUCTURE_INVALID (export
//   has no "before" document, so newStructuralErrors does not apply). A malformed fcurves file throws (sampleScene).
import type { DirectorDocument, DraftNode, ScriptClip, Vec3 } from '../../../contract/types'
import { formatPromptRange } from '../../frameRange'
import { safeFps } from '../../timecode'
import { cutMoveSubject } from '../camera/moves'
import { activeCutSequence } from '../cuts'
import { SHOT_SIZES } from '../cuts'
import type { DirectorCut, ShotMove, ShotNote, ShotSize } from '../cuts'
import { nodeFootprints, inFrame, projectToView } from '../geometry'
import { obstaclesOf, sampleScene } from '../lint/samples'
import type { LintSamples } from '../lint/samples'
import { VISIBLE_SHARE_MIN, blockersFor, characterVisibility, headPoint, liveCuts, viewAt } from '../lint/shotChecks'
import type { LiveCut } from '../lint/shotChecks'
import { validateDirectorStructure } from '../structure'

export const SIDE_NDC = 0.33
export const MOVING_MPS = 0.3

export type ShotSide = 'left' | 'center' | 'right'

export interface ShotVisible {
  nodeId: string
  kind: 'character' | 'prop'
  /** fraction of the cut's frames the node is visible (4 decimals) */
  share: number
  /** head (prop: origin) NDC x at the cut's middle frame */
  side: ShotSide
  /** average ground speed over the cut > MOVING_MPS */
  moving: boolean
  /** first source frame in the cut where it is visible */
  firstFrame: number
  /** ground position (root x/z; prop: origin) at the cut's middle frame, rounded to 1e-3 (04-25) */
  position: { x: number; z: number }
  /** the over-the-shoulder character of the camera's framing (present only then) */
  foreground?: true
}

export interface ShotRange {
  frameStart: number
  frameEnd: number
}

export interface ShotEditRange extends ShotRange {
  range: string
}

export interface ShotScriptItem {
  id: string
  kind: 'action' | 'dialogue'
  nodeId: string
  text: string
  tone: string | null
  addressee: string | null
  offscreen: boolean
  source: ShotRange
  /** the whole clip in edit time, clipped to the cut list */
  edit: ShotEditRange
  continuesFromPrevious: boolean
  continuesIntoNext: boolean
}

export interface Shot {
  /** 1-based, cut order */
  index: number
  cutId: string
  cameraNodeId: string
  cameraName: string | null
  source: ShotRange
  edit: ShotEditRange
  frames: number
  shot: ShotNote
  /** `to` = push-in / pull-out target size (cut.director.move.to), only when set */
  move: { kind: ShotMove; subjectId: string | null; to?: ShotSize } | null
  /** characters by firstFrame then node order; then bound props in node order */
  visible: ShotVisible[]
  /** by source frameStart, then id */
  script: ShotScriptItem[]
}

export interface ShotListWarning {
  code: 'SCRIPT_OUTSIDE_CUTS' | 'LINE_CROSSES_CUT'
  clipId: string
  cutId?: string
}

export type ShotListResult =
  | {
      ok: true
      fps: number
      sequenceId: string
      sequenceName: string | null
      frames: number
      shots: Shot[]
      warnings: ShotListWarning[]
    }
  | { ok: false; code: 'DIRECTOR_NO_CUTS' | 'DIRECTOR_STRUCTURE_INVALID'; message: string; details: Record<string, unknown> }

const r4 = (n: number): number => Math.round(n * 1e4) / 1e4
const r3 = (n: number): number => Math.round(n * 1e3) / 1e3 || 0 // no -0 in plain JSON
const NOTE_FIELDS = ['size', 'move', 'angle', 'intent'] as const

function sideOf(x: number): ShotSide {
  return x < -SIDE_NDC ? 'left' : x > SIDE_NDC ? 'right' : 'center'
}

function noteOf(cut: DirectorCut): ShotNote {
  const src = cut.director?.shot
  const note: Record<string, unknown> = {}
  if (src && typeof src === 'object') for (const k of NOTE_FIELDS) if (src[k] !== undefined) note[k] = src[k]
  return note as ShotNote
}

function hasReference(node: DraftNode): boolean {
  const ref = (node as DraftNode & { director?: { reference?: unknown } }).director?.reference
  return !!ref && typeof ref === 'object'
}

/** The camera's framing roles: subjects and the over-the-shoulder character (node.director.framing.request). */
function framingRoles(camera: DraftNode): { subjects: Set<string>; over: string | null } {
  const framing = (camera as DraftNode & { director?: { framing?: { request?: unknown } } }).director?.framing
  const request = framing && typeof framing === 'object' ? framing.request : undefined
  if (!request || typeof request !== 'object') return { subjects: new Set(), over: null }
  const r = request as { subjects?: unknown; over?: unknown }
  const subjects = Array.isArray(r.subjects) ? r.subjects.filter((x): x is string => typeof x === 'string') : []
  return { subjects: new Set(subjects), over: typeof r.over === 'string' ? r.over : null }
}

function moveOf(doc: DirectorDocument, cut: DirectorCut, kind: ShotMove | undefined): Shot['move'] {
  if (!kind || kind === 'static') return null
  const move: NonNullable<Shot['move']> = { kind, subjectId: cutMoveSubject(doc, cut) ?? null }
  const to = cut.director?.move?.to
  if (typeof to === 'string' && (SHOT_SIZES as readonly string[]).includes(to)) move.to = to
  return move
}

type Role = 'plain' | 'subject' | 'over'

function characterEntry(
  lc: LiveCut,
  samples: LintSamples,
  blockers: ReturnType<typeof blockersFor>,
  id: string,
  fps: number,
  role: Role,
  over: string | null,
) {
  const s = lc.cut.sourceFrameStart
  const e = lc.cut.sourceFrameEnd
  // a framing subject is never hidden by the over character: test it against the other characters only
  const others = role === 'subject' && over ? { ...samples, characterIds: samples.characterIds.filter((c) => c !== over) } : samples
  let visible = 0
  let firstFrame = -1
  for (let f = s; f <= e; f++) {
    const at = characterVisibility(viewAt(lc, samples, f), others, blockers, id, f)
    if (role === 'over' ? at === 'outside' : at !== 'visible') continue
    visible++
    if (firstFrame < 0) firstFrame = f
  }
  const frames = e - s + 1
  if (visible < VISIBLE_SHARE_MIN * frames) return null
  const mid = Math.floor((s + e) / 2)
  const midPose = samples.pose(id, mid)
  const midView = viewAt(lc, samples, mid)
  const ndc = midPose && midView ? projectToView(midView, headPoint(midPose)) : null
  let path = 0
  for (let f = s + 1; f <= e; f++) {
    const a = samples.pose(id, f - 1)
    const b = samples.pose(id, f)
    if (a && b) path += Math.hypot(b.x - a.x, b.z - a.z)
  }
  const seconds = (e - s) / fps
  const entry: ShotVisible = {
    nodeId: id,
    kind: 'character',
    share: r4(visible / frames),
    side: sideOf(ndc ? ndc.x : 0),
    moving: seconds > 0 && path / seconds > MOVING_MPS,
    firstFrame,
    position: { x: r3(midPose?.x ?? 0), z: r3(midPose?.z ?? 0) },
  }
  if (role === 'over') entry.foreground = true
  return entry
}

function propEntry(lc: LiveCut, samples: LintSamples, node: DraftNode): ShotVisible | null {
  const s = lc.cut.sourceFrameStart
  const mid = Math.floor((s + lc.cut.sourceFrameEnd) / 2)
  const view = viewAt(lc, samples, mid)
  const p = node.transform?.position
  if (!view || !p) return null
  const origin: Vec3 = { x: p.x, y: p.y, z: p.z }
  if (!inFrame(view, origin)) return null
  const ndc = projectToView(view, origin)
  return {
    nodeId: node.id,
    kind: 'prop',
    share: 1,
    side: sideOf(ndc ? ndc.x : 0),
    moving: false,
    firstFrame: s,
    position: { x: r3(p.x), z: r3(p.z) },
  }
}

function scriptClips(doc: DirectorDocument): ScriptClip[] {
  const clips = doc.content.timeline?.animation?.scriptClips
  if (!Array.isArray(clips)) return []
  return [...clips].sort((a, b) => a.frameStart - b.frameStart || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function compileShotList(doc: DirectorDocument, fcurves: unknown): ShotListResult {
  const seq = activeCutSequence(doc)
  if (!seq || !Array.isArray(seq.clips) || seq.clips.length === 0) {
    return {
      ok: false,
      code: 'DIRECTOR_NO_CUTS',
      message: 'the scene has no cut list: add cuts with `director cut` before exporting',
      details: { sequenceId: seq?.id ?? null },
    }
  }
  const errors = validateDirectorStructure(doc).filter((i) => i.severity === 'error')
  if (errors.length > 0) {
    return {
      ok: false,
      code: 'DIRECTOR_STRUCTURE_INVALID',
      message: `the scene has ${errors.length} structural error(s); run \`director lint\` and fix them before exporting`,
      details: {
        issues: errors.map((i) => ({ code: i.code, clipId: i.clipId ?? null, nodeId: i.nodeId ?? null, message: i.message ?? '' })),
      },
    }
  }

  const fps = safeFps(doc.content.timeline.fps)
  const live = liveCuts(doc)!.cuts
  const first = live[0].cut.sourceFrameStart
  const last = live[live.length - 1].cut.sourceFrameEnd
  const samples = sampleScene(doc, fcurves, first, last)
  const obstacles = obstaclesOf(doc, nodeFootprints(doc))
  const blockers = new Map(samples.characterIds.map((id) => [id, blockersFor(obstacles, id)]))
  const nodeOrder = new Map(doc.content.nodes.map((n, i) => [n.id, i]))
  const boundProps = doc.content.nodes.filter((n) => n?.type === 'prop' && hasReference(n))
  const editRange = (s: number, e: number): ShotEditRange => {
    const r = { frameStart: s - first, frameEnd: e - first }
    return { ...r, range: formatPromptRange(r, fps) }
  }

  const shots: Shot[] = live.map((lc, i) => {
    const cut = lc.cut as DirectorCut
    const s = cut.sourceFrameStart
    const e = cut.sourceFrameEnd
    const note = noteOf(cut)
    const kind = note.move
    const roles = framingRoles(lc.camera)
    const roleOf = (id: string): Role => (id === roles.over ? 'over' : roles.subjects.has(id) ? 'subject' : 'plain')
    const characters = samples.characterIds
      .map((id) => characterEntry(lc, samples, blockers.get(id)!, id, fps, roleOf(id), roles.over))
      .filter((v): v is ShotVisible => v !== null)
      .sort((a, b) => a.firstFrame - b.firstFrame || nodeOrder.get(a.nodeId)! - nodeOrder.get(b.nodeId)!)
    const props = boundProps.map((n) => propEntry(lc, samples, n)).filter((v): v is ShotVisible => v !== null)
    return {
      index: i + 1,
      cutId: cut.id,
      cameraNodeId: cut.cameraNodeId,
      cameraName: typeof lc.camera.name === 'string' ? lc.camera.name : null,
      source: { frameStart: s, frameEnd: e },
      edit: editRange(s, e),
      frames: e - s + 1,
      shot: note,
      move: moveOf(doc, cut, kind),
      visible: [...characters, ...props],
      script: [],
    }
  })

  const warnings: ShotListWarning[] = []
  for (const clip of scriptClips(doc)) {
    let at = shots.findIndex((sh) => clip.frameStart >= sh.source.frameStart && clip.frameStart <= sh.source.frameEnd)
    const fromPrevious = at < 0
    if (at < 0) at = shots.findIndex((sh) => clip.frameStart <= sh.source.frameEnd && sh.source.frameStart <= clip.frameEnd)
    if (at < 0) {
      warnings.push({ code: 'SCRIPT_OUTSIDE_CUTS', clipId: clip.id })
      continue
    }
    const shot = shots[at]
    const intoNext = clip.frameEnd > shot.source.frameEnd && at < shots.length - 1
    if (intoNext) warnings.push({ code: 'LINE_CROSSES_CUT', clipId: clip.id, cutId: shot.cutId })
    shot.script.push({
      id: clip.id,
      kind: clip.kind,
      nodeId: clip.target.nodeId,
      text: clip.text,
      tone: typeof clip.tone === 'string' ? clip.tone : null,
      addressee: typeof clip.addressee === 'string' ? clip.addressee : null,
      offscreen: (clip as ScriptClip & { director?: { offscreen?: unknown } }).director?.offscreen === true,
      source: { frameStart: clip.frameStart, frameEnd: clip.frameEnd },
      edit: editRange(Math.max(clip.frameStart, first), Math.min(clip.frameEnd, last)),
      continuesFromPrevious: fromPrevious,
      continuesIntoNext: intoNext,
    })
  }

  return {
    ok: true,
    fps,
    sequenceId: seq.id,
    sequenceName: typeof seq.name === 'string' ? seq.name : null,
    frames: shots.reduce((n, sh) => n + sh.frames, 0),
    shots,
    warnings,
  }
}
