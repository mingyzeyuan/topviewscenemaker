import assert from 'node:assert/strict'
import * as THREE from 'three'
import { test } from 'vitest'
import { EDITOR_LAYER } from '../../core/Layers'
import { DirectorPathGuide, pathGuideHostOf, type PathGuideView } from '../pathGuide'

// Topview Director (D-03, PATH-04): waypoint paths as floor lines in identity colours on the editor layer (hidden
// in camera previews and exports), reached through a duck-typed host so no upstream engine file changes.

function host() {
  const scene = new THREE.Scene()
  let invalidated = 0
  return { scene, invalidate: () => { invalidated++ }, get count() { return invalidated } }
}

const view = (clipId: string, nodeId: string, color: string, n = 3): PathGuideView => ({
  clipId,
  nodeId,
  color,
  points: Array.from({ length: n }, (_, i) => [i, 0.02, -i] as [number, number, number]),
})

function lines(scene: THREE.Scene): THREE.Line[] {
  const out: THREE.Line[] = []
  scene.traverse((o) => {
    if ((o as THREE.Line).isLine) out.push(o as THREE.Line)
  })
  return out
}

test('pathGuideHostOf: only objects with scene.add/remove and invalidate()', () => {
  assert.equal(pathGuideHostOf({}), null)
  assert.equal(pathGuideHostOf(null), null)
  assert.equal(pathGuideHostOf({ scene: {}, invalidate() {} }), null)
  assert.equal(pathGuideHostOf({ scene: new THREE.Scene() }), null)
  const h = { scene: new THREE.Scene(), invalidate() {} }
  assert.equal(pathGuideHostOf(h), h)
})

test('update: one line per view on the editor layer in its colour; fewer views dispose the rest', () => {
  const h = host()
  const guide = new DirectorPathGuide(h)
  guide.update([view('a', 'liu', '#1F5FE0'), view('b', 'zhang', '#D92B2B')], { selectedNodeId: null, visible: true })
  const two = lines(h.scene)
  assert.equal(two.length, 2)
  const colors = two.map((l) => `#${(l.material as THREE.LineBasicMaterial).color.getHexString().toUpperCase()}`).sort()
  assert.deepEqual(colors, ['#1F5FE0', '#D92B2B'])
  h.scene.traverse((o) => {
    if (o !== h.scene) assert.equal(o.layers.mask, 1 << EDITOR_LAYER, `${o.name} on the editor layer only`)
  })
  assert.equal(two[0].geometry.getAttribute('position').count, 3)
  const gone = two.find((l) => l.name.endsWith(':b'))!
  let disposed = false
  gone.geometry.addEventListener('dispose', () => { disposed = true })
  guide.update([view('a', 'liu', '#1F5FE0', 5)], { selectedNodeId: null, visible: true })
  const one = lines(h.scene)
  assert.equal(one.length, 1)
  assert.equal(disposed, true)
  assert.equal(one[0].geometry.getAttribute('position').count, 5, 'new points replace the geometry')
  assert.ok(h.count >= 2)
})

test('update: visible false hides all; selected line drawn above the others with a floor ribbon', () => {
  const h = host()
  const guide = new DirectorPathGuide(h)
  guide.update([view('a', 'liu', '#1F5FE0'), view('b', 'zhang', '#D92B2B')], { selectedNodeId: 'zhang', visible: true })
  const [a, b] = ['a', 'b'].map((id) => lines(h.scene).find((l) => l.name.endsWith(`:${id}`))!)
  assert.ok(b.renderOrder > a.renderOrder)
  assert.ok((b.material as THREE.LineBasicMaterial).opacity > (a.material as THREE.LineBasicMaterial).opacity)
  const ribbons: THREE.Mesh[] = []
  h.scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) ribbons.push(o as THREE.Mesh)
  })
  assert.equal(ribbons.length, 1, 'only the selected path gets a ribbon')
  assert.equal(ribbons[0].geometry.getAttribute('position').count, 12, 'two quads (6 vertices each)')
  guide.update([view('a', 'liu', '#1F5FE0'), view('b', 'zhang', '#D92B2B')], { selectedNodeId: null, visible: false })
  const root = h.scene.getObjectByName('__director_path_guide__')!
  assert.equal(root.visible, false)
  guide.dispose()
  assert.equal(h.scene.getObjectByName('__director_path_guide__'), undefined)
  assert.equal(lines(h.scene).length, 0)
})
