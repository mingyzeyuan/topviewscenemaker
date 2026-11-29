// Topview Director: the lock rules for Studio picking and the bulk lock (Phase 5.1 D-01..D-03). A node is
// pick-locked when it or any parentId ancestor (a group) has the upstream `locked` flag, so a viewport click passes
// through it and a marquee skips it (D-01, D-02). "Lock all props" covers props and primitives only (D-03), never
// characters, cameras, groups or paths; "Unlock all" covers every node. Pure.
import type { DraftNode } from '../../../contract/types'

/** D-03: the node types "Lock all props" locks. */
export const PROP_LOCK_TYPES = ['prop', 'primitive'] as const

export type LockNode = Pick<DraftNode, 'id' | 'locked'> & { parentId?: string }

const MAX_DEPTH = 64

/** True when the node or one of its ancestors is locked. Unknown ids are not locked; a parentId cycle ends. */
export function isPickLocked(lookup: (id: string) => LockNode | undefined, id: string): boolean {
  const seen = new Set<string>()
  let current: string | undefined = id
  while (current !== undefined && !seen.has(current) && seen.size < MAX_DEPTH) {
    seen.add(current)
    const node = lookup(current)
    if (!node) return false
    if (node.locked === true) return true
    current = node.parentId
  }
  return false
}

/** Ids, in node order, of the nodes in scope whose `locked` differs from `locked`; [] when nothing would change. */
export function lockTargetIds(
  nodes: readonly Pick<DraftNode, 'id' | 'type' | 'locked'>[],
  scope: 'props' | 'all',
  locked: boolean,
): string[] {
  const types: readonly string[] = PROP_LOCK_TYPES
  return nodes
    .filter((node) => (scope === 'all' || types.includes(node.type)) && Boolean(node.locked) !== locked)
    .map((node) => node.id)
}
