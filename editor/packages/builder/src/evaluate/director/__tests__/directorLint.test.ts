import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { CameraMotionClip, DirectorDocument, DraftNode, ScriptClip, WaypointPathClip } from '../../../contract/types'
import { directorDocumentSchema } from '../../../contract/validate'
import { bakeMoveClip, syncCameraMoves } from '../camera'
import { activeCutSequence } from '../cuts'
import type { DirectorCut } from '../cuts'
import { applyDirectorEdits } from '../edits'
import {
  DRIFT_MIN_FRAMES,
  DRIFT_NDC,
  EDGE_X,
  EDGE_Y,
  LINT_CHECKS,
  SPEED_FAST_MPS,
  SPEED_IMPLAUSIBLE_MPS,
  SUBJECT_LOST_MIN_FRAMES,
  describeDirectorIssue,
  lintDirectorScene,
} from '../lint'
import type { DirectorLintIssue, DirectorLintResult } from '../lint'
import { pruneDirectorReferences } from '../references'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures')

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(join(FIXTURES, 'director-scene.json'), 'utf8')) as DirectorDocument
}

const ALL: DirectorLintResult[] = []

function lint(doc: DirectorDocument, fcurves: unknown = null): DirectorLintResult {
  const r = lintDirectorScene(doc, fcurves)
  ALL.push(r)
  return r
}

const codes = (r: DirectorLintResult): string[] => r.issues.map((i) => i.code)
const only = (r: DirectorLintResult, code: string): DirectorLintIssue[] => r.issues.filter((i) => i.code === code)

/** The fixture's scene settings with no nodes, clips or cuts. */
function blank(): DirectorDocument {
  const doc = fixture()
  doc.content.nodes = []
  doc.content.timeline.animation.scriptClips = []
  doc.content.timeline.animation.waypointPathClips = []
  delete doc.content.editorial
  return doc
}

function character(doc: DirectorDocument, id: string, x: number, z: number): DraftNode {
  const node = structuredClone(fixture().content.nodes.find((n) => n.id === 'char_liu')) as DraftNode
  node.id = id
  node.name = id
  node.transform.position = { x, y: 0, z }
  node.transform.rotation = { x: 0, y: 0, z: 0 }
  doc.content.nodes.push(node)
  return node
}

function camera(doc: DirectorDocument, id: string, at: [number, number, number], look: [number, number, number]): DraftNode {
  const node = structuredClone(fixture().content.nodes.find((n) => n.id === 'camera_1')) as DraftNode
  node.id = id
  node.name = id
  node.transform.position = { x: at[0], y: at[1], z: at[2] }
  node.transform.rotation = { x: 0, y: 0, z: 0 }
  node.camera!.lookAt = { x: look[0], y: look[1], z: look[2] }
  node.camera!.isPrimary = false
  doc.content.nodes.push(node)
  return node
}

