// Topview Director: declarative scene script with ownership (idempotent re-apply, D-01/D-14).
// One JSON stages a scene's paths, cuts and script lines with the same compilers as the targeted edits
// (compilePath / compileLine / compileCuts). Every item it writes carries `director: { scriptId, written }`;
// `written` = ownedHash of the item, so an item changed outside the script is detectable. Ids are deterministic
// (`<sid>__p_<id|character>`, `<sid>__l_<id|k>`, `<sid>__c_<id|k>`, sequence `<sid>`), relative targets stay
// relative in the script and are re-resolved on every apply (D-12). Script cameras (3.1) are framed from intent with
// compileFrame and keep their node id verbatim; the node carries the same `director: { scriptId, written }` tag.
// Cut `move`s compile at the end in one syncCameraMoves pass, so a follow bakes the path written by the same script.
// `cast` sets identity colours (D-09) on character nodes as `node.director.color = {hex, name, scriptId, written}`.
// `lock` (05.1, D-04) locks set nodes as environment; never owned, never unlocks.
// Pure: never mutates the input, never throws for bad input; hashing is plain JS (runs in the browser too).
import type { DirectorDocument, DraftNode, EditSequence, ScriptClip, WaypointPathClip } from '../../contract/types'
import { safeFps } from '../timecode'
import { createSubjectSampler } from './camera/body'
import type { SubjectSampler } from './camera/body'
import { CAMERA_SIDES } from './camera/framing'
import { compileCutMove } from './camera/moves'
import { syncCameraMoves } from './camera/sync'
import type { SyncResult } from './camera/sync'
import { parseColorInput } from './colors'
import type { DirectorCut } from './cuts'
import { SHOT_ANGLES, SHOT_SIZES, validateDirectorCuts } from './cuts'
import { compileCuts, compileFrame, compileLine, compilePath } from './edits'
import type {
  CutSpec,
  DeletedRef,
  DirectorEditErrorCode,
  EditFailure,
  EditSuccess,
  EditWarning,
  FrameSpec,
  LineSpec,
  PathSpec,
  ResolvedItem,
} from './edits'
import { findNode } from './nodes'
import type { NodeRef } from './nodes'
import { newStructuralErrors } from './structure'
import { lockTargetIds } from './studio/lock'
import { createTargetContext } from './targets'
import type { TargetContext } from './targets'
import { parseDuration, timeOut } from './time'
import type { TimeInput } from './time'

/** A script camera: `id` is the camera node id (not prefixed); the rest is a `frame` request. */
export type CameraSpec = Omit<FrameSpec, 'camera'> & { id: string }

export interface SceneScript {
  scriptId: string
  title?: string
  duration?: TimeInput
  activate?: boolean
  cameras?: CameraSpec[]
  paths?: PathSpec[]
  cuts?: CutSpec[]
  script?: LineSpec[]
  /** identity colours: a palette id or #RRGGBB per character */
  cast?: { character: NodeRef; color: string }[]
  /** 05.1 D-04: lock set nodes (props and primitives, and / or named nodes); never owned, never unlocks */
  lock?: { allProps?: boolean; nodes?: NodeRef[] }
}

export interface SkippedItem {
  kind: 'path' | 'line' | 'cuts' | 'camera' | 'move' | 'cast'
  id: string
  reason: 'edited-outside-script' | 'deleted-in-studio' | 'camera-locked'
}

/** `kind` = script section of `index`; `waypoint` = waypoint index for path warnings. */
export type SceneScriptWarning = EditWarning & { kind?: 'path' | 'line' | 'cut' | 'camera'; waypoint?: number }

export type SceneScriptResult =
  | (Omit<EditSuccess, 'skipped' | 'removed'> & {
      skipped: SkippedItem[]
      /** `cameras` / `cast` (character node ids with this script's colour) only when the script has that section */
      owned: { paths: string[]; lines: string[]; cuts: string[]; sequenceId: string | null; cameras?: string[]; cast?: string[] }
      removed: string[]
    })
  | EditFailure

export interface SceneScriptOptions {
  /** overwrite owned items edited or deleted in Studio (D-14) */
  force?: boolean
  /** tombstoned clip ids from the Python store (checker B1) */
  deleted?: DeletedRef[]
}

type Rec = Record<string, unknown>
type Section = 'cameras' | 'paths' | 'cuts' | 'script'

const SCRIPT_FIELDS = ['scriptId', 'title', 'duration', 'activate', 'cameras', 'paths', 'cuts', 'script', 'cast', 'lock']
const LOCK_FIELDS = ['allProps', 'nodes']
const CAST_FIELDS = ['character', 'color']
const CAMERA_FIELDS = ['id', 'name', 'subject', 'subjects', 'size', 'angle', 'side', 'over', 'shoulder', 'at', 'lens', 'distance', 'tilt']
const PATH_FIELDS = ['id', 'character', 'start', 'speed', 'startFacing', 'waypoints']
const LINE_FIELDS = ['id', 'character', 'kind', 'text', 'start', 'end', 'tone', 'to', 'offscreen']
const SID_RE = /^[A-Za-z0-9_-]{1,40}$/
const LOCAL_RE = /^[A-Za-z0-9_-]{1,64}$/
const CLIP_ARRAYS = ['cameraMotionClips', 'motionClips', 'pathMotionClips', 'scriptClips', 'waypointPathClips'] as const

const isObj = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)

// ---------------------------------------------------------------- hashing

/** JSON with object keys sorted recursively (undefined members dropped, like JSON.stringify). */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (isObj(value)) {
    const parts: string[] = []
    for (const key of Object.keys(value).sort()) {
      const v = value[key]
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
      parts.push(`${JSON.stringify(key)}:${stableStringify(v)}`)
    }
    return `{${parts.join(',')}}`
  }
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  return 'null'
}

