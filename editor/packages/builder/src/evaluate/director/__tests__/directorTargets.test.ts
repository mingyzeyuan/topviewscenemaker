import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, DraftNode } from '../../../contract/types'
import { footprintExit, forwardOf, rightOf } from '../geometry'
import { createTargetContext, resolveFacing, resolveTarget } from '../targets'
import type { ResolvedTarget, TargetResult } from '../targets'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json',
)

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

function withNodes(extra: DraftNode[]): DirectorDocument {
  const doc = fixture()
  doc.content.nodes.push(...extra)
  return doc
}

function near(actual: number, expected: number, label: string, tol = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected}`)
}

function ok(r: TargetResult): ResolvedTarget {
  assert.ok(r.ok, `expected ok, got ${JSON.stringify(r)}`)
  return r.value
}

function fail(r: TargetResult, code: string): void {
  assert.equal(r.ok, false, `expected ${code}, got ${JSON.stringify(r)}`)
  if (!r.ok) assert.equal(r.code, code, r.message)
}

const door: DraftNode = {
  id: 'door_1',
  type: 'primitive',
  name: '门',
  visible: true,
  locked: false,
  transform: { position: { x: 0, y: 1, z: -4 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  primitive: { kind: 'BoxGeometry', parameters: { width: 1, height: 2, depth: 0.2 } },
}

test('front/behind/left/right of a character: centre-to-centre along its facing at the frame', () => {
  const ctx = createTargetContext(fixture(), null)
  const front = ok(resolveTarget(ctx, { relation: 'front', of: '掌柜', distance: 1 }, 0))
  // hand-checked: 掌柜 at (3, 0) with yaw -90 faces -X
  near(front.x, 2, 'front.x')
  near(front.z, 0, 'front.z')
  assert.equal(front.distanceFrom, 'centre')
  assert.equal(front.frontBasis, 'facing')
  assert.equal(front.targetNodeId, 'char_zhang')
  assert.equal(front.targetName, '掌柜')
  assert.equal(front.targetType, 'character')
  near(front.targetAt.x, 3, 'targetAt.x')
  near(front.targetAt.yaw, -90, 'targetAt.yaw')
  assert.equal(front.frame, 0)
  assert.equal(front.distance, 1)

  const f = forwardOf(-90)
  const r = rightOf(-90)
  const cases: Array<['behind' | 'left' | 'right', number, number]> = [
    ['behind', 3 - f.x, 0 - f.z],
    ['right', 3 + r.x, 0 + r.z],
    ['left', 3 - r.x, 0 - r.z],
  ]
  for (const [relation, x, z] of cases) {
    const v = ok(resolveTarget(ctx, { relation, of: '掌柜', distance: 1 }, 0))
    near(v.x, x, `${relation}.x`)
    near(v.z, z, `${relation}.z`)
  }
  const behind = ok(resolveTarget(ctx, { relation: 'behind', of: '掌柜', distance: 1 }, 0))
  near(behind.x, 4, 'behind hand x')
  const right = ok(resolveTarget(ctx, { relation: 'right', of: '掌柜', distance: 1 }, 0))
  near(right.z, -1, 'right hand z')
  const left = ok(resolveTarget(ctx, { relation: 'left', of: '掌柜', distance: 1 }, 0))
  near(left.z, 1, 'left hand z')
  // default distance is 1 m
  const dflt = ok(resolveTarget(ctx, { relation: 'front', of: '掌柜' }, 0))
  near(dflt.x, 2, 'default distance')
})

test('a walking target is resolved at the requested frame', () => {
  const ctx = createTargetContext(fixture(), null)
  const at48 = ok(resolveTarget(ctx, { relation: 'at', of: '铁头刘' }, 48))
  near(at48.x, -1, 'x@48', 1e-6)
  near(at48.z, 2, 'z@48', 1e-6)
  assert.equal(at48.distance, 0)
  const at0 = ok(resolveTarget(ctx, { relation: 'at', of: '铁头刘' }, 0))
  near(at0.x, -3, 'x@0')
  near(at0.z, 0, 'z@0')
  // cached frame gives the same answer
  const again = ok(resolveTarget(ctx, { relation: 'at', of: { node: 'char_liu' } }, 48))
  assert.equal(again.x, at48.x)
  assert.equal(ctx.poseAt('missing', 0), null)
})

test('to a character: 1 m short, centre-to-centre, on the line from the walker', () => {
  const ctx = createTargetContext(fixture(), null)
  const v = ok(resolveTarget(ctx, { relation: 'to', of: '掌柜' }, 0, { x: -3, z: 0 }))
  near(v.x, 2, 'x')
  near(v.z, 0, 'z')
  assert.equal(v.distanceFrom, 'centre')
  assert.equal(v.distance, 1)
  // no `from`: approach from the target's front
  const noFrom = ok(resolveTarget(ctx, { relation: 'to', of: '掌柜' }, 0))
  near(noFrom.x, 2, 'noFrom.x')
  assert.equal(noFrom.frontBasis, 'facing')
})

test('a box prop: front is measured from the footprint edge along local +Z, frontAxis overrides', () => {
  const ctx = createTargetContext(withNodes([door]), null)
  const front = ok(resolveTarget(ctx, { relation: 'front', of: '门', distance: 1 }, 0))
  near(front.x, 0, 'front.x')
  near(front.z, -4 + 0.1 + 1, 'front.z')
  assert.equal(front.distanceFrom, 'edge')
  assert.equal(front.frontBasis, 'local+z')
  const back = ok(resolveTarget(ctx, { relation: 'front', of: '门', distance: 1, frontAxis: '-z' }, 0))
  near(back.z, -5.1, 'frontAxis -z')
  assert.equal(back.frontBasis, '-z')
  const side = ok(resolveTarget(ctx, { relation: 'front', of: '门', distance: 1, frontAxis: '+x' }, 0))
  near(side.x, 1.5, 'frontAxis +x')
})

test('to a box prop: 0.5 m short of the footprint edge', () => {
  const ctx = createTargetContext(withNodes([door]), null)
  const v = ok(resolveTarget(ctx, { relation: 'to', of: '门' }, 0, { x: 0, z: 0 }))
  near(v.x, 0, 'x')
  near(v.z, -3.4, 'z')
  assert.equal(v.distanceFrom, 'edge')
  assert.equal(v.distance, 0.5)
})

test('side-facing: from the prop centre toward another node, 1 m beyond the footprint edge', () => {
  const ctx = createTargetContext(withNodes([door]), null)
  const v = ok(resolveTarget(ctx, { relation: 'side-facing', of: '门', toward: '掌柜' }, 0))
  const len = Math.hypot(3, 4)
  const dir = { x: 3 / len, z: 4 / len }
  const fp = ctx.footprints.get('door_1')
  assert.ok(fp)
  const reach = footprintExit(fp, dir) + 1
  near(v.x, dir.x * reach, 'x')
  near(v.z, -4 + dir.z * reach, 'z')
  // hand-checked: exit along (0.6, 0.8) is 0.1 / 0.8 = 0.125
  near(v.x, 0.675, 'hand x')
  near(v.z, -3.1, 'hand z')
  assert.equal(v.towardNodeId, 'char_zhang')
  assert.equal(v.distanceFrom, 'edge')
})

test('an imported model prop without bounds is measured from its origin', () => {
  const barrel: DraftNode = {
    id: 'prop_barrel',
    type: 'prop',
    name: '酒桶',
    visible: true,
    locked: false,
    transform: { position: { x: 2, y: 0, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    metadata: { modelUrl: 'library/props/barrel.glb' },
  }
  const ctx = createTargetContext(withNodes([barrel]), null)
  const v = ok(resolveTarget(ctx, { relation: 'front', of: '酒桶', distance: 1 }, 0))
  near(v.x, 2, 'x')
  near(v.z, 4, 'z')
  assert.equal(v.distanceFrom, 'origin')
  assert.equal(v.frontBasis, 'local+z')
})

test('ambiguous, unknown, self and malformed targets fail with codes', () => {
  const female = (id: string, x: number): DraftNode => ({
    id,
    type: 'character',
    name: 'Female',
    visible: true,
    locked: false,
    transform: { position: { x, y: 0, z: 5 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  })
  const ctx = createTargetContext(withNodes([female('f1', 0), female('f2', 1)]), null)
  const amb = resolveTarget(ctx, { relation: 'front', of: 'Female' }, 0)
  fail(amb, 'DIRECTOR_TARGET_AMBIGUOUS')
  if (!amb.ok) assert.equal((amb.details as { candidates: unknown[] }).candidates.length, 2)
  fail(resolveTarget(ctx, { relation: 'front', of: '不存在' }, 0), 'DIRECTOR_TARGET_NOT_FOUND')
  fail(resolveTarget(ctx, { relation: 'front', of: '掌柜' }, 0, undefined, 'char_zhang'), 'DIRECTOR_EDIT_INVALID')
  fail(resolveTarget(ctx, { relation: 'side-facing', of: '掌柜' }, 0), 'DIRECTOR_EDIT_INVALID')
  fail(resolveTarget(ctx, { relation: 'front', of: '掌柜', distance: -1 }, 0), 'DIRECTOR_EDIT_INVALID')
  fail(resolveTarget(ctx, { relation: 'front', of: '掌柜', distance: Number.NaN }, 0), 'DIRECTOR_EDIT_INVALID')
  fail(resolveTarget(ctx, { relation: 'near' as never, of: '掌柜' }, 0), 'DIRECTOR_EDIT_INVALID')
  fail(resolveTarget(ctx, null as never, 0), 'DIRECTOR_EDIT_INVALID')
  fail(resolveTarget(ctx, { relation: 'front', of: '掌柜', frontAxis: '+x' }, 0), 'DIRECTOR_EDIT_INVALID')
})

test('resolveFacing: node ref tracks, yaw is an angle, a point becomes the angle toward it', () => {
  const ctx = createTargetContext(fixture(), null)
  const node = resolveFacing(ctx, '掌柜', { x: 0, z: 0 })
  assert.ok(node.ok)
  assert.deepEqual(node.value, { kind: 'node', nodeId: 'char_zhang' })
  assert.equal(node.targetNodeId, 'char_zhang')
  const yaw = resolveFacing(ctx, { yaw: 45 }, { x: 0, z: 0 })
  assert.ok(yaw.ok)
  assert.deepEqual(yaw.value, { kind: 'angle', yaw: 45 })
  const point = resolveFacing(ctx, { x: 3, z: 0 }, { x: 2, z: 0 })
  assert.ok(point.ok)
  assert.equal(point.value.kind, 'angle')
  if (point.value.kind === 'angle') near(point.value.yaw, 90, 'yaw toward point')
  const self = resolveFacing(ctx, '掌柜', { x: 0, z: 0 }, 'char_zhang')
  assert.equal(self.ok, false)
  const bad = resolveFacing(ctx, { yaw: 'x' }, { x: 0, z: 0 })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.code, 'DIRECTOR_EDIT_INVALID')
  const missing = resolveFacing(ctx, '不存在', { x: 0, z: 0 })
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.equal(missing.code, 'DIRECTOR_TARGET_NOT_FOUND')
})