function box(doc: DirectorDocument, id: string, size: [number, number, number], at: [number, number, number]): DraftNode {
  const node: DraftNode = {
    id,
    type: 'primitive',
    name: id,
    visible: true,
    locked: false,
    transform: { position: { x: at[0], y: at[1], z: at[2] }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    primitive: { kind: 'BoxGeometry', parameters: { width: size[0], height: size[1], depth: size[2] } },
  }
  doc.content.nodes.push(node)
  return node
}

function path(doc: DirectorDocument, nodeId: string, frameStart: number, wps: [number, number, number][]): WaypointPathClip {
  const clip: WaypointPathClip = {
    id: `wpath_${nodeId}`,
    target: { type: 'character', nodeId },
    frameStart,
    frameEnd: wps[wps.length - 1][2],
    waypoints: wps.map(([x, z, frame], k) => ({ id: `w${k + 1}`, x, z, frame })),
  }
  doc.content.timeline.animation.waypointPathClips!.push(clip)
  return clip
}

function line(doc: DirectorDocument, id: string, speaker: string, to: string, range: [number, number]): ScriptClip {
  const clip: ScriptClip = {
    id,
    target: { type: 'character', nodeId: speaker },
    kind: 'dialogue',
    text: '...',
    frameStart: range[0],
    frameEnd: range[1],
    addressee: to,
  }
  doc.content.timeline.animation.scriptClips!.push(clip)
  return clip
}

function cuts(doc: DirectorDocument, list: [string, string, number, number][]): void {
  doc.content.editorial = {
    version: 1,
    activeSequenceId: 'director_cuts',
    sequences: [
      {
        id: 'director_cuts',
        clips: list.map(([id, cameraNodeId, sourceFrameStart, sourceFrameEnd]) => ({ id, cameraNodeId, sourceFrameStart, sourceFrameEnd })),
      },
    ],
  } as DirectorDocument['content']['editorial']
}

// ---- speed (D-09) ----

test('a 3 m/s leg is one PATH_LEG_SPEED_FAST warning with the average speed', () => {
  const doc = blank()
  character(doc, 'walker', 0, 0)
  path(doc, 'walker', 0, [[6, 0, 48]])
  const r = lint(doc)
  const fast = only(r, 'PATH_LEG_SPEED_FAST')
  assert.equal(fast.length, 1, JSON.stringify(r.issues))
  assert.equal(fast[0].severity, 'warning')
  assert.equal(fast[0].clipId, 'wpath_walker')
  assert.equal(fast[0].waypointId, 'w1')
  assert.equal(fast[0].nodeId, 'walker')
  assert.ok(Math.abs((fast[0].value ?? 0) - 3) < 0.05, `value ${fast[0].value}`)
  assert.deepEqual([fast[0].frameStart, fast[0].frameEnd], [0, 48])
  assert.deepEqual(fast[0].seconds, { start: 0, end: 49 / 24 })
  assert.equal(only(r, 'PATH_LEG_SPEED_IMPLAUSIBLE').length, 0)
  assert.equal(SPEED_FAST_MPS, 2.5)
  assert.equal(SPEED_IMPLAUSIBLE_MPS, 6)
})

test('a 7 m/s leg is PATH_LEG_SPEED_IMPLAUSIBLE only', () => {
  const doc = blank()
  character(doc, 'walker', 0, 0)
  path(doc, 'walker', 0, [[14, 0, 48]])
  const r = lint(doc)
  assert.equal(only(r, 'PATH_LEG_SPEED_IMPLAUSIBLE').length, 1)
  assert.equal(only(r, 'PATH_LEG_SPEED_FAST').length, 0)
  assert.ok((only(r, 'PATH_LEG_SPEED_IMPLAUSIBLE')[0].value ?? 0) > 6)
})

test('walking at 1.4 m/s (also a short default-timed step) is not flagged', () => {
  const doc = blank()
  character(doc, 'walker', 0, 0)
  path(doc, 'walker', 0, [[2.8, 0, 48], [2.8, 1.4, 72]])
  const r = lint(doc)
  assert.ok(!codes(r).some((c) => c.startsWith('PATH_LEG_SPEED_F') || c === 'PATH_LEG_SPEED_IMPLAUSIBLE'), JSON.stringify(r.issues))
})

test('PATH_CHARACTER_OFF_GROUND is kept (PATH-06)', () => {
  const doc = blank()
  const walker = character(doc, 'walker', 0, 0)
  walker.transform.position.y = 0.5
  path(doc, 'walker', 0, [[2.8, 0, 48]])
  assert.equal(only(lint(doc), 'PATH_CHARACTER_OFF_GROUND').length, 1)
})

// ---- path through an obstacle ----

function crossing(): DirectorDocument {
  const doc = blank()
  character(doc, 'walker', -3, 0)
  path(doc, 'walker', 0, [[3, 0, 96]])
  return doc
}

test('a path through a 1 x 2 x 1 box is one PATH_THROUGH_OBSTACLE run over the crossing', () => {
  const doc = crossing()
  box(doc, 'box', [1, 2, 1], [0, 1, 0])
  const r = lint(doc)
  const hits = only(r, 'PATH_THROUGH_OBSTACLE')
  assert.equal(hits.length, 1, JSON.stringify(r.issues))
  const hit = hits[0]
  assert.equal(hit.otherNodeId, 'box')
  assert.equal(hit.nodeId, 'walker')
  assert.equal(hit.clipId, 'wpath_walker')
  assert.ok(hit.frameStart! > 0 && hit.frameStart! < 48 && hit.frameEnd! > 48 && hit.frameEnd! < 96, `${hit.frameStart}..${hit.frameEnd}`)
  assert.equal(hit.frameStart! + hit.frameEnd!, 96, 'symmetric around the crossing frame')
})

test('a rug (5 cm) and an overhead lamp (2..2.3 m) are not obstacles', () => {
  const doc = crossing()
  box(doc, 'rug', [1, 0.05, 1], [0, 0.025, 0])
  box(doc, 'lamp', [1, 0.3, 1], [0, 2.15, 0])
  assert.equal(only(lint(doc), 'PATH_THROUGH_OBSTACLE').length, 0)
})

test('grouped primitives are reported under their group; a prop held by the walker is ignored', () => {
  const doc = crossing()
  const group: DraftNode = {
    id: 'table',
    type: 'group',
    name: '桌子',
    visible: true,
    locked: false,
    transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    children: ['top', 'leg'],
  }
  doc.content.nodes.push(group)
  box(doc, 'top', [1.2, 0.05, 0.8], [0, 0.75, 0]).parentId = 'table'
  box(doc, 'leg', [0.05, 0.75, 0.05], [0.5, 0.375, 0]).parentId = 'table'
  box(doc, 'cup', [0.1, 0.1, 0.1], [0, 1, 0]).parentId = 'walker'
  const hits = only(lint(doc), 'PATH_THROUGH_OBSTACLE')
  assert.deepEqual(hits.map((h) => h.otherNodeId), ['table'])
})

// ---- collision ----

test('two walkers crossing at the same point and frame -> one CHARACTER_COLLISION', () => {
  const doc = blank()
  character(doc, 'a', -3, 0)
  character(doc, 'b', 0, -3)
  path(doc, 'a', 0, [[3, 0, 96]])
  path(doc, 'b', 0, [[0, 3, 96]])
  const r = lint(doc)
  const hits = only(r, 'CHARACTER_COLLISION')
  assert.equal(hits.length, 1, JSON.stringify(r.issues))
  assert.deepEqual([hits[0].nodeId, hits[0].otherNodeId], ['a', 'b'])
  assert.equal(hits[0].clipId, 'wpath_a')
  assert.ok(hits[0].frameStart! <= 48 && hits[0].frameEnd! >= 48)
  assert.ok((hits[0].value ?? 1) < 0.05)
})

test('two standing characters 0.4 m apart with no path do not collide', () => {
  const doc = blank()
  character(doc, 'a', 0, 0)
  character(doc, 'b', 0.4, 0)
  assert.equal(only(lint(doc), 'CHARACTER_COLLISION').length, 0)
})

// ---- speaker visibility (D-15) ----

function talk(look: [number, number, number]): DirectorDocument {
  const doc = blank()
  character(doc, 'a', 0, 0)
  character(doc, 'b', 2, 0)
  camera(doc, 'cam', [0, 1.6, 5], look)
  line(doc, 'line_a', 'a', 'b', [0, 47])
  cuts(doc, [['cut_1', 'cam', 0, 239]])
  return doc
}

test('a camera facing the speaker sees the line', () => {
  const r = lint(talk([0, 1.2, 0]))
  assert.ok(!codes(r).some((c) => c.startsWith('SPEAKER_')), JSON.stringify(r.issues))
})

test('the live cut looking away from the speaker -> SPEAKER_NOT_VISIBLE', () => {
  const r = lint(talk([0, 1.6, 10]))
  const hits = only(r, 'SPEAKER_NOT_VISIBLE')
  assert.equal(hits.length, 1, JSON.stringify(r.issues))
  assert.equal(hits[0].clipId, 'line_a')
  assert.equal(hits[0].nodeId, 'a')
  assert.equal(hits[0].detail, 'cut_1')
  assert.equal(hits[0].sequenceId, 'director_cuts')
  assert.deepEqual([hits[0].frameStart, hits[0].frameEnd], [0, 47])
  assert.match(hits[0].hint, /reaction shot/)
  assert.match(hits[0].hint, /offscreen/)
})

test('a tall box between camera and speaker -> SPEAKER_OCCLUDED', () => {
  const doc = talk([0, 1.2, 0])
  box(doc, 'wall', [2, 3, 0.2], [0, 1.5, 2.5])
  const r = lint(doc)
  assert.equal(only(r, 'SPEAKER_OCCLUDED').length, 1, JSON.stringify(r.issues))
  assert.equal(only(r, 'SPEAKER_NOT_VISIBLE').length, 0)
})

test('an offscreen line never warns about its speaker', () => {
  for (const doc of [talk([0, 1.6, 10]), talk([0, 1.2, 0])]) {
    box(doc, 'wall', [2, 3, 0.2], [0, 1.5, 2.5])
    ;(doc.content.timeline.animation.scriptClips![0] as ScriptClip & { director?: unknown }).director = { offscreen: true }
    assert.ok(!codes(lint(doc)).some((c) => c.startsWith('SPEAKER_')))
  }
})

// ---- 180 degree line ----

function axis(second: [number, number, number], look: [number, number, number] = [0, 1, 0]): DirectorDocument {
  const doc = blank()
  character(doc, 'a', -1, 0)
  character(doc, 'b', 1, 0)
  camera(doc, 'cam_1', [0, 1.6, 5], [0, 1, 0])
  camera(doc, 'cam_2', second, look)
  line(doc, 'line_a', 'a', 'b', [0, 119])
  line(doc, 'line_b', 'b', 'a', [120, 239])
  cuts(doc, [['cut_1', 'cam_1', 0, 119], ['cut_2', 'cam_2', 120, 239]])
  return doc
}

test('cut 2 on the other side of the A-B line -> AXIS_CROSSED on cut 2', () => {
  const r = lint(axis([0, 1.6, -5]))
  const hits = only(r, 'AXIS_CROSSED')
  assert.equal(hits.length, 1, JSON.stringify(r.issues))
  assert.equal(hits[0].clipId, 'cut_2')
  assert.equal(hits[0].otherClipId, 'cut_1')
  assert.equal(hits[0].sequenceId, 'director_cuts')
  assert.deepEqual([hits[0].nodeId, hits[0].otherNodeId].sort(), ['a', 'b'])
  assert.deepEqual([hits[0].frameStart, hits[0].frameEnd], [120, 120])
})

test('cut 2 on the same side -> no AXIS_CROSSED', () => {
  assert.equal(only(lint(axis([2, 1.6, 4])), 'AXIS_CROSSED').length, 0)
})

test('an overhead cut (pitched down > 70 degrees) is skipped', () => {
  assert.equal(only(lint(axis([0, 10, -2], [0, 0, 0])), 'AXIS_CROSSED').length, 0)
})

test('without a live line the two nearest speakers within 2 s set the axis', () => {
  const doc = axis([0, 1.6, -5])
  const lines = doc.content.timeline.animation.scriptClips!
  lines[0].frameEnd = 100
  lines[1].frameStart = 130
  assert.equal(only(lint(doc), 'AXIS_CROSSED').length, 1)
})

// ---- structural + coverage ----

test('a cut gap is an error in the same report: ok false, errorCount 1', () => {
  const doc = fixture()
  cuts(doc, [['cut_1', 'camera_1', 0, 99], ['cut_2', 'camera_1', 120, 239]])
  const r = lint(doc)
  assert.equal(r.ok, false)
  assert.equal(r.errorCount, 1)
  const gap = only(r, 'CUT_GAP')[0]
  assert.equal(gap.severity, 'error')
  assert.deepEqual(gap.seconds, { start: 100 / 24, end: 120 / 24 })
  assert.equal(r.warningCount, r.issues.length - 1)
})

test('shared fixture: ok, every check ran, 240 frames sampled', () => {
  const r = lint(fixture())
  assert.equal(r.ok, true, JSON.stringify(r.issues))
  assert.equal(r.errorCount, 0)
  assert.deepEqual(r.coverage.checks, [...LINT_CHECKS])
  assert.equal(r.coverage.sampledFrames, 240)
  assert.deepEqual([r.coverage.frameStart, r.coverage.frameEnd], [0, 239])
  assert.deepEqual(r.coverage.unmeasured, [])
})

test('never throws: malformed fcurves and an empty document', () => {
  const bad = lint(fixture(), { version: 99, fcurves: 'nope' })
  assert.deepEqual(bad.coverage.checks, ['structure', 'leg-speed'])
  assert.equal(bad.coverage.sampledFrames, 0)
  const empty = lintDirectorScene({} as DirectorDocument, null)
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.issues, [])
})