/** FNV-1a 32-bit (UTF-16 code units) of stableStringify(item without director.written), 8 lowercase hex chars. */
export function ownedHash(item: unknown): string {
  let subject = item
  if (isObj(item) && isObj(item.director) && 'written' in item.director) {
    const director = { ...item.director }
    delete director.written
    subject = { ...item, director }
  }
  const text = stableStringify(subject)
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** Hash of an owned identity colour: ownedHash of the colour without its `written`. */
function colorHash(color: Rec): string {
  const rest: Rec = { ...color }
  delete rest.written
  return ownedHash(rest)
}

/** `item` with director.scriptId = sid and director.written = its hash (other director fields kept). */
function tagged<T extends object>(item: T, sid: string): T {
  const director: Rec = { ...(isObj((item as Rec).director) ? ((item as Rec).director as Rec) : {}), scriptId: sid }
  delete director.written
  const out = { ...item, director } as T
  ;(out as Rec).director = { ...director, written: ownedHash(out) }
  return out
}

// ---------------------------------------------------------------- failures

function failure(code: DirectorEditErrorCode, message: string, details?: unknown): EditFailure {
  return details === undefined ? { ok: false, code, message } : { ok: false, code, message, details }
}

function invalid(message: string, details?: Rec): EditFailure {
  return failure('DIRECTOR_EDIT_INVALID', message, details)
}

function inSection(f: EditFailure, section: Section, extra: Rec = {}): EditFailure {
  return { ...f, message: `${section}: ${f.message}`, details: { section, ...(isObj(f.details) ? f.details : {}), ...extra } }
}

/** Shape of one `cameras` item beyond fields and id (compileFrame resolves refs, `at` and solver ranges). */
function cameraShape(item: Rec): string | null {
  const oneOf = (field: string, allowed: readonly string[]) =>
    item[field] !== undefined && !(typeof item[field] === 'string' && allowed.includes(item[field] as string))
      ? `${field} ${JSON.stringify(item[field])} is not one of ${allowed.join(', ')}`
      : null
  if (item.size === undefined) return `needs a size (one of ${SHOT_SIZES.join(', ')})`
  const bad = oneOf('size', SHOT_SIZES) ?? oneOf('angle', SHOT_ANGLES) ?? oneOf('side', CAMERA_SIDES) ?? oneOf('shoulder', ['left', 'right'])
  if (bad) return bad
  for (const field of ['lens', 'distance', 'tilt']) {
    if (item[field] !== undefined && !(typeof item[field] === 'number' && Number.isFinite(item[field]))) return `${field} must be a number`
  }
  if (item.name !== undefined && (typeof item.name !== 'string' || item.name.trim() === '')) return 'name must be a non-empty string'
  if ((item.subject === undefined) === (item.subjects === undefined)) return 'give subject (one character) or subjects (one or two characters)'
  if (item.shoulder !== undefined && item.over === undefined) return 'shoulder applies to over-the-shoulder shots only (give over)'
  return null
}

// ---------------------------------------------------------------- parse

interface Planned<S> {
  spec: S
  index: number
  ownedId: string
  /** path only: resolved character id */
  characterId?: string
}

interface Parsed {
  sid: string
  title?: string
  duration?: TimeInput
  activate: boolean
  hasCuts: boolean
  /** null = the script has no `cameras` section */
  cameras: Planned<CameraSpec>[] | null
  /** null = the script has no `cast` section; otherwise resolved character id -> colour, in script order */
  cast: Map<string, { hex: string; name: string }> | null
  /** null = the script has no `lock` section; ids = the resolved `nodes` */
  lock: { allProps: boolean; ids: string[] } | null
  paths: Planned<PathSpec>[]
  cuts: Planned<CutSpec>[]
  lines: Planned<LineSpec>[]
  warnings: SceneScriptWarning[]
}

function missingIdWarning(kind: 'path' | 'line' | 'cut', ownedId: string, index: number): SceneScriptWarning {
  const message =
    kind === 'path'
      ? `path id ${ownedId} is keyed by its character; give it an id`
      : `positional id ${ownedId} shifts when items are inserted; give it an id`
  return { code: 'SCRIPT_ITEM_ID_MISSING', message, index, kind }
}

function parseScript(doc: DirectorDocument, raw: unknown): Parsed | EditFailure {
  if (!isObj(raw)) return invalid('scene script must be a JSON object')
  for (const key of Object.keys(raw)) {
    if (!SCRIPT_FIELDS.includes(key)) {
      return invalid(`scene script: unknown field ${JSON.stringify(key)} (allowed: ${SCRIPT_FIELDS.join(', ')})`)
    }
  }
  const sid = raw.scriptId
  if (typeof sid !== 'string' || !SID_RE.test(sid)) {
    return invalid(`scriptId ${JSON.stringify(sid)} must match [A-Za-z0-9_-]{1,40}`, { field: 'scriptId' })
  }
  if (raw.title !== undefined && typeof raw.title !== 'string') return invalid('title must be a string', { field: 'title' })
  if (raw.activate !== undefined && typeof raw.activate !== 'boolean') {
    return invalid('activate must be true or false', { field: 'activate' })
  }
  for (const section of ['cameras', 'paths', 'cuts', 'script', 'cast'] as const) {
    if (raw[section] !== undefined && !Array.isArray(raw[section])) return invalid(`${section} must be an array`, { section })
  }
  const warnings: SceneScriptWarning[] = []

  const localId = (section: Section, k: number, item: Rec): string | undefined | EditFailure => {
    if (item.id === undefined) return undefined
    if (typeof item.id !== 'string' || !LOCAL_RE.test(item.id)) {
      return invalid(`${section}[${k}]: id ${JSON.stringify(item.id)} must match [A-Za-z0-9_-]{1,64}`, { section, index: k })
    }
    return item.id
  }
  const unknownIn = (section: Section, k: number, item: Rec, allowed: readonly string[]): EditFailure | null => {
    for (const key of Object.keys(item)) {
      if (!allowed.includes(key)) {
        return invalid(`${section}[${k}]: unknown field ${JSON.stringify(key)} (allowed: ${allowed.join(', ')})`, {
          section,
          index: k,
        })
      }
    }
    return null
  }

  // paths: owned id <sid>__p_<id ?? characterId>, one path per character
  const paths: Planned<PathSpec>[] = []
  const pathIds = new Set<string>()
  const pathChars = new Set<string>()
  const rawPaths = (raw.paths ?? []) as unknown[]
  for (let k = 0; k < rawPaths.length; k++) {
    const item = rawPaths[k]
    if (!isObj(item)) return invalid(`paths[${k}] must be an object`, { section: 'paths', index: k })
    const extra = unknownIn('paths', k, item, PATH_FIELDS)
    if (extra) return extra
    const local = localId('paths', k, item)
    if (isObj(local)) return local as EditFailure
    const hit = findNode(doc, item.character as NodeRef, { types: ['character'] })
    if (!hit.ok) {
      return failure(hit.code, `paths[${k}] character: ${hit.message}`, {
        section: 'paths',
        index: k,
        field: 'character',
        ref: hit.ref,
        candidates: hit.candidates,
      })
    }
    const ownedId = `${sid}__p_${(local as string | undefined) ?? hit.node.id}`
    if (pathIds.has(ownedId)) return invalid(`paths[${k}]: id ${ownedId} is used twice in this script`, { section: 'paths', index: k })
    if (pathChars.has(hit.node.id)) {
      return invalid(`paths[${k}]: character ${hit.node.id} has two paths in this script`, { section: 'paths', index: k })
    }
    pathIds.add(ownedId)
    pathChars.add(hit.node.id)
    if (local === undefined) warnings.push(missingIdWarning('path', ownedId, k))
    paths.push({ spec: item as unknown as PathSpec, index: k, ownedId, characterId: hit.node.id })
  }

  // cuts and lines: owned id <sid>__c_<id ?? k> / <sid>__l_<id ?? k> (k 1-based)
  const positional = <S>(section: 'cuts' | 'script', tag: 'c' | 'l', allowed: readonly string[] | null) => {
    const out: Planned<S>[] = []
    const ids = new Set<string>()
    const list = (raw[section] ?? []) as unknown[]
    for (let k = 0; k < list.length; k++) {
      const item = list[k]
      if (!isObj(item)) return invalid(`${section}[${k}] must be an object`, { section, index: k })
      if (allowed) {
        const extra = unknownIn(section, k, item, allowed)
        if (extra) return extra
      }
      const local = localId(section, k, item)
      if (isObj(local)) return local as EditFailure
      const ownedId = `${sid}__${tag}_${(local as string | undefined) ?? String(k + 1)}`
      if (ids.has(ownedId)) return invalid(`${section}[${k}]: id ${ownedId} is used twice in this script`, { section, index: k })
      ids.add(ownedId)
      if (local === undefined) warnings.push(missingIdWarning(tag === 'c' ? 'cut' : 'line', ownedId, k))
      out.push({ spec: item as unknown as S, index: k, ownedId })
    }
    return out
  }
  // compileCuts checks cut fields itself
  const cuts = positional<CutSpec>('cuts', 'c', null)
  if (!Array.isArray(cuts)) return cuts
  const lines = positional<LineSpec>('script', 'l', LINE_FIELDS)
  if (!Array.isArray(lines)) return lines

  // cameras: owned id = the node id itself (cuts and the user refer to cameras by id or name)
  let cameras: Planned<CameraSpec>[] | null = null
  if (raw.cameras !== undefined) {
    cameras = []
    const camIds = new Set<string>()
    const taken = new Set([...paths, ...lines].map((p) => p.ownedId))
    const list = raw.cameras as unknown[]
    for (let k = 0; k < list.length; k++) {
      const item = list[k]
      const at = { section: 'cameras', kind: 'camera', index: k }
      if (!isObj(item)) return invalid(`cameras[${k}] must be an object`, at)
      const extra = unknownIn('cameras', k, item, CAMERA_FIELDS)
      if (extra) return { ...extra, details: { ...(extra.details as Rec), kind: 'camera' } }
      if (typeof item.id !== 'string' || !LOCAL_RE.test(item.id)) {
        return invalid(`cameras[${k}]: id ${JSON.stringify(item.id)} must match [A-Za-z0-9_-]{1,64} (the camera node id)`, at)
      }
      if (camIds.has(item.id) || taken.has(item.id)) return invalid(`cameras[${k}]: id ${item.id} is used twice in this script`, at)
      const why = cameraShape(item)
      if (why) return invalid(`cameras[${k}]: ${why}`, at)
      camIds.add(item.id)
      cameras.push({ spec: item as unknown as CameraSpec, index: k, ownedId: item.id })
    }
  }

  // cast: one identity colour per character
  let cast: Map<string, { hex: string; name: string }> | null = null
  if (raw.cast !== undefined) {
    cast = new Map()
    const list = raw.cast as unknown[]
    for (let k = 0; k < list.length; k++) {
      const item = list[k]
      const at = { section: 'cast', index: k }
      if (!isObj(item)) return invalid(`cast[${k}] must be an object`, at)
      for (const key of Object.keys(item)) {
        if (!CAST_FIELDS.includes(key)) {
          return invalid(`cast[${k}]: unknown field ${JSON.stringify(key)} (allowed: ${CAST_FIELDS.join(', ')})`, at)
        }
      }
      const hit = findNode(doc, item.character as NodeRef, { types: ['character'] })
      if (!hit.ok) {
        return failure(hit.code, `cast[${k}] character: ${hit.message}`, { ...at, field: 'character', ref: hit.ref, candidates: hit.candidates })
      }
      if (cast.has(hit.node.id)) return invalid(`cast[${k}]: character ${hit.node.id} is listed twice`, at)
      const color = parseColorInput(item.color)
      if (!color.ok) return invalid(`cast[${k}]: ${color.message}`, { ...at, field: 'color' })
      cast.set(hit.node.id, color.color)
    }
  }

  // lock: allProps and / or nodes (any node type, D-02), resolved now; never a camera this script owns, because a
  // locked owned camera refuses the next apply (DIRECTOR_CAMERA_LOCKED)
  let lock: Parsed['lock'] = null
  if (raw.lock !== undefined) {
    const at = { section: 'lock' }
    const spec = raw.lock
    if (!isObj(spec)) return invalid('lock must be an object {allProps?, nodes?}', at)
    for (const key of Object.keys(spec)) {
      if (!LOCK_FIELDS.includes(key)) return invalid(`lock: unknown field ${JSON.stringify(key)} (allowed: ${LOCK_FIELDS.join(', ')})`, at)
    }
    if (spec.allProps !== undefined && typeof spec.allProps !== 'boolean') {
      return invalid('lock: allProps must be true or false', { ...at, field: 'allProps' })
    }
    if (spec.nodes !== undefined && (!Array.isArray(spec.nodes) || spec.nodes.length === 0)) {
      return invalid('lock: nodes must be a non-empty list of node names or ids', { ...at, field: 'nodes' })
    }
    if (spec.allProps !== true && spec.nodes === undefined) return invalid('lock: give allProps: true, nodes, or both', at)
    const ids: string[] = []
    const refs = (spec.nodes ?? []) as unknown[]
    for (let k = 0; k < refs.length; k++) {
      const hit = findNode(doc, refs[k])
      if (!hit.ok) {
        return failure(hit.code, `lock.nodes[${k}]: ${hit.message}`, { ...at, index: k, field: 'nodes', ref: hit.ref, candidates: hit.candidates })
      }
      if ((cameras ?? []).some((p) => p.ownedId === hit.node.id)) {
        return invalid(`lock.nodes[${k}]: ${hit.node.id} is a camera of this script; leave it unlocked, a locked script camera refuses the next apply (DIRECTOR_CAMERA_LOCKED)`, {
          ...at,
          index: k,
          field: 'nodes',
        })
      }
      if (!ids.includes(hit.node.id)) ids.push(hit.node.id)
    }
    lock = { allProps: spec.allProps === true, ids }
  }

  return {
    sid,
    ...(raw.title !== undefined ? { title: raw.title as string } : {}),
    ...(raw.duration !== undefined ? { duration: raw.duration as TimeInput } : {}),
    activate: raw.activate !== false,
    hasCuts: cuts.length > 0,
    cameras,
    cast,
    lock,
    paths,
    cuts,
    lines,
    warnings,
  }
}

// ---------------------------------------------------------------- helpers

/** Every id the Python store keys entities by, mapped to where it lives. */
function entityOwners(doc: DirectorDocument): Map<string, unknown> {
  const out = new Map<string, unknown>([['director', doc.content]])
  for (const n of doc.content.nodes ?? []) if (n?.id) out.set(n.id, n)
  const anim = doc.content.timeline.animation as unknown as Rec
  for (const key of CLIP_ARRAYS) {
    const list = anim[key]
    if (Array.isArray(list)) for (const c of list) if (isObj(c) && typeof c.id === 'string') out.set(c.id, c)
  }
  return out
}

/** `orig` order kept: unowned and kept items stay, owned items are replaced by their compiled copy or dropped; new
 * compiled items are appended in compile order. */
function mergeOwned<T extends { id: string }>(
  orig: readonly T[],
  compiled: ReadonlyMap<string, T>,
  isMine: (c: T) => boolean,
  keep: ReadonlySet<string>,
): T[] {
  const out: T[] = []
  const placed = new Set<string>()
  for (const c of orig) {
    if (!isMine(c) || keep.has(c.id)) out.push(c)
    else if (compiled.has(c.id)) {
      out.push(compiled.get(c.id) as T)
      placed.add(c.id)
    }
  }
  for (const [id, c] of compiled) if (!placed.has(id)) out.push(c)
  return out
}

function structureMessage(issues: { code: string; clipId: string; message?: string }[]): string {
  const shown = issues.slice(0, 3).map((i) => i.message ?? `${i.code} on ${i.clipId}`)
  const more = issues.length > 3 ? `; and ${issues.length - 3} more` : ''
  return `the scene script would introduce ${issues.length} structural error(s): ${shown.join('; ')}${more}`
}

// ---------------------------------------------------------------- apply

/**
 * Apply a scene script on a clone of `doc`. Missing script cameras are created first (placeholder pose), then paths
 * compile in script order on the staged document (later paths see earlier ones), then cuts into sequence `<sid>`,
 * then every script camera is frame-solved (default at its first cut), then lines. A camera the script no longer
 * lists stays in the scene unchanged (warning SCRIPT_CAMERA_DROPPED). Last, one camera move sync (D-14 rules for
 * move clips, skips kind 'move'; `force` reaches only this script's cuts). Owned items are rewritten in place, owned items the
 * script no longer lists are removed, items without this scriptId are never modified. D-14: an owned item whose
 * hash no longer matches its `written` (edited outside the script) is kept and reported in `skipped`, as is an owned
 * item deleted in Studio (`deleted` by 'studio'); `force` overwrites / recreates them. Refused if it adds new
 * structural errors.
 */
export function applySceneScript(
  doc: DirectorDocument,
  fcurves: unknown,
  script: unknown,
  opts: SceneScriptOptions = {},
): SceneScriptResult {
  const content = isObj(doc) ? (doc as unknown as Rec).content : undefined
  const timeline = isObj(content) ? content.timeline : undefined
  if (!isObj(timeline) || !isObj(timeline.animation)) return invalid('document has no content.timeline.animation')
  const parsed = parseScript(doc, script)
  if ('ok' in parsed) return parsed
  const { sid } = parsed
  const force = opts.force === true
  const deletedBy = new Map<string, DeletedRef['by']>()
  for (const ref of Array.isArray(opts.deleted) ? opts.deleted : []) {
    if (isObj(ref) && typeof ref.id === 'string') deletedBy.set(ref.id, ref.by === 'studio' ? 'studio' : 'cli')
  }
  const deleted: ReadonlySet<string> = new Set(deletedBy.keys())

  const staged = structuredClone(doc)
  const tl = staged.content.timeline
  const anim = tl.animation
  const fps = safeFps(tl.fps)
  const resolved: ResolvedItem[] = []
  const warnings: SceneScriptWarning[] = [...parsed.warnings]
  const skipped: SkippedItem[] = []
  const removed: string[] = []
  const mine = (c: unknown): boolean => isObj(c) && isObj(c.director) && c.director.scriptId === sid

  // timeline
  if (parsed.duration !== undefined) {
    const d = parseDuration(parsed.duration, fps)
    if (!d.ok) return invalid(`duration: ${d.error}`, { field: 'duration' })
    if (d.value.frame < 1) return invalid('duration must be at least one frame', { field: 'duration' })
    tl.frameEnd = tl.frameStart + d.value.frame - 1
    resolved.push({ kind: 'timeline', start: timeOut(tl.frameStart, fps), end: timeOut(tl.frameEnd, fps), frames: d.value.frame })
  }

  // cast (D-09/D-14): colours are owned via color.scriptId / color.written. An unowned or edited colour is kept and
  // skipped unless forced; an owned colour whose character the cast no longer lists is cleared. No cast section =
  // colours untouched.
  const castOwned: string[] = []
  const castTouched = new Set<string>()
  if (parsed.cast) {
    for (const node of staged.content.nodes) {
      if (node?.type !== 'character') continue
      const n = node as DraftNode & { director?: Rec }
      const old = isObj(n.director) && isObj(n.director.color) ? n.director.color : undefined
      const want = parsed.cast.get(n.id)
      const ours = !!old && old.scriptId === sid
      const pristine = ours && old.written === colorHash(old)
      if (want === undefined) {
        if (!ours) continue
        if (!pristine && !force) {
          skipped.push({ kind: 'cast', id: n.id, reason: 'edited-outside-script' })
          continue
        }
        const next: Rec = { ...(n.director as Rec) }
        delete next.color
        n.director = next
        castTouched.add(n.id)
        continue
      }
      if (old && !pristine && !force) {
        skipped.push({ kind: 'cast', id: n.id, reason: 'edited-outside-script' })
        continue
      }
      const color: Rec = { ...want, scriptId: sid }
      color.written = colorHash(color)
      n.director = { ...(isObj(n.director) ? n.director : {}), color }
      castTouched.add(n.id)
      castOwned.push(n.id)
    }
    // report in cast order
    const order = [...parsed.cast.keys()]
    castOwned.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  }

  // conflicts: never touch items this script does not own
  const origPaths = anim.waypointPathClips ?? []
  const origLines = anim.scriptClips ?? []
  for (const p of parsed.paths) {
    const other = origPaths.find((c) => c?.target?.nodeId === p.characterId && !mine(c))
    if (other) {
      return failure(
        'DIRECTOR_SCRIPT_CONFLICT',
        `character ${p.characterId} already has path ${other.id}, which scene script ${sid} does not own; clear it first`,
        { clipId: other.id, characterId: p.characterId },
      )
    }
  }
  const owners = entityOwners(staged)
  const ownedKinds: [Planned<unknown>[], readonly unknown[]][] = [
    [parsed.paths, origPaths],
    [parsed.lines, origLines],
  ]
  for (const [plans, list] of ownedKinds) {
    for (const p of plans) {
      const holder = owners.get(p.ownedId)
      if (holder !== undefined && !(list.includes(holder) && mine(holder))) {
        return failure('DIRECTOR_SCRIPT_CONFLICT', `id ${p.ownedId} is already used by an item scene script ${sid} does not own`, {
          clipId: p.ownedId,
        })
      }
    }
  }
  const editorial = staged.content.editorial
  const sequences = Array.isArray(editorial?.sequences) ? editorial.sequences : []
  const oldSeq = sequences.find((s) => s?.id === sid)
  if (oldSeq && !mine(oldSeq)) {
    return failure('DIRECTOR_SCRIPT_CONFLICT', `cut sequence ${sid} exists and is not owned by scene script ${sid}`, {
      sequenceId: sid,
    })
  }
  const otherCutIds = new Set<string>()
  for (const s of sequences) if (s?.id !== sid && Array.isArray(s?.clips)) for (const c of s.clips) otherCutIds.add(c.id)
  for (const p of parsed.cuts) {
    if (otherCutIds.has(p.ownedId)) {
      return failure('DIRECTOR_SCRIPT_CONFLICT', `cut id ${p.ownedId} is used by a cut in another sequence`, { clipId: p.ownedId })
    }
  }

  // D-14: owned items edited outside the script are kept (skipped) unless forced; owned items no longer listed go
  const edited = (c: unknown): boolean => isObj(c) && isObj(c.director) && c.director.written !== ownedHash(c)

  // cameras: an id held by anything this script does not own is refused; a locked owned camera too. Owned cameras
  // edited in Studio are kept (skipped), cameras the user deleted in Studio are not recreated, unless forced.
  const camDetails = (p: Planned<unknown>) => ({ section: 'cameras', kind: 'camera', index: p.index, nodeId: p.ownedId })
  const nodeAt = (d: DirectorDocument, id: string): DraftNode | undefined => d.content.nodes.find((n) => n?.id === id)
  const camState = new Map<string, 'create' | 'solve' | 'keep' | 'gone'>()
  for (const p of parsed.cameras ?? []) {
    const id = p.ownedId
    const node = nodeAt(staged, id)
    if (node) {
      if (node.type !== 'camera' || !mine(node)) {
        const message =
          node.type === 'camera'
            ? `camera ${id} already exists and scene script ${sid} does not own it; reframe it with \`director frame\` or give the script camera a new id`
            : `id ${id} is already used by ${node.type} node ${id}; give the script camera a new id`
        return failure('DIRECTOR_SCRIPT_CONFLICT', `cameras[${p.index}]: ${message}`, camDetails(p))
      }
      if (node.locked === true) {
        return failure('DIRECTOR_CAMERA_LOCKED', `cameras[${p.index}]: camera ${id} is locked; unlock it in Studio or with \`director lock --node ${id} --unlock\` before the script reframes it`, camDetails(p))
      }
      if (!force && edited(node)) {
        camState.set(id, 'keep')
        skipped.push({ kind: 'camera', id, reason: 'edited-outside-script' })
      } else camState.set(id, 'solve')
      continue
    }
    const named = findNode(staged, id)
    if (owners.has(id) || named.ok || named.code !== 'DIRECTOR_TARGET_NOT_FOUND') {
      const who = named.ok
        ? `node ${named.node.id} is named ${id}`
        : named.code === 'DIRECTOR_TARGET_AMBIGUOUS'
          ? `nodes ${named.candidates.map((c) => c.id).join(', ')} are named ${id}`
          : `id ${id} is already used by an item scene script ${sid} does not own`
      return failure('DIRECTOR_SCRIPT_CONFLICT', `cameras[${p.index}]: ${who}; give the script camera a new id`, camDetails(p))
    }
    if (!force && deletedBy.get(id) === 'studio') {
      camState.set(id, 'gone')
      skipped.push({ kind: 'camera', id, reason: 'deleted-in-studio' })
    } else camState.set(id, 'create')
  }
  for (const n of staged.content.nodes) {
    if (n?.type === 'camera' && mine(n) && !camState.has(n.id)) {
      warnings.push({
        code: 'SCRIPT_CAMERA_DROPPED',
        message: `camera ${n.id} is no longer in scene script ${sid}; it stays in the scene unchanged (remove it with \`node delete\`)`,
        nodeId: n.id,
        kind: 'camera',
      })
    }
  }
  const frameSpec = (p: Planned<CameraSpec>, camera: unknown, at?: string): Rec => {
    const spec: Rec = { ...(p.spec as unknown as Rec), camera }
    delete spec.id
    if (spec.at === undefined && at !== undefined) spec.at = at
    return spec
  }
  const putNode = (node: DraftNode) => {
    const k = staged.content.nodes.findIndex((n) => n?.id === node.id)
    if (k >= 0) staged.content.nodes[k] = node
    else staged.content.nodes.push(node)
  }
  // (1) missing cameras get a placeholder pose so cuts can name them; the real solve runs after the cuts exist.
  // Cameras deleted in Studio get one too, only for the cut compile, and are taken out again afterwards.
  for (const p of parsed.cameras ?? []) {
    const state = camState.get(p.ownedId)
    if (state !== 'create' && state !== 'gone') continue
    const f = compileFrame(staged, fcurves, frameSpec(p, p.ownedId), p.index, { create: true })
    if (!f.ok) return inSection(f, 'cameras', { kind: 'camera', index: p.index })
    putNode(nodeAt(f.document, p.ownedId) as DraftNode)
  }
  const keep = new Set<string>()
  const classify = (list: readonly { id: string }[], listed: Planned<unknown>[], kind: 'path' | 'line') => {
    const ids = new Set(listed.map((p) => p.ownedId))
    for (const c of list) {
      if (!mine(c)) continue
      if (!force && edited(c)) {
        keep.add(c.id)
        skipped.push({ kind, id: c.id, reason: 'edited-outside-script' })
      } else if (!ids.has(c.id)) removed.push(c.id)
    }
  }
  classify(origPaths, parsed.paths, 'path')
  classify(origLines, parsed.lines, 'line')
  // owned items the user deleted in Studio stay deleted unless forced; the script's own drops are recreated
  const live = new Set([...origPaths, ...origLines].map((c) => c.id))
  const skipPlan = new Set<string>(keep)
  const deletedInStudio = (plans: Planned<unknown>[], kind: 'path' | 'line') => {
    for (const p of plans) {
      if (live.has(p.ownedId) || force || deletedBy.get(p.ownedId) !== 'studio') continue
      skipPlan.add(p.ownedId)
      skipped.push({ kind, id: p.ownedId, reason: 'deleted-in-studio' })
    }
  }
  deletedInStudio(parsed.paths, 'path')
  deletedInStudio(parsed.lines, 'line')

  // stage without the owned items this apply rewrites, so relative targets never see the previous apply
  anim.waypointPathClips = origPaths.filter((c) => !mine(c) || keep.has(c.id))
  anim.scriptClips = origLines.filter((c) => !mine(c) || keep.has(c.id))

  // paths, in script order
  const laterPathChars = (k: number) => new Set(parsed.paths.filter((p) => p.index > k).map((p) => p.characterId))
  const compiledPaths = new Map<string, WaypointPathClip>()
  for (const p of parsed.paths) {
    if (skipPlan.has(p.ownedId)) continue
    const later = laterPathChars(p.index)
    const waypoints = Array.isArray(p.spec.waypoints) ? p.spec.waypoints : []
    waypoints.forEach((w, j) => {
      const ref = isObj(w) ? (w.to ?? (isObj(w.target) ? w.target.of : undefined)) : undefined
      if (ref === undefined) return
      const hit = findNode(staged, ref as NodeRef, { types: ['character'] })
      if (hit.ok && later.has(hit.node.id)) {
        warnings.push({
          code: 'TARGET_RESOLVED_BEFORE_ITS_PATH',
          message: `paths[${p.index}] waypoint ${j} targets ${hit.node.id}, whose path comes later in the script; it is resolved without that path (put ${hit.node.id}'s path first)`,
          index: p.index,
          waypoint: j,
          kind: 'path',
        })
      }
    })
    let ctx: TargetContext
    try {
      ctx = createTargetContext(staged, fcurves)
    } catch (err) {
      return invalid(`fcurves could not be read: ${err instanceof Error ? err.message : String(err)}`)
    }
    const r = compilePath(staged, ctx, p.spec, { clipId: p.ownedId, index: p.index, deleted })
    if (!r.ok) return inSection(r, 'paths')
    const clip = tagged(r.clip, sid)
    anim.waypointPathClips = [...anim.waypointPathClips, clip]
    compiledPaths.set(clip.id, clip)
    resolved.push(r.resolved)
  }

  // cuts: the whole list into sequence <sid>; any change to its clips (Studio trim, insert, delete) = edited
  let finalSeq: EditSequence | null = oldSeq ?? null
  const oldCuts = (Array.isArray(oldSeq?.clips) ? oldSeq.clips : []) as DirectorCut[]
  const seqTag = (oldSeq as (EditSequence & { director?: unknown }) | undefined)?.director
  const seqEdited = !!oldSeq && isObj(seqTag) && seqTag.written !== ownedHash(oldSeq.clips)
  const keepSeq = seqEdited && !force
  if (keepSeq) skipped.push({ kind: 'cuts', id: sid, reason: 'edited-outside-script' })
  if (parsed.hasCuts) {
    const specs = parsed.cuts.map((p) => {
      const spec = { ...(p.spec as unknown as Rec) }
      delete spec.id
      return spec as unknown as CutSpec
    })
    const r = compileCuts(staged, specs, { idFor: (_, k) => parsed.cuts[k].ownedId, deleted, sequenceId: sid })
    if (!r.ok) return inSection(r, 'cuts')
    if (!keepSeq) {
      const clips = r.cuts.map((c) => tagged(c, sid))
      const seq = { id: sid, name: parsed.title ?? sid, clips, director: { scriptId: sid, written: ownedHash(clips) } }
      if (!staged.content.editorial) {
        staged.content.editorial = { version: 1, activeSequenceId: sid, sequences: [seq] }
      } else {
        const ed = staged.content.editorial
        const at = ed.sequences.findIndex((s) => s?.id === sid)
        if (at >= 0) ed.sequences[at] = seq
        else ed.sequences.push(seq)
        if (parsed.activate) ed.activeSequenceId = sid
      }
      const fresh = new Set(clips.map((c) => c.id))
      removed.push(...oldCuts.filter((c) => !fresh.has(c.id)).map((c) => c.id))
      finalSeq = seq
      resolved.push(...r.resolved)
    }
  } else if (oldSeq && !keepSeq) {
    const ed = staged.content.editorial as NonNullable<DirectorDocument['content']['editorial']>
    ed.sequences = ed.sequences.filter((s) => s?.id !== sid)
    if (ed.sequences.length === 0) delete staged.content.editorial
    else if (ed.activeSequenceId === sid) ed.activeSequenceId = ed.sequences[0].id
    removed.push(...oldCuts.map((c) => c.id), sid)
    finalSeq = null
  }

  // cameras deleted in Studio stay deleted: their placeholders go, and cuts the script writes must not use them
  const seqCuts = (finalSeq?.clips ?? []) as DirectorCut[]
  for (const p of parsed.cameras ?? []) {
    if (camState.get(p.ownedId) !== 'gone') continue
    staged.content.nodes = staged.content.nodes.filter((n) => n?.id !== p.ownedId)
    const user = finalSeq !== oldSeq ? seqCuts.find((c) => c.cameraNodeId === p.ownedId) : undefined
    if (user) {
      return failure(
        'DIRECTOR_SCRIPT_CONFLICT',
        `cameras[${p.index}]: camera ${p.ownedId} was deleted in Studio but cut ${user.id} uses it; re-apply with --force to recreate it, or drop the camera and its cuts from the script`,
        { ...camDetails(p), cutId: user.id },
      )
    }
  }
  // (4) frame-solve the script cameras now that paths and cuts exist; `at` defaults to the camera's first cut
  for (const p of parsed.cameras ?? []) {
    const state = camState.get(p.ownedId)
    if (state !== 'create' && state !== 'solve') continue
    const starts = seqCuts.filter((c) => c.cameraNodeId === p.ownedId).map((c) => c.sourceFrameStart)
    const at = `${starts.length > 0 ? Math.min(...starts) : tl.frameStart}f`
    const f = compileFrame(staged, fcurves, frameSpec(p, { node: p.ownedId }, at), p.index, { create: false })
    if (!f.ok) return inSection(f, 'cameras', { kind: 'camera', index: p.index })
    putNode(tagged(nodeAt(f.document, p.ownedId) as DraftNode, sid))
    resolved.push({ ...f.resolved, created: state === 'create' })
    for (const w of f.warnings) warnings.push({ ...w, index: p.index, kind: 'camera' })
  }
  // moves of the written cuts must compile (subject, next size), like `director move`; the final sync bakes them
  if (finalSeq && finalSeq !== oldSeq) {
    let sampler: SubjectSampler | null = null
    for (let k = 0; k < seqCuts.length; k++) {
      const cut = seqCuts[k]
      const kind = cut.director?.shot?.move
      if (kind === undefined || kind === 'static') continue
      try {
        sampler ??= createSubjectSampler(staged, fcurves)
      } catch (err) {
        return invalid(`fcurves could not be read: ${err instanceof Error ? err.message : String(err)}`)
      }
      const c = compileCutMove(sampler, cut, { sequenceId: sid, fps, fcurves })
      if (!c.ok) return failure(c.code, `cuts: cut ${k}: ${c.message}`, { section: 'cuts', kind: 'cut', index: k, cutId: cut.id })
    }
  }

  // lines
  const compiledLines = new Map<string, ScriptClip>()
  for (const p of parsed.lines) {
    if (skipPlan.has(p.ownedId)) continue
    const r = compileLine(staged, p.spec, { clipId: p.ownedId, index: p.index, deleted })
    if (!r.ok) return inSection(r, 'script')
    const clip = tagged(r.clip, sid)
    anim.scriptClips = [...anim.scriptClips, clip]
    compiledLines.set(clip.id, clip)
    resolved.push(r.resolved)
  }

  // final arrays keep the previous order (replaced in place, new items appended)
  const finalPaths = mergeOwned(origPaths, compiledPaths, mine, keep)
  const finalLines = mergeOwned(origLines, compiledLines, mine, keep)
  if (doc.content.timeline.animation.waypointPathClips !== undefined || finalPaths.length > 0) anim.waypointPathClips = finalPaths
  else delete anim.waypointPathClips
  if (doc.content.timeline.animation.scriptClips !== undefined || finalLines.length > 0) anim.scriptClips = finalLines
  else delete anim.scriptClips

  // (6) one move sync: clips of script cuts carry the script id; --force reaches only the script's own cuts
  const finalCuts = (finalSeq && mine(finalSeq) ? finalSeq.clips : []) as DirectorCut[]
  const scriptCutIds = new Map(finalCuts.map((c) => [c.id, sid]))
  let sync: SyncResult
  try {
    sync = syncCameraMoves(staged, fcurves, {
      force: false,
      ...(force ? { forceCutIds: new Set(scriptCutIds.keys()) } : {}),
      deleted: opts.deleted,
      scriptCutIds,
    })
  } catch (err) {
    return invalid(`fcurves could not be read: ${err instanceof Error ? err.message : String(err)}`)
  }
  const out = sync.document

  // (7) lock (05.1 D-04): after the move sync, so a camera this script locks still compiled its moves on this apply
  // (later applies skip it, camera-locked). Lock only, unowned: never unlocks, nothing in owned / skipped.
  const lockWritten: string[] = []
  if (parsed.lock) {
    const ids = new Set(parsed.lock.ids)
    if (parsed.lock.allProps) for (const id of lockTargetIds(out.content.nodes, 'props', true)) ids.add(id)
    const nodes: { id: string; name?: string; type: string }[] = []
    for (const n of out.content.nodes) {
      if (!ids.has(n.id) || n.locked === true) continue
      n.locked = true
      lockWritten.push(n.id)
      nodes.push(typeof n.name === 'string' && n.name !== '' ? { id: n.id, name: n.name, type: n.type } : { id: n.id, type: n.type })
    }
    if (nodes.length > 0) resolved.push({ kind: 'lock', locked: true, nodes })
  }

  const issues = newStructuralErrors(doc, out)
  if (finalSeq && out.content.editorial?.activeSequenceId !== sid && finalSeq !== oldSeq) {
    issues.push(...validateDirectorCuts(out, sid).filter((i) => i.severity === 'error'))
  }
  if (issues.length > 0) return failure('DIRECTOR_STRUCTURE_INVALID', structureMessage(issues), { issues })

  // report
  const before = new Map<string, string>()
  for (const c of [...origPaths, ...origLines, ...((oldSeq?.clips ?? []) as DirectorCut[])]) before.set(c.id, stableStringify(c))
  const finalCams = (parsed.cameras ?? []).map((p) => nodeAt(staged, p.ownedId)).filter((n): n is DraftNode => !!n && mine(n))
  for (const p of parsed.cameras ?? []) {
    const n = nodeAt(doc, p.ownedId)
    if (n) before.set(n.id, stableStringify(n))
  }
  const written = [...finalCams, ...finalPaths, ...finalLines, ...finalCuts]
    .filter((c) => mine(c) && before.get(c.id) !== stableStringify(c))
    .map((c) => c.id)
  for (const id of castTouched) {
    if (stableStringify(nodeAt(doc, id)) !== stableStringify(nodeAt(out, id))) written.push(id)
  }
  for (const id of lockWritten) if (!written.includes(id)) written.push(id)
  written.push(...sync.written)
  removed.push(...sync.removed)
  skipped.push(...sync.skipped)
  warnings.push(...sync.warnings)
  const moves = sync.moves.filter((m) => m.status !== 'none')
  return {
    ok: true,
    document: out,
    resolved,
    written,
    recreated: written.filter((id) => deleted.has(id)),
    warnings,
    ...(moves.length > 0 ? { moves } : {}),
    ...(sync.holds.written.length > 0 || sync.holds.removed.length > 0 ? { holds: sync.holds } : {}),
    skipped,
    owned: {
      paths: finalPaths.filter(mine).map((c) => c.id),
      lines: finalLines.filter(mine).map((c) => c.id),
      cuts: finalCuts.map((c) => c.id),
      sequenceId: finalSeq && mine(finalSeq) ? sid : null,
      ...(parsed.cameras ? { cameras: finalCams.map((n) => n.id) } : {}),
      ...(parsed.cast ? { cast: castOwned } : {}),
    },
    removed,
  }
}
