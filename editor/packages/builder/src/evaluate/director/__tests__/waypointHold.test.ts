import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, DraftNode, PathMotionClip, WaypointPathClip } from '../../../contract/types'
import { FCurveSet } from '../../curves/FCurveSet'
import { makeKeyframe } from '../../curves/KeyframeTrack'
import { createFrameSnapshot, prepareFrameSnapshot, resetFrameSnapshot, type FrameSnapshot, type SceneContract } from '../../FrameSnapshot'
import { evaluateFrame } from '../../evaluateFrame'
import {
  evaluateCameras,
  evaluateCharacters,
  evaluatePaths,
  evaluateStaticNodes,
  evaluateUserKeys,
  indexSceneNodes,
} from '../../evaluateSteps'
import { DERIVED_REASON, rederiveWalkPaths } from '../../path/deriveWalk'
import { sceneFromDocument } from '../../sceneFromDocument'
import { assertSnapEqual, cloneNumbers, DRAFT_FILES, evalAt, loadDraft, loadFcurves, sceneOf } from '../../__tests__/helpers'
import { sampleWaypointPlan, waypointPlanFor, type WaypointSample } from '../waypointPath'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json')

function loadFixture(): DirectorDocument {
  assert.ok(existsSync(FIXTURE), `fixture missing: ${FIXTURE}`)
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

function xfOf(snap: FrameSnapshot, id: string) {
  const xf = snap.transforms.get(id)
  assert.ok(xf, `no transform for ${id}`)
  return xf
}

function assertPos(snap: FrameSnapshot, id: string, x: number, y: number, z: number, label: string, eps = 1e-6): void {
  const p = xfOf(snap, id).position
  const d = Math.hypot(p.x - x, p.y - y, p.z - z)
  assert.ok(d < eps, `${label}: ${id} at (${p.x}, ${p.y}, ${p.z}), want (${x}, ${y}, ${z})`)
}

/** The pipeline exactly as it was before the director hook. */
function evalWithoutHook(scene: SceneContract, frame: number): FrameSnapshot {
  const out = createFrameSnapshot()
  prepareFrameSnapshot(out, scene.nodes.map((n) => n.id))
  resetFrameSnapshot(out)
  indexSceneNodes(scene.nodes)
  evaluateCharacters(scene, frame, out)
  evaluateStaticNodes(scene, frame, out)
  evaluatePaths(scene, frame, out)
  evaluateUserKeys(scene, frame, out)
  evaluateCameras(scene, frame, out)
  return out
}

function expectedSample(doc: DirectorDocument, frame: number): WaypointSample {
  const node = doc.content.nodes.find((n) => n.id === 'char_liu')!
  const clip = doc.content.timeline.animation.waypointPathClips![0]
  const plan = waypointPlanFor(node, clip, doc.content.timeline.fps)
  assert.ok(plan)
  const s: WaypointSample = { x: 0, z: 0, travelYaw: 0, phase: 'before', knot: 0, leg: 0 }
  sampleWaypointPlan(plan, frame, s)
  return s
}

test('fixture: holds at the placed position before start, passes waypoints, holds at the last one', () => {
  const doc = loadFixture()
  const scene = sceneOf(doc)
  for (const f of [0, 11]) {
    const snap = evalAt(scene, f)
    assertPos(snap, 'char_liu', -3, 0, 0, `f${f}`)
    const r = xfOf(snap, 'char_liu').rotation
    assert.deepEqual([r.x, r.y, r.z], [0, 0, 0], `static rotation at ${f}`)
  }
  assertPos(evalAt(scene, 48), 'char_liu', -1, 0, 2, 'f48')
  for (const f of [84, 100]) assertPos(evalAt(scene, f), 'char_liu', 1, 0, 1, `f${f}`)
  for (const f of [156, 200, 10000]) assertPos(evalAt(scene, f), 'char_liu', 2, 0, 0, `f${f}`)
  for (const f of [0, 12, 48, 84, 100, 130, 156, 200, 10000]) {
    assertPos(evalAt(scene, f), 'char_zhang', 3, 0, 0, `zhang f${f}`)
  }
})

test('director path wins over fcurves, userKeys and a legacy path clip on the same character', () => {
  const doc = loadFixture()
  const pathNode: DraftNode = {
    id: 'path_legacy',
    type: 'path',
    name: 'legacy',
    visible: true,
    locked: false,
    transform: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    path: {
      source: 'draw',
      curve: 'polyline',
      closed: false,
      groundSnap: true,
      parameterization: 'time-ratio',
      smoothing: 0,
      points: [
        { id: 'p0', position: { x: 0, y: 0, z: -5 }, timeRatio: 0 },
        { id: 'p1', position: { x: 10, y: 0, z: -5 }, timeRatio: 1 },
      ],
    },
  } as DraftNode
  const legacy: PathMotionClip = {
    id: 'path_clip_liu',
    status: 'active',
    locked: false,
    source: 'semantic',
    target: { type: 'node', nodeId: 'char_liu' },
    pathNodeId: 'path_legacy',
    pathName: 'legacy',
    pathLength: 10,
    pathStartPercent: 0,
    pathEndPercent: 100,
    direction: 'forward',
    facing: 'path-tangent',
    frameStart: 0,
    frameEnd: 239,
    playback: { version: 1, speed: 1, loop: false, loopMode: 'none', baseDurationFrames: 239 },
  }
  doc.content.nodes.push(pathNode)
  doc.content.timeline.animation.pathMotionClips = [legacy]
  const fcurves = FCurveSet.empty()
  fcurves.upsertKey('char_liu', 'transform.position', 0, 0, 0)
  fcurves.upsertKey('char_liu', 'transform.position', 0, 239, -10)
  const scene = sceneFromDocument(doc, {
    fcurves,
    userKeys: { char_liu: { position: [makeKeyframe(0, [7, 3, 7]), makeKeyframe(239, [9, 3, 9])] } },
    userKeysEnabled: true,
    chainCameraMotion: false,
  })
  for (const f of [5, 60, 90, 220]) {
    const s = expectedSample(doc, f)
    assertPos(evalAt(scene, f), 'char_liu', s.x, 0, s.z, `f${f}`, 1e-9)
  }
})

test('cameras see the moved character (step runs before evaluateCameras)', () => {
  const doc = loadFixture()
  const cam = doc.content.nodes.find((n) => n.id === 'camera_1')!
  cam.camera!.lookAtTarget = { nodeId: 'char_liu', offset: { x: 0, y: 1, z: 0 } }
  const scene = sceneOf(doc)
  const at0 = xfOf(evalAt(scene, 0), 'camera_1').lookAt!
  const at100 = xfOf(evalAt(scene, 100), 'camera_1').lookAt!
  assert.ok(Math.abs(at0.x - -3) < 1e-6, `lookAt.x at 0 = ${at0.x}`)
  assert.ok(Math.abs(at100.x - 1) < 1e-6 && Math.abs(at100.z - 1) < 1e-6, `lookAt at 100 = ${JSON.stringify(at100)}`)
})

test('scenes without director paths evaluate exactly as before the hook', () => {
  const fixtureless = loadFixture()
  delete fixtureless.content.timeline.animation.waypointPathClips
  const emptied = loadFixture()
  emptied.content.timeline.animation.waypointPathClips = []
  const scenes: SceneContract[] = [sceneOf(fixtureless), sceneOf(emptied)]
  for (const { draft, fcurves } of DRAFT_FILES) {
    const doc = loadDraft(draft)
    scenes.push(sceneOf(doc, fcurves ? loadFcurves(fcurves) : null))
    const withEmpty = loadDraft(draft)
    withEmpty.content.timeline.animation.waypointPathClips = []
    scenes.push(sceneOf(withEmpty, fcurves ? loadFcurves(fcurves) : null))
  }
  for (const [i, scene] of scenes.entries()) {
    for (const f of [0, 11, 48, 100, 156, 400]) {
      assertSnapEqual(cloneNumbers(evalAt(scene, f)), cloneNumbers(evalWithoutHook(scene, f)), `scene ${i} f${f}`)
    }
  }
})

test('invalid clip, missing or non-character target: no throw, static position', () => {
  const bad = loadFixture()
  const clip = bad.content.timeline.animation.waypointPathClips![0]
  clip.waypoints[1].frame = 30 // before w1 (48): frames not increasing
  const missing = loadFixture()
  missing.content.timeline.animation.waypointPathClips![0].target.nodeId = 'nobody'
  const camTarget = loadFixture()
  camTarget.content.timeline.animation.waypointPathClips![0].target = { type: 'camera', nodeId: 'camera_1' }
  for (const doc of [bad, missing, camTarget]) {
    const scene = sceneOf(doc)
    for (const f of [0, 48, 100, 200]) {
      const snap = evalAt(scene, f)
      assertPos(snap, 'char_liu', -3, 0, 0, `f${f}`)
    }
  }
  const camSnap = evalAt(sceneOf(camTarget), 100)
  const ref = evalAt(sceneOf(loadFixture()), 100)
  assert.deepEqual(cloneNumbers(camSnap).transforms.camera_1, cloneNumbers(ref).transforms.camera_1)
})

test('D-03: rederiveWalkPaths never touches waypointPathClips', () => {
  const doc = loadFixture()
  const before = structuredClone(doc.content.timeline.animation.waypointPathClips)
  const fcurves = FCurveSet.empty()
  for (const [frame, x] of [[0, -3], [60, 0], [120, 3]] as const) {
    fcurves.upsertKey('char_liu', 'transform.position', 0, frame, x)
    fcurves.upsertKey('char_liu', 'transform.position', 1, frame, 0)
    fcurves.upsertKey('char_liu', 'transform.position', 2, frame, 0)
  }
  rederiveWalkPaths(doc, 'char_liu', fcurves)
  assert.deepEqual(doc.content.timeline.animation.waypointPathClips, before)
  for (const c of doc.content.timeline.animation.pathMotionClips) {
    if (c.target?.nodeId === 'char_liu') assert.equal(c.lockedReason, DERIVED_REASON)
  }
  rederiveWalkPaths(doc, 'char_liu', FCurveSet.empty())
  assert.deepEqual(doc.content.timeline.animation.waypointPathClips, before)
})

function inlineScene(y: number): { scene: SceneContract; doc: DirectorDocument } {
  const doc = loadFixture()
  const liu = doc.content.nodes.find((n) => n.id === 'char_liu')!
  liu.transform.position = { x: 0, y, z: 0 }
  liu.transform.rotation = { x: 0, y: 33, z: 0 }
  const clip: WaypointPathClip = {
    id: 'wpath_inline',
    target: { type: 'character', nodeId: 'char_liu' },
    frameStart: 0,
    frameEnd: 96,
    waypoints: [
      { id: 'w1', x: 4, z: 0, frame: 48 },
      { id: 'w2', x: 8, z: 4, frame: 96 },
    ],
  }
  doc.content.timeline.animation.waypointPathClips = [clip]
  return { scene: sceneOf(doc), doc }
}

test('rotation: travel yaw mid-leg, arrival tangent yaw after the end (no facings)', () => {
  const { scene, doc } = inlineScene(0)
  const clip = doc.content.timeline.animation.waypointPathClips![0]
  const liu = doc.content.nodes.find((n) => n.id === 'char_liu')!
  const plan = waypointPlanFor(liu, clip, 24)!
  const s: WaypointSample = { x: 0, z: 0, travelYaw: 0, phase: 'before', knot: 0, leg: 0 }
  for (const f of [20, 30, 40, 60, 80]) {
    sampleWaypointPlan(plan, f, s)
    const r = xfOf(evalAt(scene, f), 'char_liu').rotation
    assert.ok(Math.abs(r.y - s.travelYaw) < 1e-9, `f${f} yaw ${r.y} vs ${s.travelYaw}`)
    assert.equal(r.x, 0)
    assert.equal(r.z, 0)
  }
  const mid = xfOf(evalAt(scene, 30), 'char_liu').rotation.y
  assert.ok(mid > 45 && mid < 135, `f30 heading roughly +X, got ${mid}`)
  sampleWaypointPlan(plan, 96 - 1e-3, s)
  const arrival = s.travelYaw
  const end = xfOf(evalAt(scene, 200), 'char_liu').rotation.y
  const d = Math.abs(((end - arrival + 540) % 360) - 180)
  assert.ok(d < 1, `after-end yaw ${end} vs arrival ${arrival}`)
  assert.ok(end > 0 && end < 90, `arrival heading between +Z and +X, got ${end}`)
})

test('height follows the character y on every frame (D-07 / D-12)', () => {
  const { scene } = inlineScene(0.25)
  for (let f = 0; f <= 200; f++) {
    const p = xfOf(evalAt(scene, f), 'char_liu').position
    assert.equal(p.y, 0.25, `y at ${f}`)
  }
})