test('describeDirectorIssue fills message and hint from the issue', () => {
  const d = describeDirectorIssue(
    { code: 'PATH_LEG_SPEED_FAST', severity: 'warning', clipId: 'p', nodeId: 'n', waypointId: 'w2', value: 3, frameStart: 84, frameEnd: 107 },
    24,
  )
  assert.match(d.message, /3 m\/s/)
  assert.match(d.message, /\[0:03\.5-0:04\.5\]/)
  assert.match(d.hint, /director path/)
})

// ---- camera lint (CAM-03, D-07, D-09, D-10) ----

describe('camera lint', () => {
  const CAMERA_CODES = [
    'CAMERA_SUBJECT_LOST',
    'CAMERA_FRAMING_DRIFT',
    'CAMERA_PATH_THROUGH_OBSTACLE',
    'CAMERA_INSIDE_OBSTACLE',
    'CAMERA_SUBJECT_BLOCKED',
    'CAMERA_MOVE_OUT_OF_SYNC',
    'CAMERA_MOVE_SUBJECT_MISSING',
    'CAMERA_MOVE_OVERRIDDEN',
    'CAMERA_KEYFRAMES_SUSPENDED',
    'CAMERA_MOVE_OVERLAP',
  ] as const
  const cameraIssues = (r: DirectorLintResult): DirectorLintIssue[] => r.issues.filter((i) => i.code.startsWith('CAMERA_'))

  function withCuts(doc: DirectorDocument, list: DirectorCut[]): DirectorDocument {
    doc.content.editorial = {
      version: 1,
      activeSequenceId: 'seq',
      sequences: [{ id: 'seq', clips: list }],
    } as DirectorDocument['content']['editorial']
    return doc
  }

  const moveCut = (id: string, range: [number, number], shot: Record<string, unknown>, move?: Record<string, unknown>): DirectorCut =>
    ({
      id,
      cameraNodeId: 'cam',
      sourceFrameStart: range[0],
      sourceFrameEnd: range[1],
      director: { shot, ...(move ? { move } : {}) },
    }) as DirectorCut

  /** One standing character `who` at the origin and `cam` 6 m in front of it, looking at its chest. */
  function stage(who = 'zhang'): DirectorDocument {
    const doc = blank()
    character(doc, who, 0, 0)
    camera(doc, 'cam', [0, 1.6, 6], [0, 1.2, 0])
    return doc
  }

  const synced = (doc: DirectorDocument): DirectorDocument => syncCameraMoves(doc, null).document
  const clips = (doc: DirectorDocument): CameraMotionClip[] => doc.content.timeline.animation.cameraMotionClips ?? []

  /** A static wide cut A (0..119) and a close push-in B on zhang (120..239), compiled. */
  function pushDoc(): DirectorDocument {
    const doc = withCuts(stage(), [
      moveCut('A', [0, 119], { size: 'wide', move: 'static' }),
      moveCut('B', [120, 239], { size: 'close', move: 'push-in' }, { subject: 'zhang' }),
    ])
    const out = synced(doc)
    assert.ok(clips(out).some((c) => c.id === 'B__move'))
    return out
  }

  /** A pan on cut A (0..71) baked by hand: the camera looks at zhang except on `away` frames. */
  function glanceDoc(away: number[]): DirectorDocument {
    const doc = withCuts(stage(), [moveCut('A', [0, 71], { size: 'medium', move: 'pan' }, { subject: 'zhang' })])
    const samples = Array.from({ length: 72 }, (_, k) => ({
      position: { x: 0, y: 1.6, z: 6 },
      lookAt: away.includes(k) ? { x: -50, y: 1.6, z: 6 } : { x: 0, y: 1.2, z: 0 },
      fov: 50,
    }))
    const cut = activeCutSequence(doc)!.clips[0] as DirectorCut
    doc.content.timeline.animation.cameraMotionClips = [
      bakeMoveClip(cut, 'cam', samples, 24, { cutId: 'A', sequenceId: 'seq', move: 'pan', subject: 'zhang', inputs: 'hand' }),
    ]
    return doc
  }

  test('camera subject lost: a push-in compiled on a standing walker who then walks out of frame', () => {
    const doc = synced(withCuts(stage('walker'), [moveCut('A', [0, 119], { size: 'medium', move: 'push-in' }, { subject: 'walker' })]))
    assert.ok(clips(doc).some((c) => c.id === 'A__move'))
    path(doc, 'walker', 0, [[12, 0, 96]])
    const r = lint(doc)
    const lost = only(r, 'CAMERA_SUBJECT_LOST')
    assert.equal(lost.length, 1, JSON.stringify(cameraIssues(r)))
    assert.equal(lost[0].clipId, 'A__move')
    assert.equal(lost[0].nodeId, 'cam')
    assert.equal(lost[0].otherNodeId, 'walker')
    assert.equal(lost[0].sequenceId, 'seq')
    assert.equal(lost[0].frameEnd, 119)
    assert.ok(lost[0].frameStart! > 20 && lost[0].frameStart! < 96, `frameStart ${lost[0].frameStart}`)
    assert.ok(lost[0].seconds)
    assert.match(lost[0].hint, /director move/)
    assert.ok(only(r, 'CAMERA_MOVE_OUT_OF_SYNC').some((i) => i.clipId === 'A__move' && i.detail === 'inputs'))
  })

  test('camera subject lost needs 3 consecutive frames: 2 frames away are not reported, 3 are', () => {
    assert.equal(SUBJECT_LOST_MIN_FRAMES, 3)
    const two = lint(glanceDoc([30, 31]))
    assert.equal(only(two, 'CAMERA_SUBJECT_LOST').length, 0, JSON.stringify(cameraIssues(two)))
    assert.equal(only(two, 'CAMERA_FRAMING_DRIFT').length, 0, JSON.stringify(cameraIssues(two)))
    const three = only(lint(glanceDoc([30, 31, 32])), 'CAMERA_SUBJECT_LOST')
    assert.equal(three.length, 1)
    assert.deepEqual([three[0].frameStart, three[0].frameEnd], [30, 32])
  })

  test('camera framing drift: a pan sweep away from a standing subject', () => {
    assert.deepEqual([DRIFT_NDC, DRIFT_MIN_FRAMES, EDGE_X, EDGE_Y], [0.3, 6, 0.85, 0.9])
    const doc = synced(withCuts(stage(), [moveCut('A', [0, 71], { size: 'medium', move: 'pan' }, { subject: 'zhang', aim: { x: 4.5, y: 1.5, z: 0 } })]))
    assert.ok(clips(doc).some((c) => c.id === 'A__move'))
    const r = lint(doc)
    const drift = only(r, 'CAMERA_FRAMING_DRIFT')
    assert.equal(drift.length, 1, JSON.stringify(cameraIssues(r)))
    assert.equal(only(r, 'CAMERA_SUBJECT_LOST').length, 0)
    assert.equal(drift[0].clipId, 'A__move')
    assert.equal(drift[0].otherNodeId, 'zhang')
    assert.equal(drift[0].frameEnd, 71)
    assert.ok((drift[0].value ?? 0) > 0.6, `value ${drift[0].value}`)
    assert.match(drift[0].hint, /director (move|frame)/)

    const far = synced(withCuts(stage(), [moveCut('A', [0, 71], { size: 'medium', move: 'pan' }, { subject: 'zhang', aim: { x: 12, y: 1.5, z: 0 } })]))
    const rf = lint(far)
    const lost = only(rf, 'CAMERA_SUBJECT_LOST')
    assert.equal(lost.length, 1, JSON.stringify(cameraIssues(rf)))
    for (const d of only(rf, 'CAMERA_FRAMING_DRIFT')) {
      assert.ok(d.frameEnd! < lost[0].frameStart! || d.frameStart! > lost[0].frameEnd!, `drift ${d.frameStart}-${d.frameEnd} overlaps lost`)
    }
  })

  test('camera path through obstacle: a track slide crossing a pillar; a subject-less move is unmeasured', () => {
    const doc = withCuts(stage(), [moveCut('A', [0, 71], { move: 'track' }, { metres: 4, direction: 'right' })])
    box(doc, 'pillar', [0.4, 3, 0.4], [2, 1.5, 6])
    const out = synced(doc)
    assert.ok(clips(out).some((c) => c.id === 'A__move'))
    const r = lint(out)
    const hits = only(r, 'CAMERA_PATH_THROUGH_OBSTACLE')
    assert.equal(hits.length, 1, JSON.stringify(cameraIssues(r)))
    assert.equal(hits[0].otherNodeId, 'pillar')
    assert.equal(hits[0].nodeId, 'cam')
    assert.equal(hits[0].clipId, 'A__move')
    assert.ok(hits[0].frameStart! > 0 && hits[0].frameEnd! < 71 && hits[0].frameEnd! >= hits[0].frameStart!)
    assert.equal(only(r, 'CAMERA_INSIDE_OBSTACLE').length, 0)
    assert.ok(r.coverage.unmeasured.includes('camera-move:A'), JSON.stringify(r.coverage.unmeasured))
  })

  test('camera placement: inside a box at the cut start; subject blocked for a framed camera; one per camera + code', () => {
    const inside = withCuts(stage(), [moveCut('c1', [0, 119], { move: 'static' }), moveCut('c2', [120, 239], { move: 'static' })])
    box(inside, 'crate', [1, 3, 1], [0, 1.5, 6])
    const ri = lint(inside)
    const hit = only(ri, 'CAMERA_INSIDE_OBSTACLE')
    assert.equal(hit.length, 1, JSON.stringify(cameraIssues(ri)))
    assert.deepEqual([hit[0].clipId, hit[0].nodeId, hit[0].otherNodeId, hit[0].frameStart], ['c1', 'cam', 'crate', 0])

    const framed = applyDirectorEdits(stage(), null, [{ op: 'frame', camera: 'camf', subject: 'zhang', size: 'medium', side: 'front' }])
    assert.ok(framed.ok)
    const doc = framed.document
    const camf = doc.content.nodes.find((n) => n.id === 'camf')!
    const p = camf.transform.position
    box(doc, 'screen', [0.6, 3, 0.6], [p.x / 2, 1.5, p.z / 2])
    const rb = lint(doc)
    const blocked = only(rb, 'CAMERA_SUBJECT_BLOCKED').filter((i) => i.nodeId === 'camf')
    assert.equal(blocked.length, 1, JSON.stringify(cameraIssues(rb)))
    assert.deepEqual([blocked[0].clipId, blocked[0].otherNodeId, blocked[0].detail, blocked[0].frameStart], ['camf', 'screen', 'zhang', 0])
    assert.match(blocked[0].hint, /director frame/)

    withCuts(doc, [{ id: 'k1', cameraNodeId: 'camf', sourceFrameStart: 0, sourceFrameEnd: 239, director: { shot: { move: 'static' } } } as DirectorCut])
    const rc = only(lint(doc), 'CAMERA_SUBJECT_BLOCKED').filter((i) => i.nodeId === 'camf')
    assert.equal(rc.length, 1)
    assert.equal(rc[0].clipId, 'k1')
  })

  test('camera move out of sync: retimed cut (range), missing clip, deleted in Studio', () => {
    const retimed = pushDoc()
    const seq = activeCutSequence(retimed)!.clips as DirectorCut[]
    seq[0].sourceFrameEnd = 129
    seq[1].sourceFrameStart = 130
    const range = only(lint(retimed), 'CAMERA_MOVE_OUT_OF_SYNC')
    assert.equal(range.length, 1, JSON.stringify(range))
    assert.deepEqual([range[0].clipId, range[0].nodeId, range[0].detail], ['B__move', 'cam', 'range'])
    assert.match(range[0].hint, /director move-sync/)

    const unsynced = withCuts(stage(), [moveCut('B', [120, 239], { size: 'close', move: 'push-in' }, { subject: 'zhang' })])
    assert.deepEqual(only(lint(unsynced), 'CAMERA_MOVE_OUT_OF_SYNC').map((i) => [i.clipId, i.detail]), [['B__move', 'missing']])
    const track = withCuts(stage(), [moveCut('B', [120, 239], { size: 'close', move: 'track' }, { subject: 'zhang' })])
    assert.equal(only(lint(track), 'CAMERA_MOVE_OUT_OF_SYNC').length, 0, 'a track on a standing subject compiles to nothing')
    const locked = withCuts(stage(), [moveCut('B', [120, 239], { size: 'close', move: 'push-in' }, { subject: 'zhang' })])
    locked.content.nodes.find((n) => n.id === 'cam')!.locked = true
    assert.equal(only(lint(locked), 'CAMERA_MOVE_OUT_OF_SYNC').length, 0, 'a locked camera is never compiled')

    const deleted = pushDoc()
    deleted.content.timeline.animation.cameraMotionClips = clips(deleted).filter((c) => c.id !== 'B__move')
    const studio = lintDirectorScene(deleted, null, { deleted: [{ id: 'B__move', by: 'studio' }] })
    ALL.push(studio)
    const gone = only(studio, 'CAMERA_MOVE_OUT_OF_SYNC')
    assert.deepEqual(gone.map((i) => [i.clipId, i.detail]), [['B__move', 'deleted-in-studio']])
    assert.match(gone[0].hint, /director move-sync --force/)
    assert.match(gone[0].hint, /director move --cut B/)
    assert.deepEqual(only(lint(deleted), 'CAMERA_MOVE_OUT_OF_SYNC').map((i) => i.detail), ['missing'])
  })

  test('camera move subject missing: a follow whose walker was deleted', () => {
    const doc = withCuts(stage('walker'), [moveCut('A', [0, 95], { size: 'full', move: 'follow' }, { subject: 'walker' })])
    path(doc, 'walker', 0, [[4, 0, 96]])
    const out = synced(doc)
    assert.ok(clips(out).some((c) => c.id === 'A__move'))
    out.content.nodes = out.content.nodes.filter((n) => n.id !== 'walker')
    const r = lint(out)
    const missing = only(r, 'CAMERA_MOVE_SUBJECT_MISSING')
    assert.equal(missing.length, 1, JSON.stringify(cameraIssues(r)))
    assert.deepEqual([missing[0].clipId, missing[0].nodeId, missing[0].otherNodeId], ['A__move', 'cam', 'walker'])
    assert.match(missing[0].hint, /director move --cut A/)
  })

  test('camera move subject missing after the delete cascade cleared it (03.1-06)', () => {
    for (const move of ['follow', 'pan', 'track', 'push-in'] as const) {
      const doc = withCuts(stage('walker'), [moveCut('A', [0, 95], { size: 'full', move }, { subject: 'walker' })])
      path(doc, 'walker', 0, [[4, 0, 96]])
      const out = synced(doc)
      assert.equal(pruneDirectorReferences(out, new Set(['walker'])), true)
      out.content.nodes = out.content.nodes.filter((n) => n.id !== 'walker')
      out.content.timeline.animation.waypointPathClips = []
      assert.equal(clips(out).some((c) => c.id === 'A__move'), false, move)
      const missing = only(lint(out), 'CAMERA_MOVE_SUBJECT_MISSING')
      if (move === 'push-in') {
        // push / pull fall back to a subject-less dolly along the view axis
        assert.equal(missing.length, 0, JSON.stringify(missing))
        continue
      }
      assert.equal(missing.length, 1, `${move}: ${JSON.stringify(missing)}`)
      assert.deepEqual([missing[0].clipId, missing[0].nodeId, missing[0].otherNodeId], ['A', 'cam', undefined])
      assert.match(missing[0].message, /has no subject/)
      assert.match(missing[0].hint, /director move --cut A/)
    }
  })

  test('camera move overridden by a follow binding; keyframes suspended; overlapping clips', () => {
    const bound = pushDoc()
    const binding = { nodeId: 'zhang', distance: 2, offset: { x: 0, y: 1.5, z: 2 }, lookAtOffset: { x: 0, y: 1.3, z: 0 }, follow: true, followRotation: false }
    bound.content.nodes.find((n) => n.id === 'cam')!.camera!.subject = binding
    const over = only(lint(bound), 'CAMERA_MOVE_OVERRIDDEN')
    assert.deepEqual(over.map((i) => [i.clipId, i.nodeId, i.otherNodeId]), [['B__move', 'cam', 'zhang']])
    bound.content.nodes.find((n) => n.id === 'cam')!.camera!.subject = { ...binding, overridesMotion: false }
    assert.equal(only(lint(bound), 'CAMERA_MOVE_OVERRIDDEN').length, 0)

    const fcurves = { version: 1, encoding: 'compact-v1', fcurves: [{ id: 'fc1', t: 'cam', p: 'transform.position', i: 0, k: [[0, 1, 'linear']] }] }
    const keyed = only(lint(pushDoc(), fcurves), 'CAMERA_KEYFRAMES_SUSPENDED')
    assert.deepEqual(keyed.map((i) => [i.clipId, i.nodeId]), [['B__move', 'cam']])
    assert.match(keyed[0].hint, /keyframes/)
    assert.equal(only(lint(pushDoc()), 'CAMERA_KEYFRAMES_SUSPENDED').length, 0)

    const overlap = pushDoc()
    const extra = structuredClone(clips(overlap).find((c) => c.id === 'B__move')!) as CameraMotionClip & { director?: unknown }
    extra.id = 'extra'
    extra.frameStart = 200
    delete extra.director
    ;(extra.motion as { presetId?: string }).presetId = 'push_in'
    clips(overlap).push(extra)
    const o = only(lint(overlap), 'CAMERA_MOVE_OVERLAP')
    assert.deepEqual(o.map((i) => [i.clipId, i.otherClipId, i.nodeId, i.frameStart, i.frameEnd]), [['extra', 'B__move', 'cam', 200, 239]])
  })

  test('camera clean scene: static cuts and unobstructed cameras give no CAMERA_* issue; coverage ends with the camera checks', () => {
    const doc = fixture()
    cuts(doc, [['cut_1', 'camera_1', 0, 119], ['cut_2', 'camera_1', 120, 239]])
    const r = lint(doc)
    assert.deepEqual(cameraIssues(r), [])
    assert.deepEqual(r.coverage.checks.slice(-2), ['camera-move', 'camera-placement'])
    assert.deepEqual(cameraIssues(lint(fixture())), [], 'a scene without cuts or camera clips')
    assert.deepEqual(cameraIssues(lint(pushDoc())), [], 'a compiled push-in on a standing subject is clean')
  })

  test('camera issue texts: every code has a message and a hint naming the fix', () => {
    for (const code of CAMERA_CODES) {
      const d = describeDirectorIssue(
        { code, severity: 'warning', clipId: 'cut_2__move', nodeId: 'cam', otherNodeId: 'zhang', otherClipId: 'x', frameStart: 48, frameEnd: 71, detail: 'range' },
        24,
      )
      assert.ok(d.message.length > 0 && !d.message.includes('undefined'), `${code}: ${d.message}`)
      assert.match(d.hint, /director (move|move-sync|frame)|keyframes|binding/, `${code}: ${d.hint}`)
    }
    const framed = describeDirectorIssue({ code: 'CAMERA_INSIDE_OBSTACLE', severity: 'warning', clipId: 'cam', nodeId: 'cam', otherNodeId: 'box' }, 24)
    assert.match(framed.message, /director frame/)
    const sliced = describeDirectorIssue({ code: 'CAMERA_SUBJECT_LOST', severity: 'warning', clipId: 'cut_2__move', nodeId: 'cam', otherNodeId: 'zhang' }, 24)
    assert.match(sliced.message, /cut cut_2\b/)
  })
})

