import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, PathWaypoint, WaypointFacing, WaypointPathClip } from '../../../contract/types'
import { FCurveSet } from '../../curves/FCurveSet'
import type { FrameSnapshot, SceneContract } from '../../FrameSnapshot'
import { evalAt, sceneOf } from '../../__tests__/helpers'
import { lerpYaw, normalizeYaw } from '../facing'
import { sampleWaypointPlan, waypointPlanFor, yawOf, type WaypointSample } from '../waypointPath'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json')
const TURN = 12 // 0.5 s at 24 fps

function loadFixture(): DirectorDocument {
  assert.ok(existsSync(FIXTURE), `fixture missing: ${FIXTURE}`)
  return structuredClone(JSON.parse(readFileSync(FIXTURE, 'utf8'))) as DirectorDocument
}

function angDiff(a: number, b: number): number {
  return Math.abs(normalizeYaw(a - b))
}

function assertYaw(actual: number, want: number, label: string, eps = 1e-6): void {
  assert.ok(Number.isFinite(actual), `${label}: yaw is ${actual}`)
  assert.ok(angDiff(actual, want) < eps, `${label}: yaw ${actual}, want ${want}`)
}

function yawAt(scene: SceneContract, f: number, id = 'char_liu'): number {
  const xf = evalAt(scene, f).transforms.get(id)
  assert.ok(xf, `no transform for ${id}`)
  return xf.rotation.y
}

function posAt(snap: FrameSnapshot, id: string): { x: number; z: number } {
  const xf = snap.transforms.get(id)
  assert.ok(xf, `no transform for ${id}`)
  return { x: xf.position.x, z: xf.position.z }
}

interface PathSpec {
  nodeId?: string
  frameStart: number
  startFacing?: WaypointFacing
  waypoints: Omit<PathWaypoint, 'id'>[]
}

function clipOf(spec: PathSpec): WaypointPathClip {
  const nodeId = spec.nodeId ?? 'char_liu'
  const wps = spec.waypoints.map((w, i) => ({ id: `w${i + 1}`, ...w }))
  const clip: WaypointPathClip = {
    id: `wpath_${nodeId}`,
    target: { type: 'character', nodeId },
    frameStart: spec.frameStart,
    frameEnd: wps[wps.length - 1].frame,
    waypoints: wps,
  }
  if (spec.startFacing) clip.startFacing = spec.startFacing
  return clip
}

/** char_liu placed at (x, 0, z) with static yaw, walking the given paths. */
function docWith(specs: PathSpec[], liu: { x?: number; z?: number; yaw?: number } = {}): DirectorDocument {
  const doc = loadFixture()
  const node = doc.content.nodes.find((n) => n.id === 'char_liu')!
  node.transform.position = { x: liu.x ?? 0, y: 0, z: liu.z ?? 0 }
  node.transform.rotation = { x: 0, y: liu.yaw ?? 0, z: 0 }
  doc.content.timeline.animation.waypointPathClips = specs.map(clipOf)
  return doc
}

function sampleOf(doc: DirectorDocument, frame: number, nodeId = 'char_liu'): WaypointSample {
  const node = doc.content.nodes.find((n) => n.id === nodeId)!
  const clip = doc.content.timeline.animation.waypointPathClips!.find((c) => c.target.nodeId === nodeId)!
  const plan = waypointPlanFor(node, clip, doc.content.timeline.fps)
  assert.ok(plan, 'plan should build')
  const s: WaypointSample = { x: 0, z: 0, travelYaw: 0, phase: 'before', knot: 0, leg: -1 }
  sampleWaypointPlan(plan, frame, s)
  return s
}

test('lerpYaw takes the shortest arc; normalizeYaw maps to (-180, 180]', () => {
  assertYaw(lerpYaw(170, -170, 0.5), 180, '170 -> -170')
  assertYaw(lerpYaw(-170, 170, 0.5), 180, '-170 -> 170')
  assert.ok(Math.abs(Math.abs(lerpYaw(170, -170, 0.5)) - 180) < 1e-9)
  assertYaw(lerpYaw(10, 50, 0.25), 20, '10 -> 50')
  assert.equal(normalizeYaw(-180), 180)
  assert.equal(normalizeYaw(180), 180)
  assert.equal(normalizeYaw(540), 180)
  assert.ok(Math.abs(normalizeYaw(-270) - 90) < 1e-12)
  assert.ok(Math.abs(normalizeYaw(725) - 5) < 1e-12)
})

