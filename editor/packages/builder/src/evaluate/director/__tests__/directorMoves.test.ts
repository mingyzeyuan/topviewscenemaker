// Topview Director: camera move tests (CAM-01, D-01..D-03, D-08, D-18): ease, operator lag, deterministic clip bake,
// playback round trip through the upstream camera evaluator.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { CameraMotionClip, DirectorDocument, DraftNode, Vec3, WaypointPathClip } from '../../../contract/types'
import { directorDocumentSchema } from '../../../contract/validate'
import { evaluateCameraPose } from '../../camera/CameraRig'
import { focalLengthToFov } from '../../camera/focalLength'
import { createFrameSnapshot, prepareFrameSnapshot } from '../../FrameSnapshot'
import { evaluateFrame } from '../../evaluateFrame'
import { sceneFromDocument } from '../../sceneFromDocument'
import {
  DEFAULT_LAG_SECONDS,
  MOVE_CLIP_SUFFIX,
  MOVE_DEFAULTS,
  MOVE_EASE_SECONDS,
  SHOT_FRAMING,
  bakeHoldClip,
  bakeMoveClip,
  compileCutMove,
  createSubjectSampler,
  cutMoveSubject,
  dampSeries,
  dampStep,
  easeTrapezoid,
  frameFraction,
  isDirectorMoveClip,
  landmarkPoint,
  moveClipId,
  syncCameraMoves,
} from '../camera'
import type { CamSample, CompiledMove, MoveResult, MoveSpec, MoveTag } from '../camera'
import type { DirectorCut, ShotNote, ShotSize } from '../cuts'
import { cameraView, projectToView } from '../geometry'
import { ownedHash, stableStringify } from '../sceneScript'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures')
const FPS = 24
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(join(FIXTURES, 'director-scene.json'), 'utf8')) as DirectorDocument
}

/** The fixture's scene settings with no nodes, clips or cuts. */
function blank(): DirectorDocument {
  const doc = fixture()
  doc.content.nodes = []
  doc.content.timeline.animation.scriptClips = []
  doc.content.timeline.animation.waypointPathClips = []
  delete doc.content.editorial
  return doc
}

