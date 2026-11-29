import assert from 'node:assert/strict'
import * as THREE from 'three'
import { test } from 'vitest'
import type { DirectorDocument } from '../../contract/types'
import { applyEnvironment } from '../../engine/objects/environment'
import type { StageGraph } from '../../engine/objects/graph'
import { CLAY_COLOR, installClayProps } from '../clayProps'

// Topview Director 10-02 (D-08, D-13): the clay export swaps every prop and primitive mesh to one matte grey,
// leaves label sprites and characters alone, and survives the engine's per-evaluate tint pass. Plain three, no WebGL.

test('installClayProps: props and primitives go clay, sprites and characters keep theirs, tint pass keeps clay', () => {
  const textured = new THREE.MeshStandardMaterial({ color: '#ff0000', map: new THREE.Texture() })
  const propMesh = new THREE.Mesh(new THREE.BoxGeometry(), textured)
  propMesh.userData.t3dTint = true
  const label = new THREE.Sprite(new THREE.SpriteMaterial())
  const labelMaterial = label.material
  const propRoot = new THREE.Group()
  propRoot.add(propMesh, label)
  const primitive = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: '#00ff00' }))
  primitive.userData.t3dTint = true
  const characterMaterial = new THREE.MeshStandardMaterial({ color: '#e0379b' })
  const characterMesh = new THREE.Mesh(new THREE.BoxGeometry(), characterMaterial)
  const characterRoot = new THREE.Group()
  characterRoot.add(characterMesh)
  const scene = new THREE.Scene()
  scene.add(propRoot, primitive, characterRoot)
  const props = new Map<string, THREE.Object3D>([['box', propRoot]])
  const primitives = new Map<string, THREE.Mesh>([['cube', primitive]])

  assert.equal(installClayProps({ props, primitives }), 2)
  for (const mesh of [propMesh, primitive]) {
    const mat = mesh.material as THREE.MeshStandardMaterial
    assert.equal(`#${mat.color.getHexString()}`, CLAY_COLOR)
    assert.equal(mat.map, null)
    assert.equal(mesh.userData.t3dTint, false)
  }
  assert.equal(CLAY_COLOR, '#cccccc')
  assert.equal(label.material, labelMaterial)
  assert.equal(characterMesh.material, characterMaterial)

  // the engine's tint pass with red / blue node colours must not repaint the clay
  const doc = {
    content: {
      environment: {},
      nodes: [
        { id: 'box', name: 'box', prop: { appearance: { color: '#ff0000' } } },
        { id: 'cube', name: 'cube', primitive: { appearance: { color: '#0000ff' } } },
      ],
    },
  } as unknown as DirectorDocument
  const graph = { scene, doc, characters: new Map(), props, primitives } as unknown as StageGraph
  applyEnvironment(graph)
  for (const mesh of [propMesh, primitive]) {
    assert.equal(`#${(mesh.material as THREE.MeshStandardMaterial).color.getHexString()}`, CLAY_COLOR)
  }
})
