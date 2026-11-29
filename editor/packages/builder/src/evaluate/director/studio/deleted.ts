// Topview Director: Studio-side tombstones for the shared edit core (Pitfall 2). The camera move sync recreates a
// `<cut>__move` clip unless its id is passed as deleted by 'studio'; the browser has no store, so the Director keeps
// a baseline of tracked ids and reports the ones the user removed since then (Scene mode deletes, undo of a creation),
// minus ids the Director's own edits removed (those may be recreated by a later Director edit). Pure.
import type { DirectorDocument } from '../../../contract/types'
import { MOVE_CLIP_SUFFIX } from '../camera/bake'
import type { DeletedRef } from '../edits'

export type { DeletedRef } from '../edits'

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function idsOf(list: unknown, keep: (id: string) => boolean = () => true): string[] {
  if (!Array.isArray(list)) return []
  return list.filter((c) => isObj(c) && typeof c.id === 'string' && keep(c.id)).map((c) => (c as { id: string }).id)
}

/** Node ids, waypoint path and script clip ids, and compiled move clip ids (`<cutId>__move`). D-18 hold clips
 * (`<cutId>__hold`) are derived, never tracked, so Studio never tombstones them. */
export function trackedIds(doc: DirectorDocument): Set<string> {
  const content = doc?.content
  const anim = content?.timeline?.animation as Record<string, unknown> | undefined
  return new Set([
    ...idsOf(content?.nodes),
    ...idsOf(anim?.waypointPathClips),
    ...idsOf(anim?.scriptClips),
    ...idsOf(anim?.cameraMotionClips, (id) => id.endsWith(MOVE_CLIP_SUFFIX)),
  ])
}

const byId = (a: DeletedRef, b: DeletedRef): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** (baseline - trackedIds(doc)) - directorRemoved, each by 'studio', sorted by id. */
export function localDeletedRefs(
  baseline: ReadonlySet<string>,
  doc: DirectorDocument,
  directorRemoved: ReadonlySet<string>,
): DeletedRef[] {
  const live = trackedIds(doc)
  const out: DeletedRef[] = []
  for (const id of baseline) if (!live.has(id) && !directorRemoved.has(id)) out.push({ id, by: 'studio' })
  return out.sort(byId)
}

/** Server tombstones plus local deletes, one entry per id ('studio' wins), sorted by id. */
export function mergeDeletedRefs(server: readonly DeletedRef[], local: readonly DeletedRef[]): DeletedRef[] {
  const out = new Map<string, DeletedRef>()
  for (const ref of [...server, ...local]) {
    if (!isObj(ref) || typeof ref.id !== 'string') continue
    const prev = out.get(ref.id)
    if (!prev || ref.by === 'studio') out.set(ref.id, { id: ref.id, by: ref.by === 'studio' ? 'studio' : 'cli' })
  }
  return [...out.values()].sort(byId)
}
