// Topview Director: bulk lock / unlock for the Object panel (Phase 5.1 D-03). The same sequence as upstream
// `setNodeFlags` (libraryActions.ts), but every listed node changes under one snapshot, so "Lock all props" and
// "Unlock all" are each one undo step. Nothing to change = no undo entry.
import { snapshotDocState } from '../document/DocSnapshotCommand'
import type { StudioSession } from './StudioSession'

/** Sets `locked` on the listed nodes as one undo step; null when done or nothing changed, else a refusal code. */
export function setNodesLocked(
  session: StudioSession,
  ids: readonly string[],
  locked: boolean,
  label: string,
): string | null {
  if (session.writeLocked) return 'write-locked'
  const doc = session.docModel.snapshot
  if (!doc) return 'no-doc'
  const wanted = new Set(ids)
  const changing = doc.content.nodes.filter((node) => wanted.has(node.id) && Boolean(node.locked) !== locked)
  if (changing.length === 0) return null
  const before = snapshotDocState(session.docModel)
  if (!before) return 'no-doc'
  for (const node of changing) node.locked = locked
  session.docModel.touch()
  session.pushDocSnapshot(label, before)
  session.engine.applyNodeVisibility()
  return null
}
