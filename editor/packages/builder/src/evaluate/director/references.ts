// Topview Director: drop director clips owned by deleted nodes and clear references to them (SCRP-05).
// Mutates the document in place, like StudioSession.deleteNodes does for the other clip arrays.
import type { DirectorDocument, WaypointFacing } from '../../contract/types'

function refersTo(facing: WaypointFacing | undefined, deleted: ReadonlySet<string>): boolean {
  return facing?.kind === 'node' && deleted.has(facing.nodeId)
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function moveSubjectOf(clip: unknown): string | undefined {
  const director = isObj(clip) ? clip.director : undefined
  return isObj(director) && typeof director.subject === 'string' ? director.subject : undefined
}

/** The move clip id a D-18 hold clip belongs to. */
function holdOf(clip: unknown): string | undefined {
  const director = isObj(clip) ? clip.director : undefined
  return isObj(director) && typeof director.holdOf === 'string' ? director.holdOf : undefined
}

/** node.director.framing.request names a deleted node as a subject or as the over-the-shoulder node. */
function framingNames(framing: unknown, deleted: ReadonlySet<string>): boolean {
  const request = isObj(framing) ? framing.request : undefined
  if (!isObj(request)) return false
  const subjects = Array.isArray(request.subjects) ? request.subjects : []
  return subjects.some((s) => typeof s === 'string' && deleted.has(s)) || (typeof request.over === 'string' && deleted.has(request.over))
}

/** Returns true when anything changed. Absent arrays stay absent. */
export function pruneDirectorReferences(doc: DirectorDocument, deleted: ReadonlySet<string>): boolean {
  const anim = doc.content?.timeline?.animation
  if (!anim || deleted.size === 0) return false
  let changed = false

  if (Array.isArray(anim.scriptClips)) {
    const kept = anim.scriptClips.filter((c) => !deleted.has(c.target.nodeId))
    if (kept.length !== anim.scriptClips.length) {
      anim.scriptClips = kept
      changed = true
    }
    for (const clip of kept) {
      if (clip.addressee !== undefined && deleted.has(clip.addressee)) {
        delete clip.addressee
        changed = true
      }
    }
  }

  // camera moves (03.1-06): compiled move clips bound to a deleted subject go; the cut's shot.move note stays.
  // D-18 (05-25): the hold of every dropped move clip goes with it.
  if (Array.isArray(anim.cameraMotionClips)) {
    const dropped = new Set(anim.cameraMotionClips.filter((c) => deleted.has(moveSubjectOf(c) ?? '')).map((c) => c?.id))
    const kept = anim.cameraMotionClips.filter((c) => !deleted.has(moveSubjectOf(c) ?? '') && !dropped.has(holdOf(c) ?? ''))
    if (kept.length !== anim.cameraMotionClips.length) {
      anim.cameraMotionClips = kept
      changed = true
    }
  }
  for (const sequence of doc.content.editorial?.sequences ?? []) {
    for (const cut of sequence.clips ?? []) {
      const move = (cut as { director?: { move?: { subject?: unknown; aim?: unknown } } }).director?.move
      if (!isObj(move)) continue
      if (typeof move.subject === 'string' && deleted.has(move.subject)) {
        delete move.subject
        changed = true
      }
      if (typeof move.aim === 'string' && deleted.has(move.aim)) {
        delete move.aim
        changed = true
      }
    }
  }
  for (const node of doc.content.nodes ?? []) {
    const holder = node as { type?: string; director?: Record<string, unknown> }
    if (holder.type !== 'camera' || !isObj(holder.director) || !framingNames(holder.director.framing, deleted)) continue
    delete holder.director.framing
    if (Object.keys(holder.director).length === 0) delete holder.director
    changed = true
  }

  if (Array.isArray(anim.waypointPathClips)) {
    const kept = anim.waypointPathClips.filter((c) => !deleted.has(c.target.nodeId))
    if (kept.length !== anim.waypointPathClips.length) {
      anim.waypointPathClips = kept
      changed = true
    }
    for (const clip of kept) {
      if (refersTo(clip.startFacing, deleted)) {
        delete clip.startFacing
        changed = true
      }
      for (const wp of clip.waypoints ?? []) {
        if (refersTo(wp.facing, deleted)) {
          delete wp.facing
          changed = true
        }
      }
    }
  }
  return changed
}
