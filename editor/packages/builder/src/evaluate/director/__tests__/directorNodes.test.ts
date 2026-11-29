// Topview Director: D-10 node lookup by id or exact name, ambiguity reported, never guessed.
import { describe, expect, test } from 'vitest'
import type { DirectorDocument } from '../../../contract/types'
import { findNode, refLabel } from '../nodes'

function doc(nodes: { id: string; type: string; name: string }[]): DirectorDocument {
  return { content: { nodes } } as unknown as DirectorDocument
}

const scene = doc([
  { id: 'char_zhang', type: 'character', name: '掌柜' },
  { id: 'char_f1', type: 'character', name: 'Female' },
  { id: 'cam_a', type: 'camera', name: 'Wide' },
  { id: 'prop_door', type: 'prop', name: 'char_zhang' },
])

describe('findNode', () => {
  test('exact id', () => {
    const r = findNode(scene, 'cam_a')
    expect(r.ok && r.node.id).toBe('cam_a')
  })

  test('exact Chinese name, NFC + trim', () => {
    const r = findNode(scene, ' 掌柜 ')
    expect(r.ok && r.node.id).toBe('char_zhang')
    const decomposed = doc([{ id: 'n1', type: 'prop', name: 'Café' }])
    const r2 = findNode(decomposed, 'Café')
    expect(r2.ok && r2.node.id).toBe('n1')
  })

  test('ASCII names compare case-insensitively', () => {
    const r = findNode(scene, 'female')
    expect(r.ok && r.node.id).toBe('char_f1')
  })

  test('two nodes with the same name are ambiguous', () => {
    const twin = doc([
      { id: 'f2', type: 'character', name: 'Female' },
      { id: 'f1', type: 'character', name: 'Female' },
    ])
    const r = findNode(twin, 'Female')
    expect(r).toEqual({
      ok: false,
      code: 'DIRECTOR_TARGET_AMBIGUOUS',
      ref: "'Female'",
      message: expect.any(String),
      candidates: [
        { id: 'f1', type: 'character', name: 'Female' },
        { id: 'f2', type: 'character', name: 'Female' },
      ],
    })
  })

  test('id of one node and name of another is ambiguous; explicit forms disambiguate', () => {
    const r = findNode(scene, 'char_zhang')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('DIRECTOR_TARGET_AMBIGUOUS')
      expect(r.candidates.map((c) => c.id)).toEqual(['char_zhang', 'prop_door'])
    }
    const byId = findNode(scene, { node: 'char_zhang' })
    expect(byId.ok && byId.node.id).toBe('char_zhang')
    const byName = findNode(scene, { name: 'char_zhang' })
    expect(byName.ok && byName.node.id).toBe('prop_door')
  })

  test('name-only lookup does not match ids', () => {
    const r = findNode(scene, { name: 'cam_a' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('DIRECTOR_TARGET_NOT_FOUND')
  })

  test('unknown ref is not found', () => {
    const r = findNode(scene, 'nobody')
    expect(r).toEqual({
      ok: false,
      code: 'DIRECTOR_TARGET_NOT_FOUND',
      ref: "'nobody'",
      message: expect.stringContaining("'nobody'"),
      candidates: [],
    })
  })

  test('types filter skips other types and names the required type', () => {
    const r = findNode(scene, 'Female', { types: ['camera'] })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('DIRECTOR_TARGET_NOT_FOUND')
      expect(r.message).toContain('camera')
      expect(r.candidates).toEqual([{ id: 'char_f1', type: 'character', name: 'Female' }])
    }
    // With the filter the id/name collision disappears.
    const r2 = findNode(scene, 'char_zhang', { types: ['character'] })
    expect(r2.ok && r2.node.id).toBe('char_zhang')
  })

  test('invalid refs are not found, never throw', () => {
    for (const ref of [null, 42, {}, '', { node: 7 }]) {
      const r = findNode(scene, ref)
      expect(r.ok).toBe(false)
    }
  })
})

describe('refLabel', () => {
  test('renders refs for messages', () => {
    expect(refLabel('掌柜')).toBe("'掌柜'")
    expect(refLabel({ node: 'x' })).toBe('node x')
    expect(refLabel({ name: 'Door' })).toBe("name 'Door'")
  })
})
