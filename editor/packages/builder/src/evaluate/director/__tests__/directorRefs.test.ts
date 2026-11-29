import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, DraftNode } from '../../../contract/types'
import { applyDirectorEdits } from '../edits'
import type { EditFailure, EditResult, EditSuccess } from '../edits'

// Topview Director (EXP-03, D-09): `ref` / `ref-remove` edit ops bind reference images on character and prop nodes
// (node.director.reference) and on the scene (content.director.references); same op twice changes nothing.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json',
)

const REF_A = { id: 'ref_0123456789ab', file: 'ref_0123456789ab.png', description: 'a stocky bald man in a grey robe' }
const REF_B = { id: 'ref_abcdef012345', file: 'ref_abcdef012345.jpg', description: 'a dim wooden tavern interior' }
const REF_C = { id: 'ref_fedcba987654', file: 'ref_fedcba987654.webp', description: 'a wooden stool' }

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

/** Fixture plus one prop (stool) and a director record on 铁头刘 that the binding must keep. */
function scene(): DirectorDocument {
  const doc = fixture()
  const liu = doc.content.nodes.find((n) => n.id === 'char_liu') as DraftNode & { director?: Record<string, unknown> }
  liu.director = { note: 'keep me' }
  doc.content.nodes.push({
    id: 'prop_stool', name: '凳子', type: 'prop', visible: true, locked: false,
    transform: { position: { x: 1, y: 0, z: 1 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  } as DraftNode)
  return doc
}

function ok(r: EditResult): EditSuccess {
  assert.ok(r.ok, `expected ok, got ${JSON.stringify(r)}`)
  return r
}

function fail(r: EditResult, code: string): EditFailure {
  assert.equal(r.ok, false, `expected ${code}, got ok`)
  if (r.ok) throw new Error('unreachable')
  assert.equal(r.code, code, r.message)
  return r
}

const nodeDirector = (doc: DirectorDocument, id: string) =>
  (doc.content.nodes.find((n) => n.id === id) as { director?: Record<string, unknown> } | undefined)?.director
const sceneRefs = (doc: DirectorDocument) =>
  ((doc.content as { director?: { references?: unknown[] } }).director?.references)

test('ref on 铁头刘 by name binds node.director.reference and keeps other director keys', () => {
  const doc = scene()
  const r = ok(applyDirectorEdits(doc, null, [{ op: 'ref', node: '铁头刘', ...REF_A }]))
  assert.deepEqual(nodeDirector(r.document, 'char_liu'), { note: 'keep me', reference: REF_A })
  assert.ok(r.written.includes('char_liu'))
  assert.deepEqual(r.resolved, [{
    kind: 'ref', id: REF_A.id, file: REF_A.file, description: REF_A.description,
    bind: { type: 'character', nodeId: 'char_liu', nodeName: '铁头刘' },
  }])
  assert.equal(nodeDirector(doc, 'char_liu')?.reference, undefined, 'input not mutated')
})

test('ref same op again leaves the document unchanged', () => {
  const once = ok(applyDirectorEdits(scene(), null, [{ op: 'ref', node: '铁头刘', ...REF_A }])).document
  const twice = ok(applyDirectorEdits(once, null, [{ op: 'ref', node: '铁头刘', ...REF_A }])).document
  assert.equal(JSON.stringify(twice), JSON.stringify(once))
})

test('ref replaces an existing node binding and binds props by id', () => {
  const once = ok(applyDirectorEdits(scene(), null, [{ op: 'ref', node: 'char_liu', ...REF_A }])).document
  const r = ok(applyDirectorEdits(once, null, [
    { op: 'ref', node: 'char_liu', ...REF_C },
    { op: 'ref', node: { node: 'prop_stool' }, ...REF_C },
  ]))
  assert.deepEqual(nodeDirector(r.document, 'char_liu'), { note: 'keep me', reference: REF_C })
  assert.deepEqual(nodeDirector(r.document, 'prop_stool'), { reference: REF_C })
  assert.equal((r.resolved[1] as { bind: { type: string } }).bind.type, 'prop')
})

test('ref on a camera is invalid; unknown node is not found', () => {
  const cam = fail(applyDirectorEdits(scene(), null, [{ op: 'ref', node: '主相机', ...REF_A }]), 'DIRECTOR_EDIT_INVALID')
  assert.match(cam.message, /character or prop/)
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref', node: '路人', ...REF_A }]), 'DIRECTOR_TARGET_NOT_FOUND')
})

test('ref refuses bad ids, files and descriptions', () => {
  const bad: Record<string, unknown>[] = [
    { ...REF_A, id: 'ref_0123' },
    { ...REF_A, id: 'ref_0123456789AB', file: 'ref_0123456789AB.png' },
    { ...REF_A, id: 'img_0123456789ab' },
    { ...REF_A, file: 'ref_abcdef012345.png' },
    { ...REF_A, file: 'ref_0123456789ab.gif' },
    { ...REF_A, file: 'ref_0123456789ab.jpeg' },
    { ...REF_A, description: '' },
    { ...REF_A, description: '   ' },
    { ...REF_A, description: 'two\nlines' },
    { ...REF_A, description: 'carriage\rreturn' },
    { ...REF_A, description: 'x'.repeat(201) },
    { ...REF_A, description: 42 },
    { id: REF_A.id, file: REF_A.file },
  ]
  for (const fields of bad) {
    fail(applyDirectorEdits(scene(), null, [{ op: 'ref', node: '铁头刘', ...fields }]), 'DIRECTOR_EDIT_INVALID')
  }
  ok(applyDirectorEdits(scene(), null, [{ op: 'ref', node: '铁头刘', ...REF_A, description: 'x'.repeat(200) }]))
})

test('ref needs exactly one of node and scene: true', () => {
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref', ...REF_A }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref', node: '铁头刘', scene: true, ...REF_A }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref', scene: 'yes', ...REF_A }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref', node: '铁头刘', extra: 1, ...REF_A }]), 'DIRECTOR_EDIT_INVALID')
})