// ---- shared lint fixture + cross-runtime golden (dist side: 03-07) ----
// Regenerate with UPDATE_DIRECTOR_GOLDEN=1 after an intended change to a lint check or message.

const LINT_FIXTURE = join(FIXTURES, 'director-lint-scene.json')
const LINT_GOLDEN = join(FIXTURES, 'director-lint.golden.json')
const GOLDEN_FIXTURES = ['director-scene.json', 'director-lint-scene.json']
const TOL = 1e-9

function lintFixture(): DirectorDocument {
  return JSON.parse(readFileSync(LINT_FIXTURE, 'utf8')) as DirectorDocument
}

test('director-lint-scene.json parses with the zod schema', () => {
  assert.ok(directorDocumentSchema.safeParse(lintFixture()).success)
})

test('lint fixture: each over-time check fires once, the imported prop is unmeasured', () => {
  const r = lint(lintFixture())
  assert.equal(r.ok, true, JSON.stringify(r.issues))
  const once = ['PATH_THROUGH_OBSTACLE', 'CHARACTER_COLLISION', 'SPEAKER_OCCLUDED', 'AXIS_CROSSED', 'PATH_LEG_SPEED_FAST']
  for (const code of once) assert.equal(only(r, code).length, 1, `${code}: ${JSON.stringify(r.issues)}`)
  assert.equal(only(r, 'PATH_THROUGH_OBSTACLE')[0].otherNodeId, 'table')
  assert.deepEqual([only(r, 'CHARACTER_COLLISION')[0].nodeId, only(r, 'CHARACTER_COLLISION')[0].otherNodeId], ['char_liu', 'char_xiao'])
  assert.equal(only(r, 'SPEAKER_OCCLUDED')[0].clipId, 'script_zhang_line')
  assert.equal(only(r, 'AXIS_CROSSED')[0].clipId, 'cut_3')
  assert.equal(only(r, 'PATH_LEG_SPEED_FAST')[0].clipId, 'wpath_xiao')
  assert.equal(only(r, 'SPEAKER_NOT_VISIBLE').length, 0)
  assert.deepEqual(r.coverage.unmeasured, ['prop_jar'])
  assert.equal(r.coverage.sampledFrames, 240)
})

