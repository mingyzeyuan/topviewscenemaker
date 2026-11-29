// Topview Director (Phase 9 D-10): props and inner groups are children of their parent group's object, so moving
// the group moves them; cycles are safe; runtime adds in either order and group removal keep the parenting.
import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import * as THREE from 'three'
import type { DraftNode } from '../../../contract/types'
import type { AssetLoader } from '../../io/AssetLoader'
import { buildGroupInstance } from '../GroupObject'
import { addRuntimeNode, removeNode } from '../ObjectFactory'
import { buildPrimitiveInstance } from '../PrimitiveObject'
import { attachProp } from '../PropObject'
import { parentUnderGroups } from '../groupParenting'
import type { StageGraph } from '../graph'

function node(id: string, type: DraftNode['type'], x = 0, parentId?: string): DraftNode {
  return {
    id,
    type,
    name: id,
    visible: true,
    locked: false,
    parentId,
    transform: {
      position: { x, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    ...(type === 'primitive' ? { primitive: { kind: 'BoxGeometry', parameters: {} } } : {}),
  } as DraftNode
}

function makeGraph(nodes: DraftNode[]): StageGraph {
  const graph = {
    scene: new THREE.Scene(),
    groups: new Map(),
    props: new Map(),
    primitives: new Map(),
    nodeById: new Map(nodes.map((n) => [n.id, n])),
    cameras: new Map(),
    characters: new Map(),
    pathNodes: new Map(),
    snapshot: new Map(),
    doc: null,
    invalidate: () => {},
  }
  return graph as unknown as StageGraph
}

function worldX(obj: THREE.Object3D): number {
  obj.updateWorldMatrix(true, false)
  return new THREE.Vector3().setFromMatrixPosition(obj.matrixWorld).x
}

const propRoot = () => new THREE.Group()

describe('parentUnderGroups (D-10)', () => {
  it('puts props and inner groups under their group; moving the group moves them', () => {
    const nodes = [node('W', 'group'), node('G', 'group', 2, 'W'), node('P', 'primitive', 0, 'G'), node('R', 'prop', 5, 'W')]
    const graph = makeGraph(nodes)
    attachProp(graph, nodes[3], propRoot())
    buildGroupInstance(graph, nodes[0])
    buildGroupInstance(graph, nodes[1])
    parentUnderGroups(graph, nodes)
    buildPrimitiveInstance(graph, nodes[2])
    const [W, G, P, R] = [graph.groups.get('W')!, graph.groups.get('G')!, graph.primitives.get('P')!, graph.props.get('R')!]
    assert.equal(R.parent, W)
    assert.equal(G.parent, W)
    assert.equal(P.parent, G)
    assert.equal(worldX(R), 5)
    const before = [worldX(R), worldX(G), worldX(P)]
    W.position.x += 1
    assert.deepEqual([worldX(R), worldX(G), worldX(P)], before.map((x) => x + 1))
  })

  it('leaves a parentId cycle and a non-group parent under the scene', () => {
    const nodes = [node('A', 'group', 0, 'B'), node('B', 'group', 0, 'A'), node('C', 'character'), node('R', 'prop', 0, 'C')]
    const graph = makeGraph(nodes)
    attachProp(graph, nodes[3], propRoot())
    buildGroupInstance(graph, nodes[0])
    buildGroupInstance(graph, nodes[1])
    assert.doesNotThrow(() => parentUnderGroups(graph, nodes))
    assert.equal(graph.groups.get('A')!.parent, graph.scene)
    assert.equal(graph.groups.get('B')!.parent, graph.scene)
    assert.equal(graph.props.get('R')!.parent, graph.scene)
  })

  it('keeps the parenting through runtime adds and a group removal', async () => {
    const prop = node('R', 'prop', 3, 'G')
    const group = node('G', 'group', 1)
    const graph = makeGraph([prop])
    attachProp(graph, prop, propRoot())
    const R = graph.props.get('R')!
    assert.equal(R.parent, graph.scene)
    assert.equal(await addRuntimeNode(graph, {} as AssetLoader, group), true)
    assert.equal(R.parent, graph.groups.get('G'))
    assert.equal(worldX(R), 4)
    removeNode(graph, 'G')
    assert.equal(R.parent, graph.scene)
    assert.equal(R.position.x, 3)
    assert.equal(graph.props.get('R'), R)
  })
})
