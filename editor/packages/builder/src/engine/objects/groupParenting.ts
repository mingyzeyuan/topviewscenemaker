// Topview Director (Phase 9 D-10): props and groups follow their parent group, as primitives already do
// (PrimitiveObject adds a primitive to its group's THREE.Group). A node's transform stays local to its parent group,
// so a group with an identity transform changes no world position, and moving a group moves everything under it.
// Parenting is skipped when the parent chain loops back to the child (cycle-safe, like isPickLocked).
import type * as THREE from 'three'
import type { DraftNode } from '../../contract/types'
import type { StageGraph } from './graph'

function trackedObject(graph: StageGraph, id: string): THREE.Object3D | undefined {
  return graph.props.get(id) ?? graph.primitives.get(id) ?? graph.groups.get(id)
}

/** The parent group's object, or null when there is none or its parent chain reaches the child (cycle). */
function parentGroupOf(graph: StageGraph, node: DraftNode): THREE.Group | null {
  const parentId = node.parentId
  if (!parentId) return null
  const parent = graph.groups.get(parentId)
  if (!parent) return null
  const seen = new Set<string>()
  for (let id: string | undefined = parentId; id; id = graph.nodeById.get(id)?.parentId) {
    if (id === node.id || seen.has(id)) return null
    seen.add(id)
  }
  return parent
}

/** Put one prop, primitive or group object under its parent group (no-op without one). */
export function attachToParentGroup(graph: StageGraph, node: DraftNode, obj: THREE.Object3D): void {
  const parent = parentGroupOf(graph, node)
  if (parent && obj.parent !== parent) parent.add(obj)
}

/** After load: every prop and group whose parentId is a group becomes a child of that group's object. */
export function parentUnderGroups(graph: StageGraph, nodes: readonly DraftNode[]): void {
  for (const node of nodes) {
    if (node.type !== 'prop' && node.type !== 'group') continue
    const obj = node.type === 'prop' ? graph.props.get(node.id) : graph.groups.get(node.id)
    if (obj) attachToParentGroup(graph, node, obj)
  }
}

/** A group added at runtime takes the existing prop / primitive / group objects whose parentId is that group. */
export function adoptChildren(graph: StageGraph, groupId: string): void {
  for (const node of graph.nodeById.values()) {
    if (node.parentId !== groupId) continue
    const obj = trackedObject(graph, node.id)
    if (obj) attachToParentGroup(graph, node, obj)
  }
}

/** Before a group is removed: its tracked child objects go back to the scene with their local transform kept. */
export function releaseChildren(graph: StageGraph, groupId: string): void {
  const group = graph.groups.get(groupId)
  if (!group) return
  for (const child of [...group.children]) {
    if (trackedObject(graph, child.name) === child) graph.scene.add(child)
  }
}
