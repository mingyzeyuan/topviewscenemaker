// Topview Director: framing core tests (CAM-02, D-04..D-07): body model, NDC projection, framing solver.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { DirectorDocument, DraftNode } from '../../../contract/types'
import { subjectYawDeg } from '../../camera/subjectBinding'
import {
  BODY_FRACTIONS,
  BUILTIN_CHARACTER_HEIGHTS,
  DEFAULT_CHARACTER_HEIGHT,
  CAMERA_SIDES,
  OTS_OFFSET,
  SHOT_FRAMING,
  cameraRotationFor,
  characterHeight,
  createSubjectSampler,
  framingRecordOf,
  frameFraction,
  landmarkPoint,
  solveFraming,
} from '../camera'
import type { FramingInput, FramingSolution, SubjectPose } from '../camera'
import { SHOT_SIZES } from '../cuts'
import { cameraView, inFrame, projectToView, rightOf } from '../geometry'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures')

const FEMALE = 'a3d_char_30ec53c93eae4173946b38639691ebe0'
const MAN = 'a3d_char_7d220ac359844c80a8faaf0e25478477'
const CHILD = 'a3d_char_461b4f4b76ae4b198f439fa4f6f743b6'

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(join(FIXTURES, 'director-scene.json'), 'utf8')) as DirectorDocument
}

