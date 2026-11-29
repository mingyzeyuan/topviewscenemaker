// Topview Director: reference bindings and their numbering for export (EXP-03, D-09, D-10, RESEARCH Pattern 5).
// Bindings live on the document: characters and props in node.director.reference {id, file, description}, scene
// references in content.director.references [{id, file, description}]. The CLI (04-05) writes only valid ones;
// malformed entries (no string id or file) are skipped here without throwing.
// - Bundle: every binding numbered 1..m: scene refs (stored order), then nodes by first visible frame across all
//   shots, then node order; bindings never seen keep binding order at the end.
// - Segment (D-10): only the refs the segment needs, numbered 1..k: scene refs, then bound characters/props seen in
//   the segment's shots by first visible frame, then node order. More than profile.maxRefs refuses
//   (EXPORT_REFS_OVER_LIMIT); a visible character without a binding is a warning (CHARACTER_REFERENCE_MISSING) and
//   the prompt calls it "a person". Pure.
// - Plates (D-15, 04-17): with a plates plan, the segment's plates come right after the scene refs, in cut order and
//   then the cut's own frame order (plates.ts byCut), each once; they count toward maxRefs like any picture.
import type { DirectorDocument } from '../../../contract/types'
import type { PlatePlan } from './plates'
import type { RenderProfile } from './profiles'
import type { Shot } from './shotList'

export interface ReferenceBinding {
  id: string
  file: string
  description: string
  bind: { type: 'character' | 'prop' | 'scene'; nodeId: string | null }
}

export interface NumberedReference extends ReferenceBinding {
  n: number
}

/** A bound reference image (scene, character or prop). */
export interface RefPicture {
  n: number
  picture: string
  refId: string
  plateId?: never
  bind: ReferenceBinding['bind']
}

/** An environment plate (04-17): the empty set from a cut camera at a frame. */
export interface PlatePicture {
  n: number
  picture: string
  plateId: string
  refId?: never
  bind: { type: 'plate'; cameraNodeId: string; frame: number }
}

export type SegmentPicture = RefPicture | PlatePicture

export function isPlatePicture(p: SegmentPicture): p is PlatePicture {
  return p.bind.type === 'plate'
}

/** The plates part of planPlates' result that numbering needs. */
export interface SegmentPlates {
  plates: PlatePlan[]
  byCut: Record<string, string[]>
}

export interface ReferenceMissingWarning {
  code: 'CHARACTER_REFERENCE_MISSING'
  nodeId: string
  cutId: string
}

export type SegmentPicturesResult =
  | { ok: true; pictures: SegmentPicture[]; warnings: ReferenceMissingWarning[] }
  | {
      ok: false
      code: 'EXPORT_REFS_OVER_LIMIT'
      message: string
      details: { segmentIndex: number; needed: number; maxRefs: number; refIds: string[]; plateIds?: string[] }
    }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function entryOf(raw: unknown, bind: ReferenceBinding['bind']): ReferenceBinding | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !raw.id || typeof raw.file !== 'string' || !raw.file) return null
  return { id: raw.id, file: raw.file, description: typeof raw.description === 'string' ? raw.description : '', bind }
}

/** Scene references in stored order, then character and prop bindings in node order. */
export function referenceBindings(doc: DirectorDocument): ReferenceBinding[] {
  const out: ReferenceBinding[] = []
  const director = (doc.content as { director?: unknown }).director
  const scene = isObj(director) && Array.isArray(director.references) ? director.references : []
  for (const raw of scene) {
    const b = entryOf(raw, { type: 'scene', nodeId: null })
    if (b) out.push(b)
  }
  for (const node of doc.content.nodes ?? []) {
    if (node?.type !== 'character' && node?.type !== 'prop') continue
    const nd = (node as { director?: unknown }).director
    const b = entryOf(isObj(nd) ? nd.reference : undefined, { type: node.type, nodeId: node.id })
    if (b) out.push(b)
  }
  return out
}

/** nodeId -> first visible source frame over `shots` (shots are in cut order). */
function firstSeen(shots: Shot[]): Map<string, { frame: number; cutId: string; kind: 'character' | 'prop' }> {
  const seen = new Map<string, { frame: number; cutId: string; kind: 'character' | 'prop' }>()
  for (const shot of shots) {
    for (const v of shot.visible) {
      const prev = seen.get(v.nodeId)
      if (!prev || v.firstFrame < prev.frame) seen.set(v.nodeId, { frame: v.firstFrame, cutId: shot.cutId, kind: v.kind })
    }
  }
  return seen
}

