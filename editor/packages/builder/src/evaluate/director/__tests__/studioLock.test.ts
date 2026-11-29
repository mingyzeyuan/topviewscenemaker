import assert from 'node:assert/strict'
import { describe, test } from 'vitest'
import type { DraftNode } from '../../../contract/types'
import { isPickLocked, lockTargetIds, type LockNode } from '../studio/lock'

// Topview Director (Phase 5.1 D-01..D-03): a node is pick-locked when it or any parentId ancestor is locked; the
// bulk lock lists only the nodes it would change.

type N = Pick<DraftNode, 'id' | 'type' | 'locked'> & { parentId?: string }

function lookupOf(nodes: readonly LockNode[]): (id: string) => LockNode | undefined {
  const map = new Map(nodes.map((n) => [n.id, n]))
  return (id) => map.get(id)
}

describe('isPickLocked', () => {
  test('a locked node and nodes under a locked group or grandparent', () => {
    const nodes: N[] = [
      { id: 'g', type: 'group', locked: true },
      { id: 'inner', type: 'group', locked: false, parentId: 'g' },
      { id: 'a', type: 'primitive', locked: false, parentId: 'inner' },
      { id: 'b', type: 'primitive', locked: false, parentId: 'g' },
      { id: 'c', type: 'prop', locked: true },
      { id: 'd', type: 'character', locked: false },
    ]
    const lookup = lookupOf(nodes)
    assert.equal(isPickLocked(lookup, 'c'), true)
    assert.equal(isPickLocked(lookup, 'b'), true)
    assert.equal(isPickLocked(lookup, 'a'), true)
    assert.equal(isPickLocked(lookup, 'd'), false)
    assert.equal(isPickLocked(lookup, 'missing'), false)
  })

  test('a parentId cycle ends', () => {
    const free: N[] = [
      { id: 'x', type: 'group', locked: false, parentId: 'y' },
      { id: 'y', type: 'group', locked: false, parentId: 'x' },
      { id: 'leaf', type: 'primitive', locked: false, parentId: 'x' },
    ]
    assert.equal(isPickLocked(lookupOf(free), 'leaf'), false)
    const lockedOnCycle = free.map((n) => (n.id === 'y' ? { ...n, locked: true } : n))
    assert.equal(isPickLocked(lookupOf(lockedOnCycle), 'leaf'), true)
  })
})

describe('lockTargetIds', () => {
  const nodes: N[] = [
    { id: 'cam', type: 'camera', locked: false },
    { id: 'hero', type: 'character', locked: false },
    { id: 'p1', type: 'prop', locked: false },
    { id: 'g', type: 'group', locked: false },
    { id: 'box', type: 'primitive', locked: false, parentId: 'g' },
    { id: 'path', type: 'path', locked: false },
    { id: 'p2', type: 'prop', locked: true },
  ]

  test('props scope lists unlocked props and primitives in node order', () => {
    assert.deepEqual(lockTargetIds(nodes, 'props', true), ['p1', 'box'])
  })

  test('all scope unlock lists every locked node', () => {
    const locked = nodes.map((n) => ({ ...n, locked: n.id !== 'hero' }))
    assert.deepEqual(lockTargetIds(locked, 'all', false), ['cam', 'p1', 'g', 'box', 'path', 'p2'])
  })

  test('nothing to change gives []', () => {
    const allLocked = nodes.map((n) => ({ ...n, locked: true }))
    assert.deepEqual(lockTargetIds(allLocked, 'props', true), [])
    assert.deepEqual(lockTargetIds(nodes.map((n) => ({ ...n, locked: false })), 'all', false), [])
  })
})
