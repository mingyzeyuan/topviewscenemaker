import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument } from '../../../contract/types'
import { applyDirectorEdits } from '../edits'
import type { EditFailure, EditResult, EditSuccess } from '../edits'

// Topview Director (EXP-06, D-16): `setting` / `setting-clear` edit ops write the scene setting text
// (content.director.setting = {text, seed?}) and keep every other content.director key; same op twice changes nothing.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json',
)

const TAVERN = 'a dim wooden village tavern at night, lit by oil lamps'
const REF_B = { id: 'ref_abcdef012345', file: 'ref_abcdef012345.jpg', description: 'a dim wooden tavern interior' }

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

function withReference(): DirectorDocument {
  const doc = fixture()
  ;(doc.content as { director?: unknown }).director = { references: [REF_B] }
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

const director = (doc: DirectorDocument) => (doc.content as { director?: Record<string, unknown> }).director

test('setting stores {text, seed} and keeps content.director.references', () => {
  const doc = withReference()
  const r = ok(applyDirectorEdits(doc, null, [{ op: 'setting', text: TAVERN, seed: 7 }]))
  assert.deepEqual(director(r.document), { references: [REF_B], setting: { text: TAVERN, seed: 7 } })
  assert.deepEqual(r.resolved, [{ kind: 'setting', text: TAVERN, seed: 7 }])
  assert.deepEqual(director(doc), { references: [REF_B] }, 'input not mutated')
})

test('setting on a scene without content.director creates it; no seed stores text only', () => {
  const r = ok(applyDirectorEdits(fixture(), null, [{ op: 'setting', text: '  a bright market square  ' }]))
  assert.deepEqual(director(r.document), { setting: { text: 'a bright market square' } })
  assert.deepEqual(r.resolved, [{ kind: 'setting', text: 'a bright market square', seed: null }])
})

test('setting replaces the whole setting (a new text without seed drops the old seed)', () => {
  const once = ok(applyDirectorEdits(withReference(), null, [{ op: 'setting', text: TAVERN, seed: 7 }])).document
  const r = ok(applyDirectorEdits(once, null, [{ op: 'setting', text: 'a cold stone hall' }]))
  assert.deepEqual(director(r.document), { references: [REF_B], setting: { text: 'a cold stone hall' } })
})

test('the same setting op twice leaves the document unchanged', () => {
  const once = ok(applyDirectorEdits(withReference(), null, [{ op: 'setting', text: TAVERN, seed: 7 }])).document
  const twice = ok(applyDirectorEdits(once, null, [{ op: 'setting', text: TAVERN, seed: 7 }])).document
  assert.equal(JSON.stringify(twice), JSON.stringify(once))
})

test('setting refuses empty, too long, multi-line text and bad seeds with DIRECTOR_EDIT_INVALID', () => {
  const bad: Record<string, unknown>[] = [
    { text: '' },
    { text: '   ' },
    { text: 'x'.repeat(301) },
    { text: 'two\nlines' },
    { text: 'carriage\rreturn' },
    { text: 42 },
    {},
    { text: TAVERN, seed: 1.5 },
    { text: TAVERN, seed: -1 },
    { text: TAVERN, seed: 2 ** 31 },
    { text: TAVERN, seed: '7' },
    { text: TAVERN, extra: 1 },
  ]
  for (const fields of bad) {
    fail(applyDirectorEdits(withReference(), null, [{ op: 'setting', ...fields }]), 'DIRECTOR_EDIT_INVALID')
  }
  ok(applyDirectorEdits(fixture(), null, [{ op: 'setting', text: 'x'.repeat(300), seed: 2 ** 31 - 1 }]))
  ok(applyDirectorEdits(fixture(), null, [{ op: 'setting', text: TAVERN, seed: 0 }]))
})

test('setting-clear removes only the setting; references stay', () => {
  const set = ok(applyDirectorEdits(withReference(), null, [{ op: 'setting', text: TAVERN, seed: 7 }])).document
  const r = ok(applyDirectorEdits(set, null, [{ op: 'setting-clear' }]))
  assert.deepEqual(director(r.document), { references: [REF_B] })
  assert.deepEqual(r.resolved, [{ kind: 'removed', entity: 'setting', id: 'setting' }])
})

test('setting-clear keeps an empty content.director (the CLI store merges scene content keys shallowly)', () => {
  const set = ok(applyDirectorEdits(fixture(), null, [{ op: 'setting', text: TAVERN }])).document
  const r = ok(applyDirectorEdits(set, null, [{ op: 'setting-clear' }]))
  assert.deepEqual(director(r.document), {})
})

test('setting-clear on a scene without a setting changes nothing', () => {
  for (const doc of [fixture(), withReference()]) {
    const r = ok(applyDirectorEdits(doc, null, [{ op: 'setting-clear' }]))
    assert.equal(JSON.stringify(r.document), JSON.stringify(doc))
    assert.deepEqual(r.resolved, [])
  }
  fail(applyDirectorEdits(fixture(), null, [{ op: 'setting-clear', text: TAVERN }]), 'DIRECTOR_EDIT_INVALID')
})
