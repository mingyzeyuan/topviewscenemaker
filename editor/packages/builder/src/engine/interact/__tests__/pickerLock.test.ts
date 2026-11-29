// Topview Director (Phase 5.1 D-01, D-02): the Picker skips locked nodes and nodes under a locked group, so a
// click passes through to the nearest unlocked node behind them, or picks nothing.
import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera } from 'three'
import type { DraftNode } from '../../../contract/types'
import { EDITOR_LAYER } from '../../core/Layers'
import type { StageGraph } from '../../objects/graph'
import { Picker } from '../Picker'

function node(id: string, type: DraftNode['type'], locked = false, parentId?: string): DraftNode {
  return {
    id,
    type,
    name: id,
    visible: true,
    locked,
    parentId,
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
  } as DraftNode
}

function viewCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera(50, 1, 0.1, 100)
  camera.position.set(0, 0.5, 5)
  camera.lookAt(0, 0.5, 0)
  camera.updateMatrixWorld(true)
  return camera
}

function box(z: number): Mesh {
  const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial())
  mesh.position.set(0, 0.5, z)
  mesh.updateMatrixWorld(true)
  return mesh
}

function graphOf(nodes: DraftNode[], primitives: [string, Mesh][], cameras: [string, unknown][] = []): StageGraph {
  return {
    characters: new Map(),
    props: new Map(),
    primitives: new Map(primitives),
    cameras: new Map(cameras),
    nodeById: new Map(nodes.map((n) => [n.id, n])),
  } as unknown as StageGraph
}

describe('locked pick click-through', () => {
  it('a locked front box passes the click to the box behind it', () => {
    const graph = graphOf(
      [node('front', 'primitive', true), node('back', 'primitive')],
      [['front', box(1)], ['back', box(-1)]],
    )
    assert.equal(new Picker(viewCamera()).pickNode(graph, 0, 0), 'back')
  })

  it('both boxes locked picks nothing', () => {
    const graph = graphOf(
      [node('front', 'primitive', true), node('back', 'primitive', true)],
      [['front', box(1)], ['back', box(-1)]],
    )
    assert.equal(new Picker(viewCamera()).pickNodeHit(graph, 0, 0), null)
  })

  it('a primitive under a locked group is skipped', () => {
    const graph = graphOf(
      [node('bench', 'group', true), node('seat', 'primitive', false, 'bench'), node('back', 'primitive')],
      [['seat', box(1)], ['back', box(-1)]],
    )
    assert.equal(new Picker(viewCamera()).pickNode(graph, 0, 0), 'back')
  })

  it('a target pick (place on, look at) may hit a locked box, but never a hidden one', () => {
    const graph = graphOf(
      [node('front', 'primitive', true), node('back', 'primitive')],
      [['front', box(1)], ['back', box(-1)]],
    )
    const picker = new Picker(viewCamera())
    assert.equal(picker.pickNodeHit(graph, 0, 0, { includeLocked: true })?.id, 'front')
    const hidden = graphOf(
      [{ ...node('front', 'primitive', true), visible: false }, node('back', 'primitive')],
      [['front', box(1)], ['back', box(-1)]],
    )
    assert.equal(picker.pickNodeHit(hidden, 0, 0, { includeLocked: true })?.id, 'back')
  })

  it('a locked camera gizmo is skipped', () => {
    const mesh = box(0)
    mesh.layers.set(EDITOR_LAYER)
    const gizmo = { gizmo: { group: { visible: true }, pickTargets: [mesh] } }
    const picker = new Picker(viewCamera())
    const locked = graphOf([node('cam', 'camera', true)], [], [['cam', gizmo]])
    assert.equal(picker.pickCameraHit(locked, 0, 0), null)
    const free = graphOf([node('cam', 'camera')], [], [['cam', gizmo]])
    assert.equal(picker.pickCameraHit(free, 0, 0)?.id, 'cam')
  })
})
