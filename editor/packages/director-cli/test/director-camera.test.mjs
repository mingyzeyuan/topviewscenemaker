// Cross-runtime camera golden: the golden `frame` + `cuts` edits through the built @topview/3d-builder/evaluate dist
// must give the same camera reports and compiled move clips as builder src
// (src/evaluate/director/__tests__/directorMoveSync.test.ts writes director-camera.golden.json); D-18 hold in Node evaluate.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createFrameSnapshot, evaluateFrame, sceneFromDocument } from '@topview/3d-builder/evaluate'
import { runDirector } from '../director.mjs'

const fixtureRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../agent/topview_3d_cli/contracts/director-v1/fixtures',
)
const TOL = 1e-9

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

function sampleAt(c, k) {
  const v = (suffix) => c.motion.curves.find((cv) => cv.id.endsWith(`:${suffix}`)).keyframes[k].value
  // frame from the key time: one key per frame on a move, two keys (start, end) on a D-18 hold
  const ms = c.motion.curves[0].keyframes[k].time
  return { frame: c.frameStart + Math.round((ms * 24) / 1000), position: { x: v('px'), y: v('py'), z: v('pz') }, lookAt: { x: v('lx'), y: v('ly'), z: v('lz') }, fov: v('fov') }
}

/** Same digest as goldenOf in directorMoveSync.test.ts. */
function clipDigest(c) {
  const n = c.motion.curves[0].keyframes.length - 1
  return {
    id: c.id,
    cameraId: c.target.nodeId,
    frameStart: c.frameStart,
    frameEnd: c.frameEnd,
    director: c.director,
    keys: Object.fromEntries(c.motion.curves.map((cv) => [cv.id, cv.keyframes.length])),
    first: sampleAt(c, 0),
    mid: sampleAt(c, Math.floor(n / 2)),
    last: sampleAt(c, n),
  }
}

function applyGolden(golden) {
  const r = runDirector({ command: 'edit', document: load('director-scene.json'), fcurves: null, edits: golden.edits })
  assert.equal(r.ok, true, JSON.stringify(r))
  return JSON.parse(JSON.stringify(r))
}

test('director camera: dist output equals director-camera.golden.json', () => {
  const golden = load('director-camera.golden.json')
  const r = applyGolden(golden)
  assert.deepEqual(r.written, golden.written)
  assertNearDeep(r.resolved.filter((x) => x.kind === 'camera'), golden.resolved, 'resolved')
  assertNearDeep((r.document.content.timeline.animation.cameraMotionClips ?? []).map(clipDigest), golden.clips, 'clips')
  // the answer may add lint warnings for the written ids (writtenWarnings), so the golden warnings are a subset
  for (const w of golden.warnings) {
    assert.ok(r.warnings.some((x) => x.code === w.code && x.nodeId === w.nodeId), JSON.stringify(w))
  }
})

test('director camera: re-applying the golden edits writes nothing', () => {
  const golden = load('director-camera.golden.json')
  const first = applyGolden(golden)
  const staged = JSON.parse(JSON.stringify(first.document))
  const again = runDirector({ command: 'edit', document: staged, fcurves: null, edits: golden.edits })
  assert.equal(again.ok, true, JSON.stringify(again))
  assert.deepEqual(again.document, first.document)
  assert.ok((again.moves ?? []).length > 0)
  for (const m of again.moves) assert.equal(m.status, 'unchanged', JSON.stringify(m))
})

test('director camera: show lists framing and move status', () => {
  const golden = load('director-camera.golden.json')
  const { document } = applyGolden(golden)
  const s = runDirector({ command: 'show', document, fcurves: null })
  for (const id of ['cam_follow', 'cam_ots', 'cam_cu_zhang']) {
    const cam = s.cameras.find((c) => c.id === id)
    assert.ok(cam?.framing, id)
    const solved = golden.resolved.find((x) => x.id === id)
    assert.deepEqual(cam.framing.at, solved.at, id)
    assert.equal(cam.framing.focalLength, solved.focalLength, id)
    assert.equal(cam.framing.distance, solved.distance, id)
  }
  assert.equal(s.cameras.find((c) => c.id === 'camera_1').framing, null)
  const cuts = new Map(s.cuts.list.map((c) => [c.id, c]))
  const push = cuts.get('cut_3').move
  assert.equal(push.kind, 'push-in')
  assert.equal(push.status, 'compiled')
  assert.equal(push.clipId, 'cut_3__move')
  assert.equal(push.subject, 'char_zhang')
  const clip = golden.clips.find((c) => c.id === 'cut_3__move')
  // show rounds to 4 decimals, the baked keys to 5
  const near4 = (a, b, at) => {
    for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(a[k] - b[k]) <= 5e-5 + TOL, `${at}.${k}: ${a[k]} vs ${b[k]}`)
  }
  near4(push.poses.start.position, clip.first.position, 'start')
  near4(push.poses.end.position, clip.last.position, 'end')
  assert.equal(cuts.get('cut_1').move.status, 'compiled')
  assert.equal(cuts.get('cut_2').move.status, 'none')
})

/** The camera node as Node evaluate plays it on `frame` (the same evaluateFrame the export and Studio use). */
function cameraAt(document, cameraId, frame) {
  const snapshot = createFrameSnapshot()
  evaluateFrame(sceneFromDocument(document, { fcurves: null }), frame, snapshot)
  const xf = snapshot.transforms.get(cameraId)
  return { position: { ...xf.position }, lookAt: { ...xf.lookAt }, fov: xf.fov }
}

test('director camera: D-18 after a moving cut Node evaluate holds the move end pose until the timeline end', () => {
  const golden = load('director-camera.golden.json')
  const { document } = applyGolden(golden)
  // a move edit on the static OTS cut (156..199): its camera then holds the push-in end pose over 200..239
  const r = runDirector({ command: 'edit', document, fcurves: null, edits: [{ op: 'move', cut: 'cut_2', move: 'push-in' }] })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(r.written, ['cut_2', 'cut_2__move'])
  assert.deepEqual(r.holds, { written: ['cut_2__hold'], removed: [] })
  const clips = r.document.content.timeline.animation.cameraMotionClips
  // a rewrite keeps the other clips in order and puts the derived holds last
  assert.deepEqual(clips.map((c) => [c.id, c.frameStart, c.frameEnd]), [
    ['cut_1__move', 0, 155],
    ['cut_3__move', 200, 239],
    ['cut_2__move', 156, 199],
    ['cut_1__hold', 156, 239],
    ['cut_2__hold', 200, 239],
  ])
  for (const [cameraId, end, inside] of [['cam_ots', 199, [200, 220, 239]], ['cam_follow', 155, [156, 200, 239]]]) {
    const last = cameraAt(r.document, cameraId, end)
    for (const f of inside) assertNearDeep(cameraAt(r.document, cameraId, f), last, `${cameraId} frame ${f}`)
  }
  // without its hold the follow camera jumps back to its placed pose after the cut
  const bare = JSON.parse(JSON.stringify(r.document))
  bare.content.timeline.animation.cameraMotionClips = clips.filter((c) => c.id !== 'cut_1__hold')
  assert.notDeepEqual(cameraAt(bare, 'cam_follow', 200).position, cameraAt(bare, 'cam_follow', 155).position)
})