test('lint fixture: the voice-over line warns once its offscreen flag is removed; measured bounds clear unmeasured', () => {
  const doc = lintFixture()
  const vo = doc.content.timeline.animation.scriptClips!.find((c) => c.id === 'script_zhang_vo') as ScriptClip & { director?: unknown }
  delete vo.director
  assert.ok(only(lint(doc), 'SPEAKER_OCCLUDED').some((i) => i.clipId === 'script_zhang_vo'))
  const bounds = { '0': { prop_jar: { min: { x: 3.8, y: 0, z: -1.7 }, max: { x: 4.2, y: 0.6, z: -1.3 } } } }
  assert.deepEqual(lintDirectorScene(lintFixture(), null, { nodeBounds: bounds }).coverage.unmeasured, [])
})

function assertNearDeep(actual: unknown, expected: unknown, at: string): void {
  if (typeof expected === 'number') {
    assert.equal(typeof actual, 'number', `${at}: ${String(actual)} vs ${expected}`)
    assert.ok(Math.abs((actual as number) - expected) <= TOL, `${at}: ${String(actual)} vs ${expected}`)
    return
  }
  if (expected === null || typeof expected !== 'object') {
    assert.equal(actual, expected, at)
    return
  }
  assert.ok(actual !== null && typeof actual === 'object', `${at}: not an object`)
  assert.equal(Array.isArray(actual), Array.isArray(expected), `${at}: array mismatch`)
  const a = actual as Record<string, unknown>
  const e = expected as Record<string, unknown>
  assert.deepEqual(Object.keys(a).sort(), Object.keys(e).sort(), `${at}: keys`)
  for (const key of Object.keys(e)) assertNearDeep(a[key], e[key], `${at}.${key}`)
}

