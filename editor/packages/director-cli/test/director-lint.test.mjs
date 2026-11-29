// Cross-runtime lint golden: `director lint` through the built @topview/3d-builder/evaluate dist must report the
// same issues for both director fixtures as builder src (src/evaluate/director/__tests__/directorLint.test.ts
// writes director-lint.golden.json).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runDirector } from '../director.mjs'

const fixtureRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../agent/topview_3d_cli/contracts/director-v1/fixtures',
)
const TOL = 1e-9
const FIXTURES = ['director-scene.json', 'director-lint-scene.json']

function load(name) {
  return JSON.parse(readFileSync(join(fixtureRoot, name), 'utf8'))
}

/** Numbers within 1e-9, everything else deep-equal (same rule as the src golden test). */
function assertNearDeep(actual, expected, at) {
  if (typeof expected === 'number') {
    assert.equal(typeof actual, 'number', `${at}: ${String(actual)} vs ${expected}`)
    assert.ok(Math.abs(actual - expected) <= TOL, `${at}: ${actual} vs ${expected}`)
    return
  }
  if (expected === null || typeof expected !== 'object') {
    assert.equal(actual, expected, at)
    return
  }
  assert.ok(actual !== null && typeof actual === 'object', `${at}: not an object`)
  assert.equal(Array.isArray(actual), Array.isArray(expected), `${at}: array mismatch`)
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `${at}: keys`)
  for (const key of Object.keys(expected)) assertNearDeep(actual[key], expected[key], `${at}.${key}`)
}

function lint(name, extra = {}) {
  return runDirector({ command: 'lint', document: load(name), fcurves: null, ...extra })
}

test('director lint: dist output equals director-lint.golden.json for both fixtures', () => {
  const golden = load('director-lint.golden.json')
  assert.deepEqual(Object.keys(golden).sort(), [...FIXTURES].sort())
  for (const name of FIXTURES) {
    assertNearDeep(JSON.parse(JSON.stringify(lint(name))), golden[name], name)
  }
})

test('director lint: the lint scene keeps its recorded ok flag and lists the imported prop as unmeasured', () => {
  const golden = load('director-lint.golden.json')['director-lint-scene.json']
  const r = lint('director-lint-scene.json')
  assert.equal(r.ok, golden.ok)
  assert.equal(r.ok, true)
  assert.deepEqual(r.coverage.unmeasured, ['prop_jar'])
  assert.ok(!r.issues.some((i) => i.otherNodeId === 'prop_jar'))
})

test('director lint: nodeBounds measure the imported prop, so path-through-obstacle considers it', () => {
  // A measured box on 小二's walk from z -3 to z 3 along x 0 (铁头刘 walks along z 0, 1.2 m away).
  const nodeBounds = { 0: { prop_jar: { min: { x: -0.3, y: 0, z: -1.8 }, max: { x: 0.3, y: 0.6, z: -1.2 } } } }
  const r = lint('director-lint-scene.json', { nodeBounds })
  assert.deepEqual(r.coverage.unmeasured, [])
  const hits = r.issues.filter((i) => i.code === 'PATH_THROUGH_OBSTACLE' && i.otherNodeId === 'prop_jar')
  assert.equal(hits.length, 1, JSON.stringify(r.issues))
  assert.equal(hits[0].clipId, 'wpath_xiao')
  assert.ok(hits[0].message.length > 0 && hits[0].hint.length > 0)
})
