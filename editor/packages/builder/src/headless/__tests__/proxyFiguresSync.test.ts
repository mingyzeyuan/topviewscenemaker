import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import { test } from 'vitest'
import type { DirectorDocument } from '../../contract/types'
import { characterColors } from '../../evaluate/director/colors'
import { PROXY_GROUP_NAME, installProxyFigures, probeProxyFigures, syncProxyFigures } from '../proxyFigures'

// Topview Director 05.1-03 (D-06): the Studio capsule view's reversible, idempotent proxy figures. Plain three, no
// renderer. installProxyFigures (the export path) keeps its one-way behaviour.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)

const IDS = ['tietou_liu', 'zhanggui'] as const

function fixture(): DirectorDocument {
  const doc = JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
  const zhang = doc.content.nodes.find((n) => n.id === 'zhanggui') as unknown as { director: Record<string, unknown> }
  zhang.director = { ...zhang.director, color: { hex: '#E0379B', name: 'pink' } }
  return doc
}

/** Two character roots with two meshes each; tietou_liu's second mesh is hidden before any call. */
function stage(): { scene: THREE.Scene; meshes: Record<string, THREE.Mesh[]> } {
  const scene = new THREE.Scene()
  const meshes: Record<string, THREE.Mesh[]> = {}
  for (const id of IDS) {
    const root = new THREE.Group()
    root.name = id
    root.userData.isRiggedCharacter = true
    const inner = new THREE.Group()
    const a = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    const b = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    inner.add(b)
    root.add(a, inner)
    scene.add(root)
    meshes[id] = [a, b]
  }
  meshes.tietou_liu[1].visible = false
  return { scene, meshes }
}

const proxiesOf = (scene: THREE.Scene, id: string): THREE.Object3D[] =>
  scene.getObjectByName(id)!.children.filter((c) => c.name === PROXY_GROUP_NAME)

test('on: one proxy per root in the identity colour, real meshes hidden; a repeat call rebuilds nothing', () => {
  const doc = fixture()
  const { scene, meshes } = stage()
  assert.deepEqual(syncProxyFigures(scene, doc, true), { proxies: 2, changed: true })
  const colors = characterColors(doc)
  assert.equal(colors.get('zhanggui')?.source, 'set')
  for (const probe of probeProxyFigures(scene, doc)) {
    assert.equal(probe.proxies, 1, probe.nodeId)
    assert.equal(probe.visibleMeshes, 0, probe.nodeId)
    assert.equal(probe.bodyColor, colors.get(probe.nodeId)?.hex, probe.nodeId)
  }
  assert.equal(probeProxyFigures(scene, doc).find((p) => p.nodeId === 'zhanggui')?.bodyColor, '#E0379B')
  for (const id of IDS) for (const mesh of meshes[id]) assert.equal(mesh.visible, false)

  const first = IDS.map((id) => proxiesOf(scene, id)[0])
  assert.deepEqual(syncProxyFigures(scene, doc, true), { proxies: 2, changed: false })
  IDS.forEach((id, i) => assert.ok(proxiesOf(scene, id)[0] === first[i], id))
})

test('a colour change rebuilds only that proxy', () => {
  const doc = fixture()
  const { scene } = stage()
  syncProxyFigures(scene, doc, true)
  const [liu, zhang] = IDS.map((id) => proxiesOf(scene, id)[0])
  const node = doc.content.nodes.find((n) => n.id === 'zhanggui') as unknown as { director: Record<string, unknown> }
  node.director = { ...node.director, color: { hex: '#1E9E46', name: 'green' } }
  assert.deepEqual(syncProxyFigures(scene, doc, true), { proxies: 2, changed: true })
  assert.ok(proxiesOf(scene, 'tietou_liu')[0] === liu)
  assert.equal(proxiesOf(scene, 'zhanggui').length, 1)
  assert.ok(proxiesOf(scene, 'zhanggui')[0] !== zhang)
  assert.equal(probeProxyFigures(scene, doc).find((p) => p.nodeId === 'zhanggui')?.bodyColor, '#1E9E46')
})

test('off: no proxies, the meshes it hid are visible again, the mesh hidden before stays hidden', () => {
  const doc = fixture()
  const { scene, meshes } = stage()
  syncProxyFigures(scene, doc, true)
  assert.deepEqual(syncProxyFigures(scene, doc, false), { proxies: 0, changed: true })
  for (const id of IDS) assert.equal(proxiesOf(scene, id).length, 0)
  assert.equal(meshes.tietou_liu[0].visible, true)
  assert.equal(meshes.tietou_liu[1].visible, false)
  assert.equal(meshes.zhanggui[0].visible, true)
  assert.equal(meshes.zhanggui[1].visible, true)
  for (const id of IDS) for (const mesh of meshes[id]) assert.equal(mesh.userData.t3dProxyHidden, undefined)
  assert.deepEqual(syncProxyFigures(scene, doc, false), { proxies: 0, changed: false })
})

test('installProxyFigures (export) still hides every mesh and adds one proxy per root', () => {
  const doc = fixture()
  const { scene, meshes } = stage()
  assert.equal(installProxyFigures(scene, doc), 2)
  assert.equal(installProxyFigures(scene, doc), 2)
  for (const id of IDS) {
    assert.equal(proxiesOf(scene, id).length, 1)
    for (const mesh of meshes[id]) assert.equal(mesh.visible, false)
  }
})