test('lint golden: both director fixtures match director-lint.golden.json', () => {
  const actual: Record<string, DirectorLintResult> = {}
  for (const name of GOLDEN_FIXTURES) {
    const doc = JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as DirectorDocument
    actual[name] = lintDirectorScene(doc, null)
  }
  if (process.env.UPDATE_DIRECTOR_GOLDEN === '1') {
    writeFileSync(LINT_GOLDEN, `${JSON.stringify(actual, null, 2)}\n`, 'utf8')
  }
  assert.ok(existsSync(LINT_GOLDEN), 'missing golden: run with UPDATE_DIRECTOR_GOLDEN=1')
  const golden = JSON.parse(readFileSync(LINT_GOLDEN, 'utf8')) as unknown
  assertNearDeep(JSON.parse(JSON.stringify(actual)), golden, 'golden')
})

test('every issue has a message and a hint; seconds whenever frameStart is set', () => {
  assert.ok(ALL.length > 0)
  for (const r of ALL) {
    for (const i of r.issues) {
      assert.ok(i.message.length > 0 && i.hint.length > 0, JSON.stringify(i))
      if (i.frameStart !== undefined) assert.ok(i.seconds, JSON.stringify(i))
    }
  }
})

// ---- identity colours (D-09) ----

test('CHARACTER_COLORS_CLOSE: two blue characters warn once (on the later one); blue and red do not', () => {
  const doc = blank()
  const a = character(doc, 'a', 0, 0) as DraftNode & { director?: Record<string, unknown> }
  const b = character(doc, 'b', 3, 0) as DraftNode & { director?: Record<string, unknown> }
  a.director = { color: { hex: '#1F5FE0', name: 'blue' } }
  b.director = { color: { hex: '#1F5FE0', name: 'blue' } }
  const close = only(lint(doc), 'CHARACTER_COLORS_CLOSE')
  assert.equal(close.length, 1)
  assert.equal(close[0].severity, 'warning')
  assert.equal(close[0].nodeId, 'b')
  assert.equal(close[0].otherNodeId, 'a')
  assert.equal(close[0].value, 0)
  assert.match(close[0].message, /blue/)
  assert.match(close[0].hint, /director character/)

  b.director = { color: { hex: '#D92B2B', name: 'red' } }
  assert.equal(only(lint(doc), 'CHARACTER_COLORS_CLOSE').length, 0)
  // a near-blue custom colour is close too; defaults never are
  b.director = { color: { hex: '#2060E0', name: 'blue' } }
  assert.equal(only(lint(doc), 'CHARACTER_COLORS_CLOSE').length, 1)
  delete a.director
  delete b.director
  character(doc, 'c', 6, 0)
  assert.equal(only(lint(doc), 'CHARACTER_COLORS_CLOSE').length, 0)
})
