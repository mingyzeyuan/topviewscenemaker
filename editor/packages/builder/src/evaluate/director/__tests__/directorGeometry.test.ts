import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { DirectorDocument, DraftNode } from '../../../contract/types'
import {
  CHARACTER_HEIGHT,
  CHARACTER_RADIUS,
  cameraView,
  footprintExit,
  forwardOf,
  inFrame,
  nodeFootprints,
  pointInFootprint,
  rayHitsCylinder,
  rayHitsFootprint,
  rightOf,
} from '../geometry'
import type { Footprint } from '../geometry'

const TOL = 1e-12

function near(actual: number, expected: number, label: string, tol = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected}`)
}

function xf(x: number, y: number, z: number, yaw = 0) {
  return {
    position: { x, y, z },
    rotation: { x: 0, y: yaw, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
  }
}

function box(id: string, width: number, height: number, depth: number, at: [number, number, number], yaw = 0, parentId?: string): DraftNode {
  const node: DraftNode = {
    id,
    type: 'primitive',
    name: id,
    visible: true,
    locked: false,
    transform: xf(at[0], at[1], at[2], yaw),
    primitive: { kind: 'BoxGeometry', parameters: { width, height, depth } },
  }
  if (parentId) node.parentId = parentId
  return node
}

function docOf(nodes: DraftNode[]): DirectorDocument {
  return { content: { nodes } } as unknown as DirectorDocument
}

function fpOf(nodes: DraftNode[], id: string, bounds?: Record<string, { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }>): Footprint {
  const fp = nodeFootprints(docOf(nodes), bounds ? { bounds } : undefined).get(id)
  assert.ok(fp, `no footprint for ${id}`)
  return fp
}

test('yaw basis: forward and right follow rotation.y (0 faces +Z, 90 faces +X)', () => {
  const f0 = forwardOf(0)
  near(f0.x, 0, 'f0.x', TOL)
  near(f0.z, 1, 'f0.z', TOL)
  const f90 = forwardOf(90)
  near(f90.x, 1, 'f90.x', TOL)
  near(f90.z, 0, 'f90.z', TOL)
  const r0 = rightOf(0)
  near(r0.x, -1, 'r0.x', TOL)
  near(r0.z, 0, 'r0.z', TOL)
  // facing +X, the right hand points to +Z (forward x up); rightOf(-90) = (0, -1)
  const r90 = rightOf(90)
  near(r90.x, 0, 'r90.x', TOL)
  near(r90.z, 1, 'r90.z', TOL)
  const rm90 = rightOf(-90)
  near(rm90.x, 0, 'rm90.x', TOL)
  near(rm90.z, -1, 'rm90.z', TOL)
  assert.equal(CHARACTER_RADIUS, 0.25)
  assert.equal(CHARACTER_HEIGHT, 1.6)
})

test('box primitive footprint: centred on its position (evaluate.mjs primitiveWorldBox convention)', () => {
  // evaluate.mjs builds the box as +/- half extents around the node position, so a box at y = 0 spans
  // y -h/2..h/2. Props that rest on the floor are placed at y = h/2.
  const fp = fpOf([box('b', 2, 1, 0.5, [1, 0, 0])], 'b')
  assert.equal(fp.source, 'primitive')
  assert.equal(fp.nodeId, 'b')
  near(fp.center.x, 1, 'center.x')
  near(fp.center.z, 0, 'center.z')
  near(fp.halfX, 1, 'halfX')
  near(fp.halfZ, 0.25, 'halfZ')
  near(fp.yMin, -0.5, 'yMin')
  near(fp.yMax, 0.5, 'yMax')
})

test('footprintExit on a box yawed 90: +X hits the depth, +Z the width, diagonal takes the nearer side', () => {
  const fp = fpOf([box('b', 2, 1, 0.5, [0, 0, 0], 90)], 'b')
  near(footprintExit(fp, { x: 1, z: 0 }), 0.25, '+X')
  near(footprintExit(fp, { x: 0, z: 1 }), 1, '+Z')
  const s = Math.SQRT1_2
  near(footprintExit(fp, { x: s, z: s }), Math.min(1 / s, 0.25 / s), 'diagonal')
  assert.equal(pointInFootprint(fp, { x: 0.2, z: 0.9 }, 0), true)
  assert.equal(pointInFootprint(fp, { x: 0.3, z: 0 }, 0), false)
  assert.equal(pointInFootprint(fp, { x: 0.3, z: 0 }, 0.1), true)
})

test('grouped primitives are group-local: children in world space plus one union footprint for the group', () => {
  const group: DraftNode = {
    id: 'g',
    type: 'group',
    name: 'table',
    visible: true,
    locked: false,
    transform: xf(5, 0, 0, 90),
    group: { appearance: { color: '#ccc' }, kind: 'table' },
  }
  const nodes = [group, box('a', 1, 1, 1, [1, 0.5, 0], 0, 'g'), box('c', 1, 1, 1, [-1, 0.5, 0], 0, 'g')]
  const fps = nodeFootprints(docOf(nodes))
  const a = fps.get('a')
  const c = fps.get('c')
  const g = fps.get('g')
  assert.ok(a && c && g)
  // group yaw 90 turns local +X into world -Z
  near(a.center.x, 5, 'a.x')
  near(a.center.z, -1, 'a.z')
  near(c.center.x, 5, 'c.x')
  near(c.center.z, 1, 'c.z')
  near(a.yMin, 0, 'a.yMin')
  near(a.yMax, 1, 'a.yMax')
  assert.equal(g.source, 'group')
  near(g.center.x, 5, 'g.x')
  near(g.center.z, 0, 'g.z')
  near(g.halfX, 1.5, 'g.halfX (group local x)')
  near(g.halfZ, 0.5, 'g.halfZ')
  near(g.axisZ.x, 1, 'g.axisZ.x')
  near(g.axisZ.z, 0, 'g.axisZ.z')
  near(footprintExit(g, { x: 0, z: 1 }), 1.5, 'g exit along world +Z')
})

test('measured bounds give an axis-aligned footprint; characters, cameras and paths have none', () => {
  const prop: DraftNode = {
    id: 'p',
    type: 'prop',
    name: 'barrel',
    visible: true,
    locked: false,
    transform: xf(0, 0, 0),
    metadata: { modelUrl: 'x.glb' },
  }
  const char: DraftNode = { id: 'ch', type: 'character', name: 'A', visible: true, locked: false, transform: xf(0, 0, 0) }
  const fps = nodeFootprints(docOf([prop, char]), { bounds: { p: { min: { x: 1, y: 0, z: 2 }, max: { x: 3, y: 1, z: 3 } } } })
  const fp = fps.get('p')
  assert.ok(fp)
  assert.equal(fp.source, 'bounds')
  near(fp.center.x, 2, 'center.x')
  near(fp.center.z, 2.5, 'center.z')
  near(fp.halfX, 1, 'halfX')
  near(fp.halfZ, 0.5, 'halfZ')
  near(fp.yMax, 1, 'yMax')
  assert.equal(fps.has('ch'), false)
  // without bounds an imported prop has no footprint
  assert.equal(nodeFootprints(docOf([prop])).has('p'), false)
})

test('cameraView from lookAt: sees what it looks at, not what is behind it', () => {
  const view = cameraView(
    { position: { x: 0, y: 1.6, z: 8 }, rotation: { x: -8, y: 0, z: 0 }, lookAt: { x: 0, y: 1, z: 0 }, fov: 50 },
    16 / 9,
  )
  assert.equal(inFrame(view, { x: 0, y: 1, z: 0 }), true)
  assert.equal(inFrame(view, { x: 0, y: 1, z: 10 }), false)
  near(view.fovDeg, 50, 'fov')
  near(view.aspect, 16 / 9, 'aspect')
})

test('cameraView with useEuler uses rotation XYZ degrees instead of lookAt', () => {
  const base = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 90, z: 0 }, lookAt: { x: 0, y: 0, z: 5 }, fov: 50 }
  const euler = cameraView({ ...base, useEuler: true }, 1)
  // camera looks down local -Z; yaw 90 turns that to world -X
  near(euler.forward.x, -1, 'forward.x')
  assert.equal(inFrame(euler, { x: -5, y: 0, z: 0 }), true)
  assert.equal(inFrame(euler, { x: 0, y: 0, z: 5 }), false)
  const looking = cameraView(base, 1)
  assert.equal(inFrame(looking, { x: 0, y: 0, z: 5 }), true)
  assert.equal(inFrame(looking, { x: -5, y: 0, z: 0 }), false)
})

test('fov is vertical and the aspect widens the horizontal half-angle', () => {
  const xfCam = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, lookAt: { x: 0, y: 0, z: -1 }, fov: 50 }
  const a = (30 * Math.PI) / 180
  const side = { x: Math.sin(a) * 10, y: 0, z: -Math.cos(a) * 10 }
  const up = { x: 0, y: Math.sin(a) * 10, z: -Math.cos(a) * 10 }
  assert.equal(inFrame(cameraView(xfCam, 16 / 9), side), true)
  assert.equal(inFrame(cameraView(xfCam, 1), side), false)
  assert.equal(inFrame(cameraView(xfCam, 16 / 9), up), false)
})

test('rayHitsFootprint: a segment through a box hits, one above it misses, and touching at the end point does not count', () => {
  // the box rests on the floor: height 2 at y = 1 spans y 0..2
  const fp = fpOf([box('b', 1, 2, 1, [0, 1, 0])], 'b')
  assert.equal(rayHitsFootprint({ x: 0, y: 1.5, z: 5 }, { x: 0, y: 1.5, z: -5 }, fp), true)
  assert.equal(rayHitsFootprint({ x: 0, y: 2.5, z: 5 }, { x: 0, y: 2.5, z: -5 }, fp), false)
  assert.equal(rayHitsFootprint({ x: 2, y: 1, z: 5 }, { x: 2, y: 1, z: -5 }, fp), false)
  // ends exactly on the near face: nothing in between
  assert.equal(rayHitsFootprint({ x: 0, y: 1.5, z: 5 }, { x: 0, y: 1.5, z: 0.5 }, fp), false)
})

test('rayHitsCylinder: through a character hits, 0.3 m beside misses', () => {
  const c = { x: 0, z: 0 }
  assert.equal(rayHitsCylinder({ x: -5, y: 1, z: 0 }, { x: 5, y: 1, z: 0 }, c, CHARACTER_RADIUS, 0, CHARACTER_HEIGHT), true)
  assert.equal(rayHitsCylinder({ x: -5, y: 1, z: 0.3 }, { x: 5, y: 1, z: 0.3 }, c, CHARACTER_RADIUS, 0, CHARACTER_HEIGHT), false)
  assert.equal(rayHitsCylinder({ x: -5, y: 2, z: 0 }, { x: 5, y: 2, z: 0 }, c, CHARACTER_RADIUS, 0, CHARACTER_HEIGHT), false)
})