function near(actual: number, expected: number, label: string, tol = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected}`)
}

function charNode(id: string, assetId: string, at: [number, number, number] = [0, 0, 0], yaw = 0, sy = 1): DraftNode {
  return {
    id,
    type: 'character',
    name: id,
    visible: true,
    locked: false,
    transform: { position: { x: at[0], y: at[1], z: at[2] }, rotation: { x: 0, y: yaw, z: 0 }, scale: { x: 1, y: sy, z: 1 } },
    metadata: { assetId },
  }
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

describe('body', () => {
  test('height table: builtin asset x scale.y, else bounds, else default 1.6', () => {
    assert.equal(BUILTIN_CHARACTER_HEIGHTS[MAN], 1.805)
    assert.equal(DEFAULT_CHARACTER_HEIGHT, 1.6)
    assert.deepEqual(characterHeight(charNode('m', MAN)), { height: 1.805, source: 'asset' })
    near(characterHeight(charNode('m', MAN, [0, 0, 0], 0, 0.5)).height, 0.9025, 'Man scale 0.5')
    assert.equal(characterHeight(charNode('m', MAN, [0, 0, 0], 0, 0.5)).source, 'asset')
    const bounds = { min: { x: -0.3, y: 0, z: -0.2 }, max: { x: 0.3, y: 1.7, z: 0.2 } }
    assert.deepEqual(characterHeight(charNode('u', 'a3d_char_unknown', [0, 0, 0], 0, 2), bounds), { height: 1.7, source: 'bounds' })
    assert.deepEqual(characterHeight(charNode('u', 'a3d_char_unknown')), { height: 1.6, source: 'default' })
    assert.deepEqual(characterHeight(charNode('c', CHILD)), { height: 1, source: 'asset' })
    // flat or missing bounds fall back to the default
    const flat = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 0.1, z: 1 } }
    assert.equal(characterHeight(charNode('u', 'x'), flat).source, 'default')
  })

  test('landmarks are fractions of the subject height above its feet', () => {
    const s: SubjectPose = { id: 'm', x: 1, y: 0, z: 2, yawDeg: 0, height: 1.805, heightSource: 'asset' }
    const eyes = landmarkPoint(s, 'eyes')
    near(eyes.y, 1.805 * 0.93, 'eyes y')
    assert.equal(eyes.x, 1)
    assert.equal(eyes.z, 2)
    near(landmarkPoint(s, 0.5).y, 0.5 * 1.805, 'fraction 0.5')
    near(landmarkPoint({ ...s, y: 0.4 }, 'feet').y, 0.4, 'feet follow the root y')
    assert.equal(BODY_FRACTIONS.top, 1)
    assert.equal(BODY_FRACTIONS.waist, 0.58)
  })

  test('sampler follows the waypoint path, reads facing via subjectYawDeg, caches per frame', () => {
    const doc = fixture()
    const sampler = createSubjectSampler(doc, null)
    const a = sampler.pose('char_liu', 0)
    const b = sampler.pose('char_liu', 156)
    assert.ok(a && b)
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 1, 'char_liu walks wpath_liu')
    near(a.x, -3, 'start x')
    near(b.x, 2, 'end x', 1e-6)
    near(b.z, 0, 'end z', 1e-6)
    assert.equal(a.height, 1.6)
    assert.equal(a.heightSource, 'asset')
    assert.deepEqual(sampler.pose('char_liu', 60), sampler.pose('char_liu', 60))
    assert.equal(sampler.pose('nobody', 0), null)
    assert.equal(sampler.pose('camera_1', 0), null, 'only characters have a subject pose')
    assert.equal(sampler.doc, doc)

    const odd = blank()
    const node = charNode('odd', MAN, [0, 0, 0])
    node.transform.rotation = { x: -180, y: 30, z: -180 }
    odd.content.nodes.push(node)
    const pose = createSubjectSampler(odd, null).pose('odd', 0)
    assert.ok(pose)
    near(pose.yawDeg, subjectYawDeg({ x: -180, y: 30, z: -180 }), 'yaw from subjectYawDeg')
    near(pose.yawDeg, 150, 'about 150', 1e-6)
    assert.equal(pose.height, 1.805)
  })

  test('sampler takes measured bounds for unknown characters', () => {
    const doc = blank()
    doc.content.nodes.push(charNode('u', 'a3d_char_unknown'))
    const bounds = { u: { min: { x: 0, y: 0, z: 0 }, max: { x: 0.5, y: 1.75, z: 0.5 } } }
    const pose = createSubjectSampler(doc, null, { bounds }).pose('u', 0)
    assert.ok(pose)
    assert.equal(pose.height, 1.75)
    assert.equal(pose.heightSource, 'bounds')
  })
})

describe('projectToView', () => {
  const view = cameraView(
    { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, lookAt: { x: 0, y: 0, z: -1 }, fov: 60 },
    16 / 9,
  )
  const t = Math.tan(Math.PI / 6)

  test('centre, top edge, right edge, behind', () => {
    const c = projectToView(view, { x: 0, y: 0, z: -5 })
    assert.ok(c)
    near(c.x, 0, 'centre x')
    near(c.y, 0, 'centre y')
    near(c.depth, 5, 'depth')
    const top = projectToView(view, { x: 0, y: 5 * t, z: -5 })
    assert.ok(top)
    near(top.y, 1, 'top edge y')
    const right = projectToView(view, { x: 5 * t * (16 / 9), y: 0, z: -5 })
    assert.ok(right)
    near(right.x, 1, 'right edge x')
    const left = projectToView(view, { x: -2.5 * t * (16 / 9), y: 0, z: -5 })
    assert.ok(left)
    near(left.x, -0.5, 'half left')
    assert.equal(projectToView(view, { x: 0, y: 0, z: 5 }), null)
    assert.equal(projectToView(view, { x: 0, y: 0, z: -0.01 }), null, 'inside NEAR')
  })
})

// ---- framing solver ----

const ASPECT = 16 / 9

function boxNode(id: string, size: [number, number, number], at: [number, number, number]): DraftNode {
  return {
    id,
    type: 'primitive',
    name: id,
    visible: true,
    locked: false,
    transform: { position: { x: at[0], y: at[1], z: at[2] }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    primitive: { kind: 'BoxGeometry', parameters: { width: size[0], height: size[1], depth: size[2] } },
  }
}

function scene(...nodes: DraftNode[]): DirectorDocument {
  const doc = blank()
  doc.content.nodes.push(...nodes)
  return doc
}

function attempt(doc: DirectorDocument, input: Partial<FramingInput>) {
  return solveFraming(createSubjectSampler(doc, null), { subjects: ['a'], size: 'medium', frame: 0, aspect: ASPECT, ...input })
}

function solve(doc: DirectorDocument, input: Partial<FramingInput>): FramingSolution {
  const res = attempt(doc, input)
  assert.ok(res.ok, res.ok ? '' : res.message)
  return res.value
}

function ndc(s: FramingSolution, p: { x: number; y: number; z: number }): { x: number; y: number } {
  const view = cameraView({ position: s.position, rotation: s.rotation, lookAt: s.lookAt, fov: s.fov }, ASPECT)
  const q = projectToView(view, p)
  assert.ok(q, 'point in front of the camera')
  return q
}

function poseOf(doc: DirectorDocument, id: string): SubjectPose {
  const p = createSubjectSampler(doc, null).pose(id, 0)
  assert.ok(p)
  return p
}

function elevation(s: FramingSolution): number {
  const run = Math.hypot(s.position.x - s.lookAt.x, s.position.z - s.lookAt.z)
  return (Math.atan2(s.position.y - s.lookAt.y, run) * 180) / Math.PI
}

describe('size', () => {
  const doc = scene(charNode('a', FEMALE))
  const S = poseOf(doc, 'a')

  test('tables', () => {
    assert.deepEqual(Object.keys(SHOT_FRAMING), [...SHOT_SIZES])
    assert.equal(CAMERA_SIDES.length, 8)
    near(frameFraction('medium'), 0.54, 'medium fraction')
  })

  test('the body band of each size fills the frame height, default lens reported', () => {
    const lens = { wide: 24, full: 35, medium: 50, close: 85, 'extreme-close': 100 } as const
    for (const size of SHOT_SIZES) {
      const s = solve(doc, { size })
      near(s.focalLength, lens[size], `${size} lens`, 1e-3)
      assert.deepEqual(s.warnings, [], `${size} warnings`)
      if (size === 'wide') {
        assert.ok(s.screen.top && s.screen.feet)
        near((s.screen.top.y - s.screen.feet.y) / 2, 1 / 3, 'wide: subject about 1/3 of the frame', 0.05)
        continue
      }
      const top = ndc(s, landmarkPoint(S, SHOT_FRAMING[size].top))
      const bottom = ndc(s, landmarkPoint(S, SHOT_FRAMING[size].bottom))
      near(top.y, 1, `${size} band top`, 0.08)
      near(bottom.y, -1, `${size} band bottom`, 0.08)
    }
  })

  test('distance scales with the subject height (Man vs Female)', () => {
    const female = solve(doc, { size: 'medium' })
    const man = solve(scene(charNode('a', MAN)), { size: 'medium' })
    near(man.distance, (female.distance * 1.805) / 1.6, 'Man distance', 1e-3)
    assert.equal(man.subjects[0].height, 1.805)
    assert.equal(man.subjects[0].heightSource, 'asset')
  })

  test('lens or distance override; lens out of range is clamped with a warning', () => {
    const base = solve(doc, { size: 'medium' })
    const wide = solve(doc, { size: 'medium', lens: 35 })
    near(wide.focalLength, 35, 'lens 35', 1e-3)
    assert.ok(wide.distance < base.distance, 'a wider lens comes closer')
    near(ndc(wide, landmarkPoint(S, SHOT_FRAMING.medium.top)).y, 1, 'lens 35 band top', 0.08)

    const far = solve(doc, { size: 'medium', distance: 3 })
    near(far.distance, 3, 'distance 3', 1e-3)
    assert.ok(far.focalLength > 50, 'farther needs a longer lens')
    near(ndc(far, landmarkPoint(S, SHOT_FRAMING.medium.top)).y, 1, 'distance 3 band top', 0.08)
    near(ndc(far, landmarkPoint(S, SHOT_FRAMING.medium.bottom)).y, -1, 'distance 3 band bottom', 0.08)

    const tele = solve(doc, { size: 'medium', lens: 300 })
    assert.equal(tele.fov, 12)
    assert.ok(tele.warnings.some((w) => w.code === 'CAMERA_FOV_CLAMPED'))
  })
})

describe('angle', () => {
  const doc = scene(charNode('a', FEMALE))
  const S = poseOf(doc, 'a')

  test('eye-level puts the camera at eye height', () => {
    for (const size of SHOT_SIZES) near(solve(doc, { size }).position.y, landmarkPoint(S, 'eyes').y, `${size} eye height`, 1e-6)
  })

  test('high / low sit 20 degrees above / below the aim; tilt overrides', () => {
    near(elevation(solve(doc, { angle: 'high' })), 20, 'high', 1e-3)
    near(elevation(solve(doc, { angle: 'low' })), -20, 'low', 1e-3)
    near(elevation(solve(doc, { angle: 'high', tilt: 30 })), 30, 'high tilt 30', 1e-3)
    const high = solve(doc, { angle: 'high', size: 'full' })
    near(ndc(high, landmarkPoint(S, SHOT_FRAMING.full.top)).y, 1, 'high full band top', 0.08)
    near(ndc(high, landmarkPoint(S, SHOT_FRAMING.full.bottom)).y, -1, 'high full band bottom', 0.08)
  })
})

describe('side', () => {
  test('azimuth relative to the subject facing (+ = subject left)', () => {
    const doc = scene(charNode('a', FEMALE))
    const left = solve(doc, { side: 'left' })
    assert.ok(left.position.x > 0, 'left -> +X')
    near(left.position.z, 0, 'left: on the X axis', 1e-6)
    assert.ok(solve(doc, { side: 'front' }).position.z > 0, 'front -> +Z')
    assert.ok(solve(doc, { side: 'behind' }).position.z < 0, 'behind -> -Z')
    assert.ok(solve(doc, { side: 'right' }).position.x < 0, 'right -> -X')
    const fl = solve(doc, { side: 'front-left' })
    assert.ok(fl.position.x > 0 && fl.position.z > 0, 'front-left')
    const turned = solve(scene(charNode('a', FEMALE, [0, 0, 0], 90)), { side: 'front' })
    assert.ok(turned.position.x > 0, 'yaw 90 front -> +X')
  })
})

describe('thirds', () => {
  const doc = scene(charNode('a', FEMALE))
  const S = poseOf(doc, 'a')

  test('look room: the subject sits on the third away from where it faces', () => {
    near(ndc(solve(doc, { side: 'right' }), landmarkPoint(S, 'eyes')).x, -1 / 3, 'faces screen right', 0.03)
    near(ndc(solve(doc, { side: 'left' }), landmarkPoint(S, 'eyes')).x, 1 / 3, 'faces screen left', 0.03)
    near(ndc(solve(doc, { side: 'front' }), landmarkPoint(S, 'eyes')).x, 0, 'faces the camera', 0.03)
    const high = solve(doc, { side: 'left', size: 'close', angle: 'high' })
    near(ndc(high, landmarkPoint(S, 'eyes')).x, 1 / 3, 'high close', 0.03)
    const s = solve(doc, { side: 'left' })
    assert.ok(s.screen.eyes)
    near(s.screen.eyes.x, 1 / 3, 'screen.eyes reports it', 0.03)
  })
})

describe('two-shot', () => {
  test('both subjects in frame, centred on the pair', () => {
    const doc = scene(charNode('a', FEMALE, [-0.75, 0, 0], 90), charNode('b', MAN, [0.75, 0, 0], -90))
    const s = solve(doc, { subjects: ['a', 'b'], size: 'medium' })
    const view = cameraView({ position: s.position, rotation: s.rotation, lookAt: s.lookAt, fov: s.fov }, ASPECT)
    const ea = landmarkPoint(poseOf(doc, 'a'), 'eyes')
    const eb = landmarkPoint(poseOf(doc, 'b'), 'eyes')
    assert.ok(inFrame(view, ea) && inFrame(view, eb), 'both eyes in frame')
    near((ndc(s, ea).x + ndc(s, eb).x) / 2, 0, 'pair centred', 0.05)
    assert.equal(s.subjects.length, 2)
    // a pair facing -Z is shot from -Z
    const away = scene(charNode('a', FEMALE, [-0.75, 0, 0], 180), charNode('b', FEMALE, [0.75, 0, 0], 180))
    assert.ok(solve(away, { subjects: ['a', 'b'] }).position.z < 0)
  })
})

describe('ots', () => {
  const doc = scene(charNode('n', FEMALE, [0, 0, 0], 0), charNode('s', FEMALE, [0, 0, 2], 180))
  const N = poseOf(doc, 'n')
  const S = poseOf(doc, 's')

  test('behind and above the near character right shoulder, far character on the right third', () => {
    const s = solve(doc, { subjects: ['s'], over: 'n', shoulder: 'right', size: 'medium' })
    const rgt = rightOf(0)
    assert.ok((s.position.x - N.x) * rgt.x + (s.position.z - N.z) * rgt.z > 0.2, 'on N right side')
    assert.ok(s.position.z < 0, 'behind N')
    near(s.position.y, landmarkPoint(N, 'shoulders').y + OTS_OFFSET.above, 'above the shoulders', 1e-6)
    near(ndc(s, landmarkPoint(S, 'eyes')).x, 1 / 3, 'S on the right third', 0.03)
    assert.ok(!s.warnings.some((w) => w.code === 'CAMERA_OTS_SHOULDER_OUT'), JSON.stringify(s.warnings))
    const shoulder = landmarkPoint(N, 'shoulders')
    const q = ndc(s, { x: shoulder.x + rgt.x * 0.2, y: shoulder.y, z: shoulder.z + rgt.z * 0.2 })
    assert.ok(Math.abs(q.x) <= 1, `near shoulder x in frame (${q.x})`)
    assert.ok(!s.warnings.some((w) => w.otherNodeId === 'n'), 'the near character never blocks')
  })

  test('left shoulder mirrors', () => {
    const s = solve(doc, { subjects: ['s'], over: 'n', shoulder: 'left', size: 'medium' })
    assert.ok(s.position.x > 0.2, 'on N left side (+X)')
    near(ndc(s, landmarkPoint(S, 'eyes')).x, -1 / 3, 'S on the left third', 0.03)
  })

  test('a long lens pushes the shoulder out of frame', () => {
    const s = solve(doc, { subjects: ['s'], over: 'n', size: 'medium', lens: 135 })
    const w = s.warnings.find((x) => x.code === 'CAMERA_OTS_SHOULDER_OUT')
    assert.ok(w, JSON.stringify(s.warnings))
    assert.equal(w.nodeId, 'n')
  })
})

describe('invalid', () => {
  const doc = scene(charNode('a', FEMALE), charNode('b', FEMALE, [1, 0, 0]), charNode('c', FEMALE, [0.01, 0, 0.01]))
  const fails = (input: Partial<FramingInput>, field: string): void => {
    const res = attempt(doc, input)
    assert.equal(res.ok, false)
    if (res.ok) return
    assert.equal(res.code, 'DIRECTOR_FRAME_INVALID')
    assert.ok(res.message.includes(field), `${res.message} names ${field}`)
  }

  test('refuses impossible requests naming the field', () => {
    fails({ subjects: [] }, 'subjects')
    fails({ subjects: ['a', 'b', 'c'] }, 'subjects')
    fails({ subjects: ['nobody'] }, 'subjects[0]')
    fails({ subjects: ['a'], over: 'a' }, 'over')
    fails({ subjects: ['a', 'b'], over: 'c' }, 'over')
    fails({ subjects: ['a'], over: 'c' }, 'over')
    fails({ size: 'huge' as never }, 'size')
    fails({ side: 'above' as never }, 'side')
    fails({ frame: 1.5 }, 'frame')
  })
})

describe('obstacle', () => {
  const subject = charNode('a', FEMALE)
  const free = solve(scene(subject), {})
  const p = free.position

  test('camera inside a box still solves, with CAMERA_INSIDE_OBSTACLE', () => {
    const s = solve(scene(subject, boxNode('box_1', [1, 1, 1], [p.x, p.y, p.z])), {})
    assert.deepEqual(s.position, p, 'obstacles never move the camera')
    const w = s.warnings.find((x) => x.code === 'CAMERA_INSIDE_OBSTACLE')
    assert.ok(w, JSON.stringify(s.warnings))
    assert.equal(w.nodeId, 'box_1')
  })

  test('a box or another character in the line of sight blocks the subject', () => {
    const wall = solve(scene(subject, boxNode('wall', [1, 2.5, 0.2], [0, 1.25, p.z / 2])), {})
    const w = wall.warnings.find((x) => x.code === 'CAMERA_SUBJECT_BLOCKED')
    assert.ok(w, JSON.stringify(wall.warnings))
    assert.equal(w.otherNodeId, 'wall')
    assert.equal(w.nodeId, 'a')
    const crowd = solve(scene(subject, charNode('other', FEMALE, [0, 0, p.z / 2])), {})
    const c = crowd.warnings.find((x) => x.code === 'CAMERA_SUBJECT_BLOCKED')
    assert.ok(c, JSON.stringify(crowd.warnings))
    assert.equal(c.otherNodeId, 'other')
    const clear = solve(scene(subject, boxNode('aside', [0.5, 0.5, 0.5], [3, 0.25, 0])), {})
    assert.deepEqual(clear.warnings, [])
  })
})

describe('rotation', () => {
  test('cameraRotationFor matches the node batch view convention', () => {
    near(cameraRotationFor({ x: 3, y: 1.25, z: 0 }, { x: 0, y: 1.25, z: 0 }).y, 90, 'side-close yaw')
    const down = cameraRotationFor({ x: 0, y: 10, z: 0 }, { x: 0, y: 10 - Math.tan((55 * Math.PI) / 180), z: -1 })
    near(down.x, -55, 'top-wide pitch')
    near(down.y, 0, 'top-wide yaw')
    assert.equal(down.z, 0)
  })
})

describe('determinism', () => {
  test('same request, same JSON; numbers rounded', () => {
    const doc = scene(charNode('n', FEMALE), charNode('s', MAN, [0.4, 0, 2.2], 170), boxNode('b', [1, 1, 1], [2, 0.5, 2]))
    const inputs: Partial<FramingInput>[] = [
      { subjects: ['s'], size: 'close', side: 'front-left' },
      { subjects: ['s'], over: 'n' },
    ]
    for (const input of inputs) {
      const a = JSON.stringify(attempt(doc, input))
      const b = JSON.stringify(attempt(structuredClone(doc), input))
      assert.equal(a, b)
      const res = attempt(doc, input)
      assert.ok(res.ok)
      const { focalLength, distance, ...rest } = res.value
      near(focalLength * 1e4, Math.round(focalLength * 1e4), 'focalLength rounded 1e-4', 1e-6)
      near(distance * 1e4, Math.round(distance * 1e4), 'distance rounded 1e-4', 1e-6)
      const walk = (v: unknown): void => {
        if (typeof v === 'number') near(v * 1e5, Math.round(v * 1e5), 'rounded 1e-5', 1e-6)
        else if (v && typeof v === 'object') Object.values(v).forEach(walk)
      }
      walk(rest)
    }
  })
})

describe('framingRecordOf', () => {
  test('reads node.director.framing; null when absent or malformed', () => {
    const record = {
      request: { subjects: ['a'], size: 'close', angle: 'eye-level', side: 'front-left', at: 24 },
      solved: { frame: 24, distance: 2.15, focalLength: 85 },
    }
    const cam = { ...charNode('cam', FEMALE), type: 'camera', director: { framing: record } } as unknown as DraftNode
    assert.deepEqual(framingRecordOf(cam), record)
    assert.equal(framingRecordOf(undefined), null)
    assert.equal(framingRecordOf(charNode('x', FEMALE)), null)
    const bad = structuredClone(record) as { request: Record<string, unknown> }
    bad.request.size = 'huge'
    assert.equal(framingRecordOf({ ...cam, director: { framing: bad } } as unknown as DraftNode), null)
    const noSolved = { request: record.request }
    assert.equal(framingRecordOf({ ...cam, director: { framing: noSolved } } as unknown as DraftNode), null)
  })
})