test('moving straight +X faces 90, straight +Z faces 0 (outside blend windows)', () => {
  const x = sceneOf(docWith([{ frameStart: 0, waypoints: [{ x: 4, z: 0, frame: 48 }, { x: 8, z: 0, frame: 96 }] }]))
  const z = sceneOf(docWith([{ frameStart: 0, waypoints: [{ x: 0, z: 4, frame: 48 }, { x: 0, z: 8, frame: 96 }] }]))
  for (const f of [20, 30, 40, 60, 80]) {
    assertYaw(yawAt(x, f), 90, `+X f${f}`, 1e-3)
    assertYaw(yawAt(z, f), 0, `+Z f${f}`, 1e-3)
  }
})

test('departure from W0 blends from the evaluated rotation (fcurve), not the static value', () => {
  const doc = docWith([{ frameStart: 12, waypoints: [{ x: 4, z: 0, frame: 60 }, { x: 8, z: 0, frame: 108 }] }], { yaw: -90 })
  const fcurves = FCurveSet.empty()
  fcurves.upsertKey('char_liu', 'transform.rotation', 1, 0, 30)
  fcurves.upsertKey('char_liu', 'transform.rotation', 1, 239, 30)
  const scene = sceneOf(doc, fcurves)
  assertYaw(yawAt(scene, 5), 30, 'before start: fcurve rotation untouched')
  assertYaw(yawAt(scene, 12), 30, 'frameStart')
  assertYaw(yawAt(scene, 12 + TURN), 90, 'frameStart + TURN', 1e-3)
})

test('departure from W0 without startFacing: static yaw -> travel yaw over TURN', () => {
  const scene = sceneOf(
    docWith([{ frameStart: 12, waypoints: [{ x: 4, z: 0, frame: 60 }, { x: 8, z: 0, frame: 108 }] }], { yaw: -90 }),
  )
  for (const f of [0, 11]) assertYaw(yawAt(scene, f), -90, `before f${f}`)
  assertYaw(yawAt(scene, 12), -90, 'frameStart')
  assertYaw(yawAt(scene, 12 + TURN), 90, 'frameStart + TURN', 1e-3)
  assertYaw(yawAt(scene, 30), 90, 'cruise', 1e-3)
})

test('startFacing angle: held before the start, blended from at frameStart', () => {
  const scene = sceneOf(
    docWith(
      [{ frameStart: 12, startFacing: { kind: 'angle', yaw: 45 }, waypoints: [{ x: 4, z: 0, frame: 60 }, { x: 8, z: 0, frame: 108 }] }],
      { yaw: -90 },
    ),
  )
  assertYaw(yawAt(scene, 2), 45, 'frameStart - 10')
  assertYaw(yawAt(scene, 12), 45, 'frameStart')
  const mid = yawAt(scene, 18)
  assert.ok(angDiff(mid, 45) > 1 && angDiff(mid, 90) > 1, `mid-blend yaw ${mid} between 45 and 90`)
  assertYaw(yawAt(scene, 12 + TURN), 90, 'frameStart + TURN', 1e-3)
})

test('stop with angle facing: no snap at arrival, turn over TURN, hold, blend back into travel', () => {
  const doc = docWith([
    {
      frameStart: 0,
      waypoints: [
        { x: 4, z: 0, frame: 48, wait: 48, facing: { kind: 'angle', yaw: 180 } },
        { x: 4, z: 6, frame: 144 },
      ],
    },
  ])
  const scene = sceneOf(doc)
  const arrival = sampleOf(doc, 48).travelYaw
  assertYaw(yawAt(scene, 48), arrival, 'arrive')
  assert.ok(angDiff(yawAt(scene, 54), 180) > 1, 'mid-turn is not snapped')
  for (const f of [48 + TURN, 70, 90, 96]) assertYaw(yawAt(scene, f), 180, `held f${f}`)
  assertYaw(yawAt(scene, 96 + TURN), sampleOf(doc, 96 + TURN).travelYaw, 'depart + TURN', 1e-3)
  const leaving = yawAt(scene, 100)
  assert.ok(angDiff(leaving, 180) > 1e-3, `departure blend started, got ${leaving}`)
})

test('wait shorter than TURN: turn completes within the wait', () => {
  const doc = docWith([
    {
      frameStart: 0,
      waypoints: [
        { x: 4, z: 0, frame: 48, wait: 6, facing: { kind: 'angle', yaw: 180 } },
        { x: 4, z: 6, frame: 120 },
      ],
    },
  ])
  const scene = sceneOf(doc)
  assertYaw(yawAt(scene, 48), sampleOf(doc, 48).travelYaw, 'arrive')
  assertYaw(yawAt(scene, 54), 180, 'arrive + wait')
})

