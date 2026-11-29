// Cross-runtime golden: the built @topview/3d-builder/evaluate dist must evaluate the shared
// director-scene.json fixture to the same transforms as builder src
// (src/evaluate/director/__tests__/waypointGolden.test.ts writes the golden).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createFrameSnapshot, evaluateFrame, prepareFrameSnapshot, sceneFromDocument } from '@topview/3d-builder/evaluate'

const fixtureRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../agent/topview_3d_cli/contracts/director-v1/fixtures',
)
const TOL = 1e-9

function load(name) {
  return JSON.parse(readFileSync(join(fixtureRoot, name), 'utf8'))
}

test('waypoint path: dist evaluation equals the shared golden within 1e-9', () => {
  const golden = load('director-scene.golden.json')
  const document = load(golden.fixture)
  const scene = sceneFromDocument(document)
  assert.equal(scene.meta.fps, golden.fps)
  assert.equal(golden.frames.length, 20)
  const snapshot = createFrameSnapshot()
  prepareFrameSnapshot(snapshot, scene.nodes.map((n) => n.id))
  for (const expected of golden.frames) {
    evaluateFrame(scene, expected.frame, snapshot)
    for (const [id, want] of Object.entries(expected.nodes)) {
      const xf = snapshot.transforms.get(id)
      assert.ok(xf, `frame ${expected.frame}: no transform for ${id}`)
      for (const part of ['position', 'rotation']) {
        for (const axis of ['x', 'y', 'z']) {
          const actual = xf[part][axis]
          const label = `frame ${expected.frame} ${id}.${part}.${axis}`
          assert.ok(Number.isFinite(actual), `${label}: not finite (${actual})`)
          assert.ok(Math.abs(actual - want[part][axis]) <= TOL, `${label}: ${actual} vs ${want[part][axis]}`)
        }
      }
    }
  }
})

test('waypoint path: golden covers both characters at every frame', () => {
  const golden = load('director-scene.golden.json')
  for (const frame of golden.frames) {
    assert.deepEqual(Object.keys(frame.nodes).sort(), ['char_liu', 'char_zhang'])
  }
})
