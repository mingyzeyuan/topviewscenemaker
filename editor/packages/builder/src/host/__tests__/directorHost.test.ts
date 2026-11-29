// Topview Director: directorHostOf (05-09) finds the optional DirectorHost capability on a HostAdapter only when
// every method is present (drafts and other hosts leave them undefined and get null).
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { directorHostOf, directorInboxOf, directorLibraryOf, directorTemplateOf } from '../directorHost'
import type { DirectorHost } from '../directorHost'

function fullHost(): DirectorHost {
  return {
    directorExportPreview: async () => ({}),
    directorExportStart: async () => ({ jobId: 'j' }),
    directorExportStatus: async (_doc, jobId) => ({ jobId, state: 'running', elapsedMs: 0 }),
    directorExportCancel: async () => undefined,
    directorFileUrl: (_doc, rel) => rel,
    directorOpenFolder: async () => undefined,
    directorBindReference: async () => undefined,
    directorShow: async () => ({ deleted: [] }),
  }
}

test('directorHostOf: null for non-objects and objects without the methods', () => {
  for (const value of [null, undefined, 1, 'host', {}, []]) assert.equal(directorHostOf(value), null)
})

test('directorHostOf: an object with all eight methods is returned as is', () => {
  const host = fullHost()
  assert.equal(directorHostOf(host), host)
  // a class instance with the methods attached (the LocalHostAdapter project pattern) counts too
  class Adapter {
    readOnly = false
  }
  const adapter = Object.assign(new Adapter(), fullHost())
  assert.equal(directorHostOf(adapter), adapter)
})

test('directorHostOf: one missing or non-function method -> null', () => {
  for (const name of Object.keys(fullHost()) as (keyof DirectorHost)[]) {
    const missing: Record<string, unknown> = { ...fullHost() }
    delete missing[name]
    assert.equal(directorHostOf(missing), null, `without ${name}`)
    assert.equal(directorHostOf({ ...fullHost(), [name]: 'x' }), null, `${name} not a function`)
  }
})

test('directorInboxOf: the adapter only when all three inbox methods exist (08-05)', () => {
  const inbox = {
    directorInboxList: async () => ({ folder: null, items: [] }),
    directorInboxFileUrl: (name: string) => name,
    directorBindInbox: async () => undefined,
  }
  assert.equal(directorInboxOf(inbox), inbox)
  for (const value of [null, 1, {}, fullHost()]) assert.equal(directorInboxOf(value), null)
  for (const name of Object.keys(inbox)) {
    const missing: Record<string, unknown> = { ...inbox }
    delete missing[name]
    assert.equal(directorInboxOf(missing), null, `without ${name}`)
  }
})

test('directorTemplateOf: the adapter only when all four template methods exist (09-04)', () => {
  const templates = {
    directorTemplateList: async () => [],
    directorTemplateThumbUrl: (name: string) => name,
    directorTemplateSave: async () => ({}),
    directorTemplateInsert: async () => ({}),
  }
  assert.equal(directorTemplateOf(templates), templates)
  for (const value of [null, 1, {}, fullHost()]) assert.equal(directorTemplateOf(value), null)
  for (const name of Object.keys(templates)) {
    const missing: Record<string, unknown> = { ...templates }
    delete missing[name]
    assert.equal(directorTemplateOf(missing), null, `without ${name}`)
  }
})

test('directorLibraryOf: the adapter only when all four library methods exist (10-05)', () => {
  const library = {
    libraryList: async () => ({ folder: '', models: [], categories: {}, suggested: [] }),
    libraryImport: async () => ({}),
    libraryUpdate: async () => ({}),
    libraryDelete: async () => ({}),
  }
  assert.equal(directorLibraryOf(library), library)
  for (const value of [null, 1, {}, fullHost()]) assert.equal(directorLibraryOf(value), null)
  for (const name of Object.keys(library)) {
    const missing: Record<string, unknown> = { ...library }
    delete missing[name]
    assert.equal(directorLibraryOf(missing), null, `without ${name}`)
  }
})