test('final waypoint angle facing: reached after TURN and held forever', () => {
  const doc = docWith([{ frameStart: 0, waypoints: [{ x: 4, z: 0, frame: 48, facing: { kind: 'angle', yaw: -45 } }] }])
  const scene = sceneOf(doc)
  assertYaw(yawAt(scene, 48), sampleOf(doc, 48).travelYaw, 'arrive')
  assertYaw(yawAt(scene, 48 + TURN), -45, 'arrive + TURN')
  assertYaw(yawAt(scene, 48 + 10000), -45, 'arrive + 10000')
})

test('stop without facing keeps the arrival tangent during the wait', () => {
  const doc = docWith([{ frameStart: 0, waypoints: [{ x: 4, z: 0, frame: 48, wait: 48 }, { x: 4, z: 6, frame: 144 }] }])
  const scene = sceneOf(doc)
  const arrival = sampleOf(doc, 48).travelYaw
  for (const f of [48, 52, 60, 80, 96]) assertYaw(yawAt(scene, f), arrival, `wait f${f}`)
})

test('facing on a pass-through waypoint is ignored (no stop, no blend)', () => {
  const doc = docWith([
    {
      frameStart: 0,
      waypoints: [
        { x: 4, z: 0, frame: 48, facing: { kind: 'angle', yaw: -120 } },
        { x: 8, z: 4, frame: 96 },
      ],
    },
  ])
  const scene = sceneOf(doc)
  for (const f of [48, 50, 55]) assertYaw(yawAt(scene, f), sampleOf(doc, f).travelYaw, `f${f}`, 1e-9)
})

test('node facing tracks the other character while it walks its own path', () => {
  const doc = docWith([{ frameStart: 0, waypoints: [{ x: 0, z: 0, frame: 24, facing: { kind: 'node', nodeId: 'char_zhang' } }] }], {
    x: -4,
  })
  const zhang = doc.content.nodes.find((n) => n.id === 'char_zhang')!
  zhang.transform.position = { x: 5, y: 0, z: 0 }
  doc.content.timeline.animation.waypointPathClips!.push(
    clipOf({ nodeId: 'char_zhang', frameStart: 0, waypoints: [{ x: 0, z: 5, frame: 120 }] }),
  )
  const scene = sceneOf(doc)
  const yaws: number[] = []
  for (let f = 24 + TURN; f <= 140; f += 8) {
    const snap = evalAt(scene, f)
    const a = posAt(snap, 'char_liu')
    const b = posAt(snap, 'char_zhang')
    assert.ok(Math.hypot(a.x, a.z) < 1e-9, `A at the end at f${f}`)
    const want = yawOf(b.x - a.x, b.z - a.z)
    const got = snap.transforms.get('char_liu')!.rotation.y
    assertYaw(got, want, `tracked f${f}`)
    yaws.push(got)
  }
  assert.ok(angDiff(yaws[0], yaws[yaws.length - 1]) > 30, `yaw follows B: ${yaws[0]} -> ${yaws[yaws.length - 1]}`)
})

test('node facing with a missing or coincident target keeps the arrival tangent', () => {
  const missing = docWith([{ frameStart: 0, waypoints: [{ x: 4, z: 0, frame: 48, facing: { kind: 'node', nodeId: 'ghost' } }] }])
  const coincident = docWith([
    { frameStart: 0, waypoints: [{ x: 4, z: 3, frame: 48, facing: { kind: 'node', nodeId: 'char_zhang' } }] },
  ])
  coincident.content.nodes.find((n) => n.id === 'char_zhang')!.transform.position = { x: 4, y: 0, z: 3 }
  for (const [label, doc] of [['missing', missing], ['coincident', coincident]] as const) {
    const scene = sceneOf(doc)
    const arrival = sampleOf(doc, 48).travelYaw
    for (const f of [48, 48 + TURN, 200]) assertYaw(yawAt(scene, f), arrival, `${label} f${f}`)
  }
})

test('fixture char_liu turns smoothly: max per-frame yaw change <= 25 degrees, no NaN', () => {
  const scene = sceneOf(loadFixture())
  let prev = yawAt(scene, 0)
  let maxDelta = 0
  for (let f = 1; f <= 239; f++) {
    const y = yawAt(scene, f)
    assert.ok(Number.isFinite(y), `yaw at f${f} is ${y}`)
    maxDelta = Math.max(maxDelta, angDiff(y, prev))
    prev = y
  }
  assert.ok(maxDelta <= 25, `max per-frame yaw delta ${maxDelta}`)
})

test('fixture char_liu ends facing char_zhang (tracked node facing at the last waypoint)', () => {
  const scene = sceneOf(loadFixture())
  const snap = evalAt(scene, 200)
  const a = posAt(snap, 'char_liu')
  const b = posAt(snap, 'char_zhang')
  assertYaw(snap.transforms.get('char_liu')!.rotation.y, yawOf(b.x - a.x, b.z - a.z), 'f200')
})
