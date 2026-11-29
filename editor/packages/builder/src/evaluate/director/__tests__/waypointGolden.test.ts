import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument } from '../../../contract/types'
import { createFrameSnapshot, prepareFrameSnapshot } from '../../FrameSnapshot'
import { evaluateFrame } from '../../evaluateFrame'
import { sceneFromDocument } from '../../sceneFromDocument'

// Cross-runtime golden: this test (builder src) and
// editor/packages/director-cli/test/waypoint-path.test.mjs (built dist) compare against the same file.
// Regenerate with UPDATE_DIRECTOR_GOLDEN=1 after an intended change to waypoint motion or facing.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures')
const FIXTURE = join(FIXTURES, 'director-scene.json')
const GOLDEN = join(FIXTURES, 'director-scene.golden.json')

const FRAMES = [0, 6, 12, 18, 24, 36, 48, 60, 72, 84, 96, 108, 114, 120, 132, 144, 156, 168, 200, 239]
const NODE_IDS = ['char_liu', 'char_zhang']
const TOL = 1e-9

interface Vec { x: number; y: number; z: number }
interface NodeSample { position: Vec; rotation: Vec }
interface GoldenFrame { frame: number; nodes: Record<string, NodeSample> }
interface Golden { fixture: string; fps: number; frames: GoldenFrame[] }

function evaluateFixture(): Golden {
  const doc = JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
  const scene = sceneFromDocument(doc)
  const snap = createFrameSnapshot()
  prepareFrameSnapshot(snap, scene.nodes.map((n) => n.id))
  const frames: GoldenFrame[] = []
  for (const frame of FRAMES) {
    evaluateFrame(scene, frame, snap)
    const nodes: Record<string, NodeSample> = {}
    for (const id of NODE_IDS) {
      const xf = snap.transforms.get(id)
      assert.ok(xf, `no transform for ${id} at ${frame}`)
      nodes[id] = {
        position: { x: xf.position.x, y: xf.position.y, z: xf.position.z },
        rotation: { x: xf.rotation.x, y: xf.rotation.y, z: xf.rotation.z },
      }
    }
    frames.push({ frame, nodes })
  }
  return { fixture: 'director-scene.json', fps: scene.meta.fps, frames }
}

function assertNear(actual: number, expected: number, label: string, tol = TOL): void {
  assert.ok(Number.isFinite(actual), `${label}: not finite (${actual})`)
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected}`)
}

function assertGoldenEqual(actual: Golden, golden: Golden): void {
  assert.equal(actual.fixture, golden.fixture)
  assert.equal(actual.fps, golden.fps)
  assert.deepEqual(actual.frames.map((f) => f.frame), golden.frames.map((f) => f.frame))
  for (let i = 0; i < golden.frames.length; i++) {
    const g = golden.frames[i]
    const a = actual.frames[i]
    assert.deepEqual(Object.keys(a.nodes).sort(), Object.keys(g.nodes).sort(), `frame ${g.frame}: node ids`)
    for (const id of Object.keys(g.nodes)) {
      for (const part of ['position', 'rotation'] as const) {
        for (const axis of ['x', 'y', 'z'] as const) {
          assertNear(a.nodes[id][part][axis], g.nodes[id][part][axis], `frame ${g.frame} ${id}.${part}.${axis}`)
        }
      }
    }
  }
}

function positionAt(golden: Golden, frame: number, id: string): Vec {
  const f = golden.frames.find((g) => g.frame === frame)
  assert.ok(f, `golden has no frame ${frame}`)
  return f.nodes[id].position
}

function assertPosition(golden: Golden, frame: number, id: string, want: Vec): void {
  const p = positionAt(golden, frame, id)
  const label = `frame ${frame} ${id}`
  assertNear(p.x, want.x, `${label}.x`, 1e-6)
  assertNear(p.y, want.y, `${label}.y`, 1e-6)
  assertNear(p.z, want.z, `${label}.z`, 1e-6)
}

test('waypoint golden: builder src evaluates director-scene.json to the shared golden', () => {
  const actual = evaluateFixture()
  if (process.env.UPDATE_DIRECTOR_GOLDEN === '1') {
    writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`, 'utf8')
  }
  assert.ok(existsSync(GOLDEN), `golden missing: ${GOLDEN} (run with UPDATE_DIRECTOR_GOLDEN=1)`)
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Golden
  assert.equal(golden.frames.length, FRAMES.length)
  assertGoldenEqual(actual, golden)
})

test('waypoint golden: sanity positions at waypoints, wait, holds', () => {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Golden
  assertPosition(golden, 0, 'char_liu', { x: -3, y: 0, z: 0 })
  assertPosition(golden, 48, 'char_liu', { x: -1, y: 0, z: 2 })
  for (const frame of [84, 96, 108]) assertPosition(golden, frame, 'char_liu', { x: 1, y: 0, z: 1 })
  for (const frame of [156, 168, 200, 239]) assertPosition(golden, frame, 'char_liu', { x: 2, y: 0, z: 0 })
  for (const frame of FRAMES) assertPosition(golden, frame, 'char_zhang', { x: 3, y: 0, z: 0 })
})