test('scene ref appends to content.director.references; same id replaces', () => {
  const doc = scene()
  const r = ok(applyDirectorEdits(doc, null, [
    { op: 'ref', scene: true, ...REF_B },
    { op: 'ref', scene: true, ...REF_A },
  ]))
  assert.deepEqual(sceneRefs(r.document), [REF_B, REF_A])
  assert.deepEqual((r.resolved[0] as { bind: unknown }).bind, { type: 'scene', nodeId: null, nodeName: null })
  const again = ok(applyDirectorEdits(r.document, null, [{ op: 'ref', scene: true, ...REF_B, description: 'a bright tavern' }]))
  assert.deepEqual(sceneRefs(again.document), [{ ...REF_B, description: 'a bright tavern' }, REF_A])
  const same = ok(applyDirectorEdits(r.document, null, [{ op: 'ref', scene: true, ...REF_B }]))
  assert.equal(JSON.stringify(same.document), JSON.stringify(r.document))
  assert.equal((doc.content as { director?: unknown }).director, undefined, 'input not mutated')
})

test('scene ref keeps other content.director keys', () => {
  const doc = scene()
  ;(doc.content as { director?: unknown }).director = { other: 1 }
  const r = ok(applyDirectorEdits(doc, null, [{ op: 'ref', scene: true, ...REF_B }]))
  assert.deepEqual((r.document.content as { director?: unknown }).director, { other: 1, references: [REF_B] })
})

test('ref-remove scene id removes it; absent id is DIRECTOR_REF_NOT_FOUND', () => {
  const two = ok(applyDirectorEdits(scene(), null, [
    { op: 'ref', scene: true, ...REF_B },
    { op: 'ref', scene: true, ...REF_A },
  ])).document
  const r = ok(applyDirectorEdits(two, null, [{ op: 'ref-remove', scene: true, id: REF_B.id }]))
  assert.deepEqual(sceneRefs(r.document), [REF_A])
  assert.deepEqual(r.resolved, [{ kind: 'removed', entity: 'ref', id: REF_B.id }])
  fail(applyDirectorEdits(r.document, null, [{ op: 'ref-remove', scene: true, id: REF_B.id }]), 'DIRECTOR_REF_NOT_FOUND')
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref-remove', scene: true, id: REF_B.id }]), 'DIRECTOR_REF_NOT_FOUND')
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref-remove', scene: true }]), 'DIRECTOR_EDIT_INVALID')
})

test('ref then ref-remove restores the document except an empty scene director record (node and scene)', () => {
  const doc = fixture()
  const bound = ok(applyDirectorEdits(doc, null, [
    { op: 'ref', node: '铁头刘', ...REF_A },
    { op: 'ref', scene: true, ...REF_B },
  ])).document
  const back = ok(applyDirectorEdits(bound, null, [
    { op: 'ref-remove', node: '铁头刘' },
    { op: 'ref-remove', scene: true, id: REF_B.id },
  ])).document
  // the scene keeps content.director = { references: [] } so the CLI store's shallow content merge replaces it
  assert.deepEqual((back.content as { director?: unknown }).director, { references: [] })
  const expected = JSON.parse(JSON.stringify(doc))
  expected.content.director = { references: [] }
  assert.deepEqual(JSON.parse(JSON.stringify(back)), expected)
})

test('ref-remove on a node binding removes only the reference key', () => {
  const bound = ok(applyDirectorEdits(scene(), null, [{ op: 'ref', node: '铁头刘', ...REF_A }])).document
  const r = ok(applyDirectorEdits(bound, null, [{ op: 'ref-remove', node: '铁头刘' }]))
  assert.deepEqual(nodeDirector(r.document, 'char_liu'), { note: 'keep me' })
  assert.deepEqual(r.resolved, [{ kind: 'removed', entity: 'ref', id: REF_A.id }])
  assert.ok(r.written.includes('char_liu'))
})

test('ref-remove on a node without a binding is DIRECTOR_REF_NOT_FOUND', () => {
  const r = fail(applyDirectorEdits(scene(), null, [{ op: 'ref-remove', node: '掌柜' }]), 'DIRECTOR_REF_NOT_FOUND')
  assert.deepEqual((r.details as { nodeId: string }).nodeId, 'char_zhang')
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref-remove', node: '主相机' }]), 'DIRECTOR_REF_NOT_FOUND')
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref-remove', node: '路人' }]), 'DIRECTOR_TARGET_NOT_FOUND')
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref-remove', node: '掌柜', id: REF_A.id }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(scene(), null, [{ op: 'ref-remove' }]), 'DIRECTOR_EDIT_INVALID')
})