function near(actual: number, expected: number, label: string, tol = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected}`)
}

function nearVec(actual: Vec3, expected: Vec3, label: string, tol: number): void {
  near(actual.x, expected.x, `${label} x`, tol)
  near(actual.y, expected.y, `${label} y`, tol)
  near(actual.z, expected.z, `${label} z`, tol)
}

const v3 = (a: [number, number, number]): Vec3 => ({ x: a[0], y: a[1], z: a[2] })

function cameraNode(id = 'cam_a', position: Vec3 = { x: 0, y: 1.6, z: 6 }, lookAt: Vec3 = { x: 0, y: 1.4, z: 0 }, fov = 40): DraftNode {
  return {
    id,
    type: 'camera',
    name: id,
    visible: true,
    locked: false,
    transform: { position: { ...position }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    camera: { projection: 'perspective', fov, fovAxis: 'vertical', near: 0.1, far: 2000, isPrimary: true, lookAt: { ...lookAt } },
  } as DraftNode
}

function cutOf(id: string, cameraNodeId: string, s: number, e: number, director?: DirectorCut['director']): DirectorCut {
  return { id, cameraNodeId, sourceFrameStart: s, sourceFrameEnd: e, ...(director ? { director } : {}) }
}

/** n + 1 hand-made samples: a push toward -Z with a rising aim and a narrowing lens. */
function handSamples(n: number): CamSample[] {
  const out: CamSample[] = []
  for (let k = 0; k <= n; k++) {
    const t = k / n
    out.push({
      position: { x: 0.3 * Math.sin(t * 3), y: 1.6 + 0.1 * t, z: 6 - 2.5 * t },
      lookAt: { x: 0, y: 1.4 + 0.05 * t * t, z: 0.01 * k },
      fov: 40 - 12 * t,
    })
  }
  return out
}

const TAG: MoveTag = { cutId: 'cut_x', sequenceId: 'director_cuts', move: 'push-in', subject: 'char_a', inputs: 'abcd1234' }

describe('ease', () => {
  test('constants', () => {
    assert.equal(MOVE_EASE_SECONDS, 0.5)
    assert.equal(DEFAULT_LAG_SECONDS, 0.25)
  })

  test('easeTrapezoid: 0 -> 1, monotone, symmetric, gentle ends', () => {
    for (const [n, ramp] of [[48, 12], [10, 12], [7, 2], [100, 0]] as const) {
      near(easeTrapezoid(0, n, ramp), 0, `u(0) n=${n}`)
      near(easeTrapezoid(n, n, ramp), 1, `u(n) n=${n}`)
      let prev = -1
      for (let k = 0; k <= n; k++) {
        const u = easeTrapezoid(k, n, ramp)
        assert.ok(u >= prev - 1e-12, `non-decreasing at ${k} (n=${n})`)
        prev = u
        near(u + easeTrapezoid(n - k, n, ramp), 1, `symmetry ${k} n=${n}`)
      }
    }
    const n = 48
    const step = (k: number) => easeTrapezoid(k + 1, n, 12) - easeTrapezoid(k, n, 12)
    const mid = step(24)
    assert.ok(step(0) < mid / 4, `first step ${step(0)} vs middle ${mid}`)
    assert.ok(step(n - 1) < mid / 4, `last step ${step(n - 1)} vs middle ${mid}`)
    assert.equal(easeTrapezoid(0, 0, 12), 1)
    assert.equal(easeTrapezoid(-3, 48, 12), 0)
    assert.equal(easeTrapezoid(60, 48, 12), 1)
  })

  test('dampStep: a held target is approached without overshoot', () => {
    let x = 0
    let v = 0
    let prev = 0
    for (let i = 0; i < 48; i++) {
      const next = dampStep(x, v, 1, 8, 1 / FPS)
      x = next[0]
      v = next[1]
      assert.ok(x >= prev - 1e-12 && x <= 1 + 1e-12, `monotone at ${i}: ${x}`)
      prev = x
    }
    near(x, 1, 'settled after 2 s', 1e-3)
  })

  test('dampSeries: steady lag on a ramp, lag 0 copies, held target settles in 2 s', () => {
    const speed = 1.2
    const ramp: Vec3[] = []
    for (let i = 0; i <= 120; i++) ramp.push({ x: (speed * i) / FPS, y: 1, z: -2 })
    const lagged = dampSeries(ramp, 0.25, FPS)
    assert.equal(lagged.length, ramp.length)
    nearVec(lagged[0], ramp[0], 'starts on the first target', 1e-12)
    for (const i of [72, 96, 120]) {
      const trail = ramp[i].x - lagged[i].x
      assert.ok(Math.abs(trail - speed * 0.25) <= speed * 0.25 * 0.1, `trail at ${i}: ${trail}`)
      near(lagged[i].y, 1, 'y untouched', 1e-12)
      near(lagged[i].z, -2, 'z untouched', 1e-12)
    }
    const copy = dampSeries(ramp, 0, FPS)
    assert.deepEqual(copy, ramp)
    assert.notEqual(copy[0], ramp[0], 'a copy, not the same objects')

    const held: Vec3[] = [{ x: 0, y: 0, z: 0 }]
    for (let i = 1; i <= 48; i++) held.push({ x: 2, y: -1, z: 0.5 })
    const settled = dampSeries(held, 0.25, FPS)
    nearVec(settled[48], held[48], 'held target reached after 2 s', 1e-3)
    assert.deepEqual(dampSeries([], 0.25, FPS), [])
  })
})

describe('bake', () => {
  test('clip shape: ids, range, 7 linear curves, one key per frame, director tag', () => {
    const cut = cutOf('cut_x', 'cam_a', 24, 72)
    const samples = handSamples(48)
    const clip = bakeMoveClip(cut, 'cam_a', samples, FPS, TAG)
    assert.equal(MOVE_CLIP_SUFFIX, '__move')
    assert.equal(moveClipId('cut_x'), 'cut_x__move')
    assert.equal(clip.id, 'cut_x__move')
    assert.equal(clip.motion.id, 'cut_x__move')
    assert.match(clip.id, ID_RE)
    assert.match(clip.motion.id, ID_RE)
    assert.deepEqual(clip.target, { type: 'node', nodeId: 'cam_a' })
    assert.deepEqual(clip.focusTarget, { type: 'center' })
    assert.equal(clip.frameStart, 24)
    assert.equal(clip.frameEnd, 72)
    assert.equal(clip.trimStartMs, 0)
    assert.equal(clip.trimEndMs, 2000)
    assert.equal(clip.motion.durationMs, 2000)
    assert.deepEqual(clip.playback, { version: 1, speed: 1, loop: false, loopMode: 'ping-pong', baseDurationFrames: 48 })
    assert.equal(clip.motion.presetId, 'director-push-in')
    assert.equal(clip.motion.label, 'push-in')
    assert.equal(clip.motion.timeUnit, 'millisecond')
    assert.equal('source' in clip.motion, false, 'no motion.source (procedural playback)')
    assert.deepEqual(clip.motion.metadata, { cameraNodeId: 'cam_a', targetNodeId: 'char_a' })
    const sig = clip.motion.curves.map((c) => `${c.group}|${c.dataPath}|${c.arrayIndex}`)
    assert.deepEqual(sig, [
      'position|camera.position|0',
      'position|camera.position|1',
      'position|camera.position|2',
      'lookAt|camera.lookAt|0',
      'lookAt|camera.lookAt|1',
      'lookAt|camera.lookAt|2',
      'lens|camera.lens.fov|0',
    ])
    for (const c of clip.motion.curves) {
      assert.equal(c.extrapolation, 'constant')
      assert.equal(c.keyframes.length, 49)
      assert.ok(c.keyframes.every((k) => k.interpolation === 'linear'))
      assert.ok(c.id.startsWith('cut_x__move:'))
      for (const k of c.keyframes) assert.match(k.id, ID_RE)
      near(c.keyframes[48].time, 2000, 'last key time')
    }
    near(clip.motion.curves[2].keyframes[0].value, 6, 'pz first')
    near(clip.motion.curves[6].keyframes[48].value, 28, 'fov last')
    assert.deepEqual(clip.director, {
      cutId: 'cut_x',
      sequenceId: 'director_cuts',
      move: 'push-in',
      subject: 'char_a',
      inputs: 'abcd1234',
      written: ownedHash(clip),
    })
  })

  test('undefined tag fields are dropped; values rounded to 1e-5', () => {
    const cut = cutOf('cut_y', 'cam_a', 0, 2)
    const samples: CamSample[] = [0, 1, 2].map((k) => ({
      position: { x: 1 / 3 + k, y: -0.000001, z: 0 },
      lookAt: { x: 0, y: 0, z: 0 },
      fov: 50,
    }))
    const clip = bakeMoveClip(cut, 'cam_a', samples, FPS, { cutId: 'cut_y', sequenceId: 's', move: 'track', inputs: 'i' })
    assert.deepEqual(Object.keys(clip.director).sort(), ['cutId', 'inputs', 'move', 'sequenceId', 'written'])
    assert.deepEqual(clip.motion.metadata, { cameraNodeId: 'cam_a' })
    assert.equal(clip.motion.curves[0].keyframes[0].value, 0.33333)
    assert.ok(Object.is(clip.motion.curves[1].keyframes[0].value, 0), 'no -0')
    near(clip.motion.curves[0].keyframes[1].time, 41.667, 'key time rounded to 1e-3 ms')
    const withScript = bakeMoveClip(cut, 'cam_a', samples, FPS, { cutId: 'cut_y', sequenceId: 's', move: 'track', inputs: 'i', scriptId: 'sc' })
    assert.equal(withScript.director.scriptId, 'sc')
  })

  test('deterministic: bake twice gives byte-identical clips', () => {
    const cut = cutOf('cut_x', 'cam_a', 24, 72)
    const a = bakeMoveClip(cut, 'cam_a', handSamples(48), FPS, TAG)
    const b = bakeMoveClip(cut, 'cam_a', handSamples(48), FPS, TAG)
    assert.equal(stableStringify(a), stableStringify(b))
    assert.equal(JSON.stringify(a), JSON.stringify(b))
  })

  test('isDirectorMoveClip', () => {
    const clip = bakeMoveClip(cutOf('cut_x', 'cam_a', 24, 72), 'cam_a', handSamples(48), FPS, TAG)
    assert.equal(isDirectorMoveClip(clip), true)
    const upstream = { ...clip, motion: { ...clip.motion, presetId: 'push_in' } } as CameraMotionClip
    delete (upstream as { director?: unknown }).director
    assert.equal(isDirectorMoveClip(upstream), false)
    assert.equal(isDirectorMoveClip({ ...clip, motion: { ...clip.motion, presetId: 'push_in' } }), false)
    assert.equal(isDirectorMoveClip(null), false)
    assert.equal(isDirectorMoveClip({ director: { cutId: 'c' } }), false)
  })
})

describe('roundtrip', () => {
  const pose = (p: { position: number[]; lookAt: number[]; fov: number }): CamSample => ({
    position: v3(p.position as [number, number, number]),
    lookAt: v3(p.lookAt as [number, number, number]),
    fov: p.fov,
  })

  function nearSample(actual: CamSample, expected: CamSample, label: string, tol = 1e-4): void {
    nearVec(actual.position, expected.position, `${label} position`, tol)
    nearVec(actual.lookAt, expected.lookAt, `${label} lookAt`, tol)
    near(actual.fov, expected.fov, `${label} fov`, tol)
  }

  test('evaluateCameraPose reproduces every sample; frames outside the cut are static', () => {
    const node = cameraNode()
    const samples = handSamples(48)
    const clip = bakeMoveClip(cutOf('cut_x', 'cam_a', 24, 72), 'cam_a', samples, FPS, TAG)
    for (let f = 24; f <= 72; f++) {
      nearSample(pose(evaluateCameraPose(node, [clip], f, FPS)), samples[f - 24], `frame ${f}`)
    }
    const placed: CamSample = { position: node.transform.position, lookAt: node.camera!.lookAt!, fov: 40 }
    nearSample(pose(evaluateCameraPose(node, [clip], 23, FPS)), placed, 'frame 23', 1e-12)
    nearSample(pose(evaluateCameraPose(node, [clip], 73, FPS)), placed, 'frame 73', 1e-12)
  })

  test('odd frame counts still land on the keys', () => {
    const node = cameraNode()
    const samples = handSamples(49)
    const clip = bakeMoveClip(cutOf('cut_o', 'cam_a', 10, 59), 'cam_a', samples, FPS, { ...TAG, cutId: 'cut_o' })
    for (let f = 10; f <= 59; f++) nearSample(pose(evaluateCameraPose(node, [clip], f, FPS)), samples[f - 10], `frame ${f}`)
  })

  test('two moves on one camera: frames between the cuts hold the first move end pose (D-18, replaces 3.1 D-08)', () => {
    const doc = blank()
    doc.content.nodes.push(cameraNode())
    const aSamples = handSamples(48)
    const a = bakeMoveClip(cutOf('cut_x', 'cam_a', 24, 72), 'cam_a', aSamples, FPS, TAG)
    const bSamples = handSamples(24).map((c) => ({ ...c, position: { ...c.position, x: c.position.x + 2 } }))
    const b = bakeMoveClip(cutOf('cut_z', 'cam_a', 120, 144), 'cam_a', bSamples, FPS, { ...TAG, cutId: 'cut_z', move: 'track' })
    // hand-made clips stand in for moves edited in Studio (written no longer matches), so the sync keeps them as they
    // are and only derives the holds
    a.director.written = 'edited00'
    b.director.written = 'edited00'
    doc.content.timeline.animation.cameraMotionClips = [a, b]
    doc.content.editorial = {
      version: 1,
      activeSequenceId: 'director_cuts',
      sequences: [
        {
          id: 'director_cuts',
          clips: [
            cutOf('cut_w', 'cam_a', 0, 23, { shot: { size: 'wide', move: 'static' } }),
            cutOf('cut_x', 'cam_a', 24, 72, { shot: { size: 'close', move: 'push-in' } }),
            cutOf('cut_y', 'cam_a', 73, 119, { shot: { size: 'wide', move: 'static' } }),
            cutOf('cut_z', 'cam_a', 120, 144, { shot: { size: 'close', move: 'track' } }),
          ],
        },
      ],
    }
    const r = syncCameraMoves(doc, null)
    assert.deepEqual(r.holds, { written: ['cut_x__hold', 'cut_z__hold'], removed: [] })
    const clips = r.document.content.timeline.animation.cameraMotionClips!
    assert.deepEqual(
      clips.map((c) => [c.id, c.frameStart, c.frameEnd]),
      [
        ['cut_x__move', 24, 72],
        ['cut_z__move', 120, 144],
        ['cut_x__hold', 73, 119],
        ['cut_z__hold', 145, doc.content.timeline.frameEnd],
      ],
    )
    const node = r.document.content.nodes[0]
    const placed: CamSample = { position: node.transform.position, lookAt: node.camera!.lookAt!, fov: 40 }
    nearSample(pose(evaluateCameraPose(node, clips, 10, FPS)), placed, 'frame 10 before the first move', 1e-12)
    for (const f of [73, 96, 119]) nearSample(pose(evaluateCameraPose(node, clips, f, FPS)), aSamples[48], `frame ${f}`, 1e-5)
    nearSample(pose(evaluateCameraPose(node, clips, 120, FPS)), bSamples[0], 'frame 120: the next move starts from its first sample')
    nearSample(pose(evaluateCameraPose(node, clips, 130, FPS)), bSamples[10], 'frame 130 in the second cut')
    nearSample(pose(evaluateCameraPose(node, clips, 30, FPS)), aSamples[6], 'frame 30 in the first cut')
    nearSample(pose(evaluateCameraPose(node, clips, 200, FPS)), bSamples[24], 'frame 200 after the last move', 1e-5)
  })

  test('playback: sceneFromDocument + evaluateFrame drive the camera slot from the clip', () => {
    const doc = blank()
    doc.content.nodes.push(cameraNode())
    const samples = handSamples(48)
    const clip = bakeMoveClip(cutOf('cut_x', 'cam_a', 24, 72), 'cam_a', samples, FPS, TAG)
    // D-18: the hold the move sync writes after the move
    const hold = bakeHoldClip(clip.id, 'cut_x', 'cam_a', 73, doc.content.timeline.frameEnd, samples[48], FPS)
    doc.content.timeline.animation.cameraMotionClips = [clip, hold]
    const scene = sceneFromDocument(doc)
    const snap = createFrameSnapshot()
    prepareFrameSnapshot(snap, scene.nodes.map((n) => n.id))
    evaluateFrame(scene, 48, snap)
    assert.ok(snap.camera)
    nearVec(snap.camera.position, samples[24].position, 'active camera position', 1e-4)
    nearVec(snap.camera.lookAt, samples[24].lookAt, 'active camera lookAt', 1e-4)
    near(snap.camera.fov, samples[24].fov, 'active camera fov', 1e-4)
    const xf = snap.transforms.get('cam_a')
    assert.ok(xf)
    nearVec(xf.position, samples[24].position, 'camera node transform', 1e-4)
    evaluateFrame(scene, 80, snap)
    nearVec(snap.camera.position, samples[48].position, 'after the cut: held end pose', 1e-4)
    nearVec(snap.camera.lookAt, samples[48].lookAt, 'after the cut: held end lookAt', 1e-4)
  })

  test('directorDocumentSchema keeps the clip and its director tag', () => {
    const doc = blank()
    doc.content.nodes.push(cameraNode())
    const clip = bakeMoveClip(cutOf('cut_x', 'cam_a', 24, 72), 'cam_a', handSamples(48), FPS, TAG)
    doc.content.timeline.animation.cameraMotionClips = [clip]
    const parsed = directorDocumentSchema.parse(JSON.parse(JSON.stringify(doc)))
    const back = parsed.content.timeline.animation.cameraMotionClips[0] as CameraMotionClip & { director?: unknown }
    assert.deepEqual(back.director, clip.director)
    assert.equal(isDirectorMoveClip(back), true)
    assert.equal(ownedHash(back), clip.director.written, 'hash survives a parse round trip')
  })
})

// ---------------------------------------------------------------- move generators

const FEMALE = 'a3d_char_30ec53c93eae4173946b38639691ebe0'
const H = 1.6

function charNode(id: string, at: Vec3, yaw = 0): DraftNode {
  return {
    id,
    type: 'character',
    name: id,
    visible: true,
    locked: false,
    transform: { position: { ...at }, rotation: { x: 0, y: yaw, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    metadata: { assetId: FEMALE },
  }
}

/** Straight walk from the character's placed position to `to`, departing at frameStart, arriving at frameEnd. */
function walk(nodeId: string, frameStart: number, to: { x: number; z: number }, frameEnd: number): WaypointPathClip {
  return {
    id: `wpath_${nodeId}`,
    target: { type: 'character', nodeId },
    frameStart,
    frameEnd,
    waypoints: [{ id: 'w1', x: to.x, z: to.z, frame: frameEnd }],
  }
}

function sceneDoc(opts: { camera?: DraftNode; chars?: DraftNode[]; walks?: WaypointPathClip[] }): DirectorDocument {
  const doc = blank()
  doc.content.nodes.push(opts.camera ?? cameraNode(), ...(opts.chars ?? []))
  doc.content.timeline.animation.waypointPathClips = opts.walks ?? []
  return doc
}

/** A character standing at the origin facing +Z, a camera 3 m in front of it. */
function staticDoc(): DirectorDocument {
  return sceneDoc({
    camera: cameraNode('cam_a', { x: 0, y: 1.4, z: 3 }, { x: 0, y: 1.3, z: 0 }, 30),
    chars: [charNode('char_w', { x: 0, y: 0, z: 0 })],
  })
}

/** A walker crossing in front of the camera: (-2, 0) -> (2, 0) facing +X, frames 12..108, camera at z = 6. */
function walkerDoc(lookAt: Vec3 = { x: 0, y: 1.2, z: 0 }): DirectorDocument {
  return sceneDoc({
    camera: cameraNode('cam_a', { x: 0, y: 1.6, z: 6 }, lookAt, 40),
    chars: [charNode('char_w', { x: -2, y: 0, z: 0 }, 90)],
    walks: [walk('char_w', 12, { x: 2, z: 0 }, 108)],
  })
}

function moveCut(s: number, e: number, shot: ShotNote, move?: MoveSpec, cameraNodeId = 'cam_a'): DirectorCut {
  return cutOf('cut_m', cameraNodeId, s, e, { shot, ...(move ? { move } : {}) } as DirectorCut['director'])
}

function compile(doc: DirectorDocument, cut: DirectorCut, fcurves: unknown = null): MoveResult {
  return compileCutMove(createSubjectSampler(doc, fcurves), cut, { sequenceId: 'director_cuts', fps: FPS, fcurves })
}

function value(res: MoveResult): CompiledMove {
  assert.ok(res.ok, `compile failed: ${res.ok ? '' : `${res.code} ${res.message}`}`)
  assert.ok(res.value, 'expected a compiled move')
  return res.value
}

const centre = (size: ShotSize): number => (SHOT_FRAMING[size].bottom + SHOT_FRAMING[size].top) / 2
const bandPoint = (size: ShotSize, at: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 => ({ x: at.x, y: at.y + centre(size) * H, z: at.z })
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z })
const len = (a: Vec3): number => Math.hypot(a.x, a.y, a.z)
const angleDeg = (a: Vec3, b: Vec3): number =>
  (Math.acos(Math.min(1, Math.max(-1, (a.x * b.x + a.y * b.y + a.z * b.z) / (len(a) * len(b))))) * 180) / Math.PI

/** Per-frame change of a sample value (vector distance or scalar difference). */
function steps(samples: CamSample[], pick: (c: CamSample) => Vec3 | number): number[] {
  const out: number[] = []
  for (let k = 1; k < samples.length; k++) {
    const a = pick(samples[k - 1])
    const b = pick(samples[k])
    out.push(typeof a === 'number' ? Math.abs((b as number) - a) : dist(a, b as Vec3))
  }
  return out
}

function assertEased(d: number[], label: string): void {
  const peak = Math.max(...d)
  assert.ok(peak > 1e-6, `${label}: something moves`)
  assert.ok(d[0] < peak / 4, `${label}: first step ${d[0]} vs peak ${peak}`)
  assert.ok(d[d.length - 1] < peak / 4, `${label}: last step ${d[d.length - 1]} vs peak ${peak}`)
}

function framingRecord(size: ShotSize, subject = 'char_w'): unknown {
  return { framing: { request: { subjects: [subject], size, at: 0 }, solved: { frame: 0, distance: 2, focalLength: 50 } } }
}

describe('push-pull', () => {
  test('MOVE_DEFAULTS', () => {
    assert.deepEqual(MOVE_DEFAULTS, { lag: 0.25, followBehind: 2.0, followBeside: 1.8, followAboveEyes: 0.2, trackMinTravel: 0.2, minFrames: 2 })
  })

  test('push-in from medium: one size step tighter, fixed lens, starts on the placed pose, eased', () => {
    const doc = staticDoc()
    const mv = value(compile(doc, moveCut(0, 48, { size: 'medium', move: 'push-in' }, { subject: 'char_w' })))
    assert.equal(mv.samples.length, 49)
    assert.equal(mv.cutId, 'cut_m')
    assert.equal(mv.cameraId, 'cam_a')
    assert.equal(mv.move, 'push-in')
    assert.equal(mv.subject, 'char_w')
    const first = mv.samples[0]
    const last = mv.samples[48]
    nearVec(first.position, { x: 0, y: 1.4, z: 3 }, 'first position', 1e-4)
    nearVec(first.lookAt, { x: 0, y: 1.3, z: 0 }, 'first lookAt', 1e-4)
    for (const c of mv.samples) near(c.fov, 30, 'fov fixed (dolly)', 1e-9)
    const ratio = dist(last.position, bandPoint('close')) / dist(first.position, bandPoint('medium'))
    near(ratio, frameFraction('close') / frameFraction('medium'), 'distance ratio', 1e-3)
    assertEased(steps(mv.samples, (c) => c.position), 'push-in position')
  })

  test('push-in to a given size, by metres; pull-out one step looser', () => {
    const doc = staticDoc()
    const d0 = dist({ x: 0, y: 1.4, z: 3 }, bandPoint('medium'))
    const to = value(compile(doc, moveCut(0, 48, { size: 'medium', move: 'push-in' }, { subject: 'char_w', to: 'extreme-close' })))
    near(dist(to.samples[48].position, bandPoint('extreme-close')) / d0, frameFraction('extreme-close') / frameFraction('medium'), 'to ratio', 1e-3)
    const metres = value(compile(doc, moveCut(0, 48, { size: 'medium', move: 'push-in' }, { subject: 'char_w', metres: 0.5 })))
    near(dist(metres.samples[48].position, bandPoint('medium')), d0 - 0.5, 'metres', 1e-6)
    assertEased(steps(metres.samples, (c) => c.position), 'metres position')
    const pull = value(compile(doc, moveCut(0, 48, { size: 'medium', move: 'pull-out' }, { subject: 'char_w' })))
    near(dist(pull.samples[48].position, bandPoint('full')) / d0, frameFraction('full') / frameFraction('medium'), 'pull ratio', 1e-3)
    assertEased(steps(pull.samples, (c) => c.position), 'pull position')
  })

  test('no next size and no metres -> DIRECTOR_EDIT_INVALID naming metres', () => {
    const doc = staticDoc()
    for (const [size, move] of [['extreme-close', 'push-in'], ['wide', 'pull-out']] as const) {
      const res = compile(doc, moveCut(0, 48, { size, move }, { subject: 'char_w' }))
      assert.equal(res.ok, false, `${move} from ${size}`)
      if (!res.ok) {
        assert.equal(res.code, 'DIRECTOR_EDIT_INVALID')
        assert.match(res.message, /metres/)
      }
    }
    const ok = compile(doc, moveCut(0, 48, { size: 'extreme-close', move: 'push-in' }, { subject: 'char_w', metres: 0.2 }))
    assert.ok(ok.ok && ok.value, 'metres makes it valid')
  })

  test('current size: shot size, else framing record, else nearest by frame height', () => {
    const framed = staticDoc()
    ;(framed.content.nodes[0] as DraftNode & { director?: unknown }).director = framingRecord('close')
    const d0Close = dist({ x: 0, y: 1.4, z: 3 }, bandPoint('close'))
    const fromRecord = value(compile(framed, moveCut(0, 48, { move: 'push-in' })))
    assert.equal(fromRecord.subject, 'char_w', 'subject from the framing record')
    near(dist(fromRecord.samples[48].position, bandPoint('extreme-close')) / d0Close, frameFraction('extreme-close') / frameFraction('close'), 'record size', 1e-3)

    const d0Medium = dist({ x: 0, y: 1.4, z: 3 }, bandPoint('medium'))
    const shotWins = value(compile(framed, moveCut(0, 48, { size: 'medium', move: 'push-in' })))
    near(dist(shotWins.samples[48].position, bandPoint('close')) / d0Medium, frameFraction('close') / frameFraction('medium'), 'shot size wins', 1e-3)

    // frame height at the chest = full shot (F = 2 d tan(fov / 2) / H = 1.12)
    const chest = { x: 0, y: 0.72 * H, z: 0 }
    const d = (frameFraction('full') * H) / (2 * Math.tan((20 * Math.PI) / 180))
    const nearest = sceneDoc({
      camera: cameraNode('cam_a', { x: 0, y: chest.y, z: d }, chest, 40),
      chars: [charNode('char_w', { x: 0, y: 0, z: 0 })],
    })
    const guessed = value(compile(nearest, moveCut(0, 48, { move: 'push-in' }, { subject: 'char_w' })))
    near(dist(guessed.samples[0].position, chest), d, 'starts at d', 1e-6)
    near(dist(guessed.samples[48].position, bandPoint('medium')) / d, frameFraction('medium') / frameFraction('full'), 'nearest size', 1e-3)
  })

  test('no subject: dolly along the view axis by metres or by the size-step ratio', () => {
    const doc = sceneDoc({ camera: cameraNode('cam_a', { x: 1, y: 1.6, z: 5 }, { x: 0, y: 1.2, z: 0 }, 40) })
    const p0 = { x: 1, y: 1.6, z: 5 }
    const l0 = { x: 0, y: 1.2, z: 0 }
    const axis = sub(l0, p0)
    const unitAxis = { x: axis.x / len(axis), y: axis.y / len(axis), z: axis.z / len(axis) }
    const mv = value(compile(doc, moveCut(0, 48, { move: 'push-in' }, { metres: 1 })))
    assert.equal(mv.subject, undefined)
    nearVec(mv.samples[48].position, { x: p0.x + unitAxis.x, y: p0.y + unitAxis.y, z: p0.z + unitAxis.z }, 'one metre along the axis', 1e-9)
    for (const c of mv.samples) nearVec(c.lookAt, l0, 'aim fixed', 1e-9)
    assertEased(steps(mv.samples, (c) => c.position), 'no-subject push')

    // fixture camera_1, shot medium, no framing record, no metres
    const fx = fixture()
    const cut = moveCut(0, 48, { size: 'medium', move: 'push-in' }, undefined, 'camera_1')
    assert.equal(cutMoveSubject(fx, cut), undefined)
    const c1 = value(compile(fx, cut))
    const d0 = dist({ x: 0, y: 1.6, z: 8 }, { x: 0, y: 1, z: 0 })
    near(dist(c1.samples[48].position, c1.samples[48].lookAt), (d0 * frameFraction('close')) / frameFraction('medium'), 'size step ratio', 1e-6)
    near(angleDeg(sub(c1.samples[48].lookAt, c1.samples[48].position), { x: 0, y: -0.6, z: -8 }), 0, 'same axis', 1e-6)

    const unknown = compile(fx, moveCut(0, 48, { move: 'push-in' }, undefined, 'camera_1'))
    assert.equal(unknown.ok, false, 'no size known and no metres')
    if (!unknown.ok) assert.equal(unknown.code, 'DIRECTOR_EDIT_INVALID')
  })
})

describe('zoom', () => {
  test('position fixed, tan(fov/2) scales by the size ratio, eased', () => {
    const doc = staticDoc()
    const mv = value(compile(doc, moveCut(0, 48, { size: 'medium', move: 'push-in' }, { subject: 'char_w', zoom: true })))
    for (const c of mv.samples) {
      nearVec(c.position, { x: 0, y: 1.4, z: 3 }, 'position fixed', 1e-12)
      nearVec(c.lookAt, { x: 0, y: 1.3, z: 0 }, 'aim fixed', 1e-12)
    }
    const t0 = Math.tan((mv.samples[0].fov * Math.PI) / 360)
    const t1 = Math.tan((mv.samples[48].fov * Math.PI) / 360)
    near(mv.samples[0].fov, 30, 'starts at the placed fov', 1e-9)
    near(t1 / t0, frameFraction('close') / frameFraction('medium'), 'tan ratio', 1e-3)
    assertEased(steps(mv.samples, (c) => c.fov), 'zoom fov')
  })

  test('lens target honoured; a clamped lens warns CAMERA_FOV_CLAMPED', () => {
    const doc = staticDoc()
    const res = compile(doc, moveCut(0, 48, { size: 'medium', move: 'push-in' }, { subject: 'char_w', zoom: true, lens: 85 }))
    const mv = value(res)
    near(mv.samples[48].fov, focalLengthToFov(85), 'lens 85', 1e-9)
    assert.ok(res.ok && !res.warnings.some((w) => w.code === 'CAMERA_FOV_CLAMPED'))
    const clamped = compile(doc, moveCut(0, 48, { size: 'medium', move: 'push-in' }, { subject: 'char_w', zoom: true, lens: 200 }))
    near(value(clamped).samples[48].fov, 12, 'clamped to 12 degrees', 1e-9)
    assert.ok(clamped.ok && clamped.warnings.some((w) => w.code === 'CAMERA_FOV_CLAMPED' && w.cutId === 'cut_m'))
  })
})

describe('pan', () => {
  test('keep framed on a walker: position fixed, the eyes hold their screen x', () => {
    const doc = walkerDoc({ x: -1.6, y: 1.3, z: 0 })
    const mv = value(compile(doc, moveCut(0, 120, { size: 'medium', move: 'pan' }, { subject: 'char_w' })))
    const sampler = createSubjectSampler(doc, null)
    const d0 = dist({ x: 0, y: 1.6, z: 6 }, { x: -1.6, y: 1.3, z: 0 })
    let x0: number | null = null
    for (let k = 0; k <= 120; k++) {
      const c = mv.samples[k]
      nearVec(c.position, { x: 0, y: 1.6, z: 6 }, 'position fixed', 1e-12)
      near(dist(c.position, c.lookAt), d0, 'aim distance constant', 1e-9)
      const view = cameraView({ position: c.position, rotation: { x: 0, y: 0, z: 0 }, lookAt: c.lookAt, fov: c.fov }, 16 / 9)
      const p = projectToView(view, landmarkPoint(sampler.pose('char_w', k)!, 'eyes'))
      assert.ok(p)
      if (x0 === null) x0 = p.x
      assert.ok(Math.abs(p.x - x0) < 0.15, `frame ${k}: eyes x ${p.x} vs ${x0}`)
    }
    const yaw = (c: CamSample) => Math.atan2(c.lookAt.x - c.position.x, c.lookAt.z - c.position.z)
    assert.ok(Math.abs(yaw(mv.samples[120]) - yaw(mv.samples[0])) > 0.5, 'the camera actually turns')
  })

  test('sweep to an aim point and to a node: ends pointing at it, distance constant, eased', () => {
    const doc = staticDoc()
    const aim = { x: 3, y: 1, z: 0 }
    const mv = value(compile(doc, moveCut(0, 48, { move: 'pan' }, { aim })))
    const p0 = { x: 0, y: 1.4, z: 3 }
    const d0 = dist(p0, { x: 0, y: 1.3, z: 0 })
    for (const c of mv.samples) {
      nearVec(c.position, p0, 'position fixed', 1e-12)
      near(dist(c.position, c.lookAt), d0, 'distance constant', 1e-9)
    }
    const last = mv.samples[48]
    assert.ok(angleDeg(sub(last.lookAt, last.position), sub(aim, p0)) < 0.5, 'ends on the aim')
    assertEased(steps(mv.samples, (c) => c.lookAt), 'sweep lookAt')

    const two = staticDoc()
    two.content.nodes.push(charNode('char_z', { x: -2, y: 0, z: 1 }))
    const toNode = value(compile(two, moveCut(0, 48, { size: 'medium', move: 'pan' }, { aim: 'char_z' })))
    const end = toNode.samples[48]
    assert.ok(angleDeg(sub(end.lookAt, end.position), sub(bandPoint('medium', { x: -2, y: 0, z: 1 }), p0)) < 0.5, 'ends on the node')
  })
})

describe('track', () => {
  test('walker crossing: displacement parallel to the travel, rigid aim, eased by the walk; bakes exactly', () => {
    const doc = walkerDoc()
    const cut = moveCut(0, 120, { size: 'medium', move: 'track' }, { subject: 'char_w' })
    const mv = value(compile(doc, cut))
    const p0 = { x: 0, y: 1.6, z: 6 }
    const off0 = sub({ x: 0, y: 1.2, z: 0 }, p0)
    for (const c of mv.samples) {
      const d = sub(c.position, p0)
      assert.ok(Math.abs(d.y) < 1e-12, 'height fixed')
      assert.ok(Math.abs(d.z) <= 1e-3 * Math.max(1, len(d)), `parallel to +X travel: ${d.z}`)
      nearVec(sub(c.lookAt, c.position), off0, 'aim offset constant', 1e-9)
    }
    assert.ok(mv.samples[120].position.x - p0.x > 3, 'trucks with the walker')
    assertEased(steps(mv.samples, (c) => c.position), 'track position')

    const clip = bakeMoveClip(cut, 'cam_a', mv.samples, FPS, { cutId: 'cut_m', sequenceId: 'director_cuts', move: 'track', subject: 'char_w', inputs: mv.inputs })
    const node = doc.content.nodes[0]
    for (let f = 0; f <= 120; f++) {
      const p = evaluateCameraPose(node, [clip], f, FPS)
      nearVec(v3(p.position as [number, number, number]), mv.samples[f].position, `played frame ${f}`, 1e-4)
    }
  })

  test('static walker without metres -> no clip + CAMERA_MOVE_SUBJECT_STATIC', () => {
    const doc = sceneDoc({
      camera: cameraNode('cam_a', { x: 0, y: 1.6, z: 6 }, { x: 0, y: 1.2, z: 0 }, 40),
      chars: [charNode('char_w', { x: 0, y: 0, z: 0 }, 90)],
      walks: [walk('char_w', 12, { x: 0.1, z: 0 }, 60)],
    })
    const res = compile(doc, moveCut(0, 120, { move: 'track' }, { subject: 'char_w' }))
    assert.ok(res.ok)
    assert.equal(res.value, null)
    assert.deepEqual(res.warnings.map((w) => [w.code, w.nodeId]), [['CAMERA_MOVE_SUBJECT_STATIC', 'char_w']])
  })

  test('metres + direction on a static subject: slides along the camera left, eased', () => {
    const doc = staticDoc()
    const mv = value(compile(doc, moveCut(0, 48, { move: 'track' }, { subject: 'char_w', metres: 1, direction: 'left' })))
    nearVec(mv.samples[48].position, { x: -1, y: 1.4, z: 3 }, 'one metre to the camera left', 1e-9)
    nearVec(mv.samples[48].lookAt, { x: -1, y: 1.3, z: 0 }, 'aim slides too', 1e-9)
    assertEased(steps(mv.samples, (c) => c.position), 'slide')
    const right = value(compile(doc, moveCut(0, 48, { move: 'track' }, { metres: 0.5 })))
    nearVec(right.samples[48].position, { x: 0.5, y: 1.4, z: 3 }, 'default right, no subject', 1e-9)
  })
})

describe('follow', () => {
  const followCut = (move: MoveSpec) => moveCut(0, 120, { size: 'medium', move: 'follow' }, { subject: 'char_w', ...move })

  test('behind at 2 m: fixed horizontal distance, behind the heading, eye height + 0.2 m', () => {
    const mv = value(compile(walkerDoc(), followCut({ side: 'behind', distance: 2 })))
    for (const k of [40, 60, 80]) {
      const c = mv.samples[k]
      near(Math.hypot(c.position.x - c.lookAt.x, c.position.z - c.lookAt.z), 2, `frame ${k} distance`, 0.05)
      assert.ok(c.position.x - c.lookAt.x < -1.9, `frame ${k}: behind the +X heading`)
      near(c.position.y - c.lookAt.y, (0.93 - centre('medium')) * H + 0.2, 'above the eyes', 1e-9)
    }
    assertEased(steps(mv.samples, (c) => c.position), 'follow position')
  })

  test('left at the default 1.8 m: camera on the subject left', () => {
    const mv = value(compile(walkerDoc(), followCut({ side: 'left' })))
    const c = mv.samples[60]
    near(c.position.z - c.lookAt.z, -MOVE_DEFAULTS.followBeside, 'left of a +X walker is -Z', 0.05)
    near(c.position.x - c.lookAt.x, 0, 'level with the subject', 0.05)
  })

  test('lag: trails a lag-0 compile by about lag seconds of travel', () => {
    const doc = walkerDoc()
    const lagged = value(compile(doc, followCut({ side: 'behind', distance: 2, lag: 0.25 })))
    const locked = value(compile(doc, followCut({ side: 'behind', distance: 2, lag: 0 })))
    const sampler = createSubjectSampler(doc, null)
    const a = sampler.pose('char_w', 59)!
    const b = sampler.pose('char_w', 61)!
    const speed = (Math.hypot(b.x - a.x, b.z - a.z) / 2) * FPS
    const trail = locked.samples[60].position.x - lagged.samples[60].position.x
    assert.ok(Math.abs(trail - 0.25 * speed) <= 0.25 * speed * 0.2, `trail ${trail} vs ${0.25 * speed}`)
  })

  test('no side or distance: keeps the placed camera offset (starts on the placed pose)', () => {
    const mv = value(compile(walkerDoc(), followCut({})))
    nearVec(mv.samples[0].position, { x: 0, y: 1.6, z: 6 }, 'placed pose', 1e-9)
  })
})

describe('errors', () => {
  test('moves that need a subject refuse without one', () => {
    const doc = staticDoc()
    for (const [move, spec] of [['pan', undefined], ['track', undefined], ['follow', undefined], ['track', { lag: 0.1 }]] as const) {
      const res = compile(doc, moveCut(0, 48, { move }, spec))
      assert.equal(res.ok, false, move)
      if (!res.ok) assert.equal(res.code, 'DIRECTOR_MOVE_SUBJECT_REQUIRED', move)
    }
  })

  test('a subject that no longer exists -> no clip + CAMERA_MOVE_SUBJECT_MISSING', () => {
    const doc = staticDoc()
    for (const move of ['push-in', 'pan', 'track', 'follow'] as const) {
      const res = compile(doc, moveCut(0, 48, { size: 'medium', move }, { subject: 'ghost' }))
      assert.ok(res.ok, move)
      assert.equal(res.value, null)
      assert.deepEqual(res.warnings.map((w) => [w.code, w.nodeId, w.cutId]), [['CAMERA_MOVE_SUBJECT_MISSING', 'ghost', 'cut_m']])
    }
    const aimGone = compile(doc, moveCut(0, 48, { move: 'pan' }, { aim: 'ghost' }))
    assert.ok(aimGone.ok && aimGone.value === null && aimGone.warnings[0].code === 'CAMERA_MOVE_SUBJECT_MISSING')
  })

  test('static, no shot note, one-frame cut, missing camera -> no clip', () => {
    const doc = staticDoc()
    for (const cut of [
      moveCut(0, 48, { move: 'static' }),
      cutOf('cut_n', 'cam_a', 0, 48),
      moveCut(10, 10, { size: 'medium', move: 'push-in' }, { subject: 'char_w' }),
      moveCut(0, 48, { size: 'medium', move: 'push-in' }, { metres: 1 }, 'cam_gone'),
    ]) {
      const res = compile(doc, cut)
      assert.ok(res.ok)
      assert.equal(res.value, null)
      assert.deepEqual(res.warnings, [])
    }
  })

  test('keyframed camera warns CAMERA_KEYFRAMES_SUSPENDED; a follow binding warns CAMERA_MOVE_OVERRIDDEN', () => {
    const doc = staticDoc()
    const cut = moveCut(0, 48, { size: 'medium', move: 'push-in' }, { subject: 'char_w' })
    const fcurves = { version: 1, encoding: 'compact-v1', fcurves: [{ id: 'fc1', t: 'cam_a', p: 'transform.position', i: 0, k: [[0, 1, 'linear']] }] }
    const keyed = compile(doc, cut, fcurves)
    assert.ok(keyed.ok && keyed.value)
    assert.deepEqual(keyed.warnings.map((w) => [w.code, w.nodeId]), [['CAMERA_KEYFRAMES_SUSPENDED', 'cam_a']])
    const other = { ...fcurves, fcurves: [{ ...fcurves.fcurves[0], t: 'char_w' }] }
    assert.ok((compile(doc, cut, other) as { warnings: unknown[] }).warnings.length === 0, 'keys on another node do not count')

    const bound = staticDoc()
    const binding = { nodeId: 'char_w', distance: 2, offset: { x: 0, y: 1.5, z: 2 }, lookAtOffset: { x: 0, y: 1.3, z: 0 }, follow: true, followRotation: false }
    bound.content.nodes[0].camera!.subject = binding
    const over = compile(bound, cut)
    assert.ok(over.ok && over.value)
    assert.deepEqual(over.warnings.map((w) => [w.code, w.nodeId]), [['CAMERA_MOVE_OVERRIDDEN', 'cam_a']])
    bound.content.nodes[0].camera!.subject = { ...binding, overridesMotion: false }
    assert.deepEqual((compile(bound, cut) as { warnings: unknown[] }).warnings, [])
  })
})

describe('inputs', () => {
  const baseCut = () => moveCut(0, 120, { size: 'medium', move: 'track' }, { subject: 'char_w' })
  const inputsOf = (doc: DirectorDocument, cut = baseCut()) => value(compile(doc, cut)).inputs

  test('cutMoveSubject: move.subject, else the camera framing subject', () => {
    const doc = walkerDoc()
    assert.equal(cutMoveSubject(doc, baseCut()), 'char_w')
    assert.equal(cutMoveSubject(doc, moveCut(0, 10, { move: 'pan' })), undefined)
    ;(doc.content.nodes[0] as DraftNode & { director?: unknown }).director = framingRecord('close', 'char_x')
    assert.equal(cutMoveSubject(doc, moveCut(0, 10, { move: 'pan' })), 'char_x')
    assert.equal(cutMoveSubject(doc, baseCut()), 'char_w')
  })

  test('same inputs twice; changes exactly when the move inputs change', () => {
    const base = inputsOf(walkerDoc())
    assert.match(base, /^[0-9a-f]{8}$/)
    assert.equal(inputsOf(walkerDoc()), base)
    const a = value(compile(walkerDoc(), baseCut()))
    const b = value(compile(walkerDoc(), baseCut()))
    assert.equal(stableStringify(a), stableStringify(b))

    const path = walkerDoc()
    path.content.timeline.animation.waypointPathClips![0].waypoints[0].x = 2.5
    assert.notEqual(inputsOf(path), base, 'subject path')
    assert.notEqual(inputsOf(walkerDoc(), moveCut(0, 119, { size: 'medium', move: 'track' }, { subject: 'char_w' })), base, 'cut range')
    assert.notEqual(inputsOf(walkerDoc(), moveCut(0, 120, { size: 'medium', move: 'track', intent: 'x' }, { subject: 'char_w' })), base, 'shot note')
    assert.notEqual(inputsOf(walkerDoc(), moveCut(0, 120, { size: 'medium', move: 'track' }, { subject: 'char_w', lag: 0.3 })), base, 'move spec')
    const cam = walkerDoc()
    cam.content.nodes[0].transform.position.y = 1.7
    assert.notEqual(inputsOf(cam), base, 'camera static pose')
    const fov = walkerDoc()
    fov.content.nodes[0].camera!.fov = 41
    assert.notEqual(inputsOf(fov), base, 'camera fov')

    const unrelated = walkerDoc()
    unrelated.content.nodes.push(charNode('char_other', { x: 4, y: 0, z: -3 }))
    unrelated.content.timeline.animation.waypointPathClips!.push(walk('char_other', 0, { x: 5, z: -3 }, 48))
    assert.equal(inputsOf(unrelated), base, 'unrelated nodes do not change inputs')
  })
})