/** Scene bindings first, then node bindings seen in `shots` by first frame (ties keep binding = node order). */
function ordered(bindings: ReferenceBinding[], shots: Shot[]): { seen: ReferenceBinding[]; unseen: ReferenceBinding[] } {
  const first = firstSeen(shots)
  const scene = bindings.filter((b) => b.bind.type === 'scene')
  const nodes = bindings.filter((b) => b.bind.type !== 'scene')
  const seen = nodes
    .map((b, i) => ({ b, i, f: first.get(b.bind.nodeId!)?.frame }))
    .filter((x): x is { b: ReferenceBinding; i: number; f: number } => x.f !== undefined)
    .sort((x, y) => x.f - y.f || x.i - y.i)
    .map((x) => x.b)
  const unseen = nodes.filter((b) => !first.has(b.bind.nodeId!))
  return { seen: [...scene, ...seen], unseen }
}

/** Bundle-global numbering 1..m (every binding, unseen ones last). */
export function numberBundleReferences(bindings: ReferenceBinding[], shots: Shot[]): NumberedReference[] {
  const { seen, unseen } = ordered(bindings, shots)
  return [...seen, ...unseen].map((b, i) => ({ ...b, n: i + 1 }))
}

/** Plates of the segment's shots: cut order, then each cut's frame order; a shared plate once. */
function segmentPlates(shots: Shot[], plates: SegmentPlates | undefined): PlatePlan[] {
  if (!plates) return []
  const byId = new Map(plates.plates.map((p) => [p.id, p]))
  const out: PlatePlan[] = []
  for (const shot of shots) {
    for (const id of plates.byCut[shot.cutId] ?? []) {
      const plate = byId.get(id)
      if (plate && !out.includes(plate)) out.push(plate)
    }
  }
  return out
}

/** The references one segment needs, numbered <Picture 1..k> inside it (D-10): scene refs, plates, then nodes. */
export function segmentPictures(
  segmentIndex: number,
  shots: Shot[],
  bindings: ReferenceBinding[],
  profile: RenderProfile,
  plates?: SegmentPlates,
): SegmentPicturesResult {
  const { seen } = ordered(bindings, shots)
  const scene = seen.filter((b) => b.bind.type === 'scene')
  const nodes = seen.filter((b) => b.bind.type !== 'scene')
  const plated = segmentPlates(shots, plates)
  const needed = seen.length + plated.length
  const bound = new Set(bindings.map((b) => b.bind.nodeId).filter((id): id is string => id !== null))
  const warnings: ReferenceMissingWarning[] = []
  for (const [nodeId, at] of firstSeen(shots)) {
    if (at.kind === 'character' && !bound.has(nodeId)) warnings.push({ code: 'CHARACTER_REFERENCE_MISSING', nodeId, cutId: at.cutId })
  }
  if (profile.maxRefs !== null && needed > profile.maxRefs) {
    const fix = plated.length > 0 ? ', or export with fewer plates (--plates first or none)' : ''
    return {
      ok: false,
      code: 'EXPORT_REFS_OVER_LIMIT',
      message:
        `segment ${segmentIndex} needs ${needed} reference images but the ${profile.id} profile allows ` +
        `${profile.maxRefs}: shorten the segment (--max), split a cut, or remove a binding with \`director ref-remove\`${fix}`,
      details: {
        segmentIndex,
        needed,
        maxRefs: profile.maxRefs,
        refIds: seen.map((b) => b.id),
        ...(plated.length > 0 ? { plateIds: plated.map((p) => p.id) } : {}),
      },
    }
  }
  const pictureAt = (i: number): string => profile.refSyntax.split('{n}').join(String(i + 1))
  const refPicture = (b: ReferenceBinding, i: number): RefPicture => ({ n: i + 1, picture: pictureAt(i), refId: b.id, bind: b.bind })
  const pictures: SegmentPicture[] = [
    ...scene.map((b, i) => refPicture(b, i)),
    ...plated.map((p, j): PlatePicture => {
      const i = scene.length + j
      return { n: i + 1, picture: pictureAt(i), plateId: p.id, bind: { type: 'plate', cameraNodeId: p.cameraNodeId, frame: p.frame } }
    }),
    ...nodes.map((b, j) => refPicture(b, scene.length + plated.length + j)),
  ]
  return { ok: true, pictures, warnings }
}
