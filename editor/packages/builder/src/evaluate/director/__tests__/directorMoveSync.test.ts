// Topview Director: move sync tests (CAM-01, CAM-02, D-06, D-07, D-08, D-14): validateMoveSpec, syncCameraMoves
// ownership rules (idempotent, retime, Studio edit / delete, force, orphans, locked cameras, upstream clips),
// moveSyncStatus, and the frame / move / move-sync edit ops with the end-of-call sync; D-18 (05-25) hold clips.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { CameraMotionClip, DirectorDocument, DraftNode } from '../../../contract/types'
import { evaluateCameraPose } from '../../camera/CameraRig'
import { cutMoveSummaries, framingRecordOf, isDirectorHoldClip, isDirectorMoveClip, moveSyncStatus, syncCameraMoves } from '../camera'
import type { DirectorHoldClip, DirectorMoveClip, MoveReport, SyncResult } from '../camera'
import { validateMoveSpec } from '../cuts'
import type { DirectorCut } from '../cuts'
import { applyDirectorEdits } from '../edits'
import type { CameraResolved, EditFailure, EditResult, EditSuccess } from '../edits'
import { lintDirectorScene } from '../lint/lintScene'
import { pruneDirectorReferences } from '../references'
import { stableStringify } from '../sceneScript'
import { trackedIds } from '../studio/deleted'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures')

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(join(FIXTURES, 'director-scene.json'), 'utf8')) as DirectorDocument
}

/** Fixture + active cut list: A static wide (0..119), B close push-in on the standing 掌柜 (120..239). */
function movesDoc(): DirectorDocument {
  const doc = fixture()
  doc.content.editorial = {
    version: 1,
    activeSequenceId: 'seq',
    sequences: [
      {
        id: 'seq',
        clips: [
          { id: 'A', cameraNodeId: 'camera_1', sourceFrameStart: 0, sourceFrameEnd: 119, director: { shot: { size: 'wide', move: 'static' } } },
          {
            id: 'B',
            cameraNodeId: 'camera_1',
            sourceFrameStart: 120,
            sourceFrameEnd: 239,
            director: { shot: { size: 'close', move: 'push-in' }, move: { subject: 'char_zhang' } },
          },
        ] as DirectorCut[],
      },
    ],
  }
  return doc
}

const cuts = (d: DirectorDocument): DirectorCut[] =>
  d.content.editorial!.sequences.find((s) => s.id === d.content.editorial!.activeSequenceId)!.clips as DirectorCut[]
const cut = (d: DirectorDocument, id: string): DirectorCut => cuts(d).find((c) => c.id === id)!
const camClips = (d: DirectorDocument): CameraMotionClip[] => d.content.timeline.animation.cameraMotionClips ?? []
const clip = (d: DirectorDocument, id: string): DirectorMoveClip | undefined =>
  camClips(d).find((c) => c.id === id) as DirectorMoveClip | undefined
const report = (r: SyncResult, cutId: string): MoveReport => {
  const hit = r.moves.find((m) => m.cutId === cutId)
  assert.ok(hit, `no report for ${cutId}: ${JSON.stringify(r.moves)}`)
  return hit
}

/** Synced document with B__move written. */
function synced(): DirectorDocument {
  return syncCameraMoves(movesDoc(), null).document
}

/** Studio trim: the clip loses its last 10 frames, so its written hash no longer matches. */
function trimInStudio(d: DirectorDocument, id = 'B__move'): void {
  const c = clip(d, id)!
  c.frameEnd -= 10
}

describe('validateMoveSpec', () => {
  test('fit, enums, ranges, unknown fields', () => {
    assert.equal(validateMoveSpec({ subject: 'x', lag: 0.3 }, 'follow'), null)
    assert.equal(validateMoveSpec({ to: 'extreme-close' }, 'push-in'), null)
    assert.equal(validateMoveSpec({ metres: 1, direction: 'left' }, 'track'), null)
    assert.equal(validateMoveSpec({ aim: { x: 1, y: 1, z: 0 } }, 'pan'), null)
    assert.equal(validateMoveSpec({ zoom: true, lens: 85 }, 'pull-out'), null)
    assert.equal(validateMoveSpec({}, 'static'), null)
    const zoom = validateMoveSpec({ zoom: true }, 'pan')!
    assert.match(zoom, /zoom/)
    assert.match(zoom, /push-in, pull-out/)
    assert.match(validateMoveSpec({ metres: -1 }, 'push-in')!, /metres/)
    const extra = validateMoveSpec({ speed: 2 }, 'follow')!
    assert.match(extra, /unknown field "speed"/)
    assert.match(extra, /subject, to, metres/)
    assert.match(validateMoveSpec({ to: 'huge' }, 'push-in')!, /wide, full, medium, close, extreme-close/)
    assert.match(validateMoveSpec({ distance: 50 }, 'follow')!, /distance/)
    assert.match(validateMoveSpec({ lag: 3 }, 'follow')!, /lag/)
    assert.match(validateMoveSpec({ lens: 400, zoom: true }, 'push-in')!, /lens/)
    assert.match(validateMoveSpec({ lens: 85 }, 'push-in')!, /zoom: true/)
    assert.match(validateMoveSpec({ side: 'behind' }, 'track')!, /side applies to follow only/)
    assert.match(validateMoveSpec({ subject: 'x' }, 'static')!, /not static/)
    assert.match(validateMoveSpec('x', 'pan')!, /must be an object/)
  })
})

describe('syncCameraMoves', () => {
  test('writes one clip per moving cut; a second sync changes nothing', () => {
    const r = syncCameraMoves(movesDoc(), null)
    assert.deepEqual(r.written, ['B__move'])
    assert.deepEqual(r.removed, [])
    assert.deepEqual(r.skipped, [])
    assert.equal(report(r, 'A').status, 'none')
    assert.deepEqual(report(r, 'B'), { cutId: 'B', clipId: 'B__move', cameraId: 'camera_1', move: 'push-in', status: 'written', subject: 'char_zhang' })
    const c = clip(r.document, 'B__move')!
    assert.ok(isDirectorMoveClip(c))
    assert.deepEqual([c.frameStart, c.frameEnd, c.target.nodeId], [120, 239, 'camera_1'])
    assert.equal(c.director.sequenceId, 'seq')
    assert.equal(camClips(r.document).length, 1)

    const again = syncCameraMoves(r.document, null)
    assert.deepEqual(again.written, [])
    assert.equal(report(again, 'B').status, 'unchanged')
    assert.deepEqual(again.document, r.document)
  })

  test('the input document is never mutated; no clip array appears when nothing is written', () => {
    const doc = fixture()
    const before = structuredClone(doc)
    const r = syncCameraMoves(doc, null)
    assert.deepEqual(doc, before)
    assert.deepEqual(r.document, before)
    assert.deepEqual(r.moves, [])
  })

  test('a retimed cut replaces its clip with the new range', () => {
    const doc = synced()
    cut(doc, 'A').sourceFrameEnd = 149
    cut(doc, 'B').sourceFrameStart = 150
    const r = syncCameraMoves(doc, null)
    assert.deepEqual(r.written, ['B__move'])
    assert.equal(report(r, 'B').status, 'written')
    assert.deepEqual([clip(r.document, 'B__move')!.frameStart, clip(r.document, 'B__move')!.frameEnd], [150, 239])
    assert.equal(camClips(r.document).length, 1)
  })

  test('a clip edited in Studio is kept and reported; force regenerates it', () => {
    const doc = synced()
    trimInStudio(doc)
    const kept = structuredClone(clip(doc, 'B__move'))
    const r = syncCameraMoves(doc, null)
    assert.deepEqual(r.skipped, [{ kind: 'move', id: 'B__move', reason: 'edited-outside-script' }])
    assert.equal(report(r, 'B').status, 'skipped')
    assert.deepEqual(clip(r.document, 'B__move'), kept)
    assert.deepEqual(r.written, [])

    const forced = syncCameraMoves(doc, null, { force: true })
    assert.deepEqual(forced.written, ['B__move'])
    assert.equal(clip(forced.document, 'B__move')!.frameEnd, 239)
  })

  test('a clip deleted in Studio is not recreated; deleted by the CLI or forced it is', () => {
    const doc = movesDoc()
    const studio = syncCameraMoves(doc, null, { deleted: [{ id: 'B__move', by: 'studio' }] })
    assert.deepEqual(studio.skipped, [{ kind: 'move', id: 'B__move', reason: 'deleted-in-studio' }])
    assert.equal(clip(studio.document, 'B__move'), undefined)
    assert.equal(studio.document.content.timeline.animation.cameraMotionClips?.length ?? 0, 0)

    const cli = syncCameraMoves(doc, null, { deleted: [{ id: 'B__move', by: 'cli' }] })
    assert.deepEqual(cli.written, ['B__move'])
    const forced = syncCameraMoves(doc, null, { deleted: [{ id: 'B__move', by: 'studio' }], force: true })
    assert.deepEqual(forced.written, ['B__move'])
  })

  test('a cut that stops moving removes its unedited clip; an edited one is kept', () => {
    const doc = synced()
    cut(doc, 'B').director!.shot!.move = 'static'
    const r = syncCameraMoves(doc, null)
    assert.deepEqual(r.removed, ['B__move'])
    assert.equal(report(r, 'B').status, 'removed')
    assert.deepEqual(camClips(r.document), [])

    const edited = synced()
    trimInStudio(edited)
    cut(edited, 'B').director!.shot!.move = 'static'
    const k = syncCameraMoves(edited, null)
    assert.deepEqual(k.removed, [])
    assert.deepEqual(k.skipped, [{ kind: 'move', id: 'B__move', reason: 'edited-outside-script' }])
    assert.ok(clip(k.document, 'B__move'))
  })

  test('orphans: a removed cut drops its unedited clip, an edited orphan is kept unless forced', () => {
    const doc = synced()
    const seq = doc.content.editorial!.sequences[0]
    seq.clips = [{ ...seq.clips[0], sourceFrameEnd: 239 }]
    const r = syncCameraMoves(doc, null)
    assert.deepEqual(r.removed, ['B__move'])
    assert.deepEqual(report(r, 'B'), { cutId: 'B', clipId: 'B__move', cameraId: 'camera_1', move: 'push-in', status: 'removed', reason: 'orphan' })

    trimInStudio(doc)
    const k = syncCameraMoves(doc, null)
    assert.deepEqual(k.skipped, [{ kind: 'move', id: 'B__move', reason: 'edited-outside-script' }])
    assert.deepEqual(syncCameraMoves(doc, null, { force: true }).removed, ['B__move'])
  })

  test('only the active sequence compiles', () => {
    const doc = movesDoc()
    const ed = doc.content.editorial!
    ed.sequences.push({ id: 'still', clips: [{ id: 'S', cameraNodeId: 'camera_1', sourceFrameStart: 0, sourceFrameEnd: 239 }] })
    ed.activeSequenceId = 'still'
    const r = syncCameraMoves(doc, null)
    assert.deepEqual(r.written, [])
    assert.deepEqual(camClips(r.document), [])
    // switching away from a compiled sequence makes its clips orphans
    const compiled = synced()
    compiled.content.editorial!.sequences.push({ id: 'still', clips: [{ id: 'S', cameraNodeId: 'camera_1', sourceFrameStart: 0, sourceFrameEnd: 239 }] })
    compiled.content.editorial!.activeSequenceId = 'still'
    assert.deepEqual(syncCameraMoves(compiled, null).removed, ['B__move'])
  })

  test('a locked camera keeps its clips as they are (skipped camera-locked)', () => {
    const lock = (d: DirectorDocument) => {
      d.content.nodes.find((n) => n.id === 'camera_1')!.locked = true
      return d
    }
    const fresh = syncCameraMoves(lock(movesDoc()), null)
    assert.deepEqual(fresh.written, [])
    assert.deepEqual(fresh.skipped, [{ kind: 'move', id: 'B__move', reason: 'camera-locked' }])
    assert.equal(report(fresh, 'B').reason, 'camera-locked')

    const retimed = lock(synced())
    cut(retimed, 'B').sourceFrameStart = 150
    cut(retimed, 'A').sourceFrameEnd = 149
    const before = structuredClone(camClips(retimed))
    const r = syncCameraMoves(retimed, null, { force: true })
    assert.deepEqual(camClips(r.document), before)
    assert.deepEqual(r.skipped, [{ kind: 'move', id: 'B__move', reason: 'camera-locked' }])

    const stilled = lock(synced())
    cut(stilled, 'B').director!.shot!.move = 'static'
    assert.deepEqual(syncCameraMoves(stilled, null).removed, [])
    const orphan = lock(synced())
    orphan.content.editorial!.sequences[0].clips.pop()
    assert.deepEqual(syncCameraMoves(orphan, null).removed, [])
  })

  test('upstream camera clips are never touched', () => {
    const doc = synced()
    const upstream = { ...structuredClone(clip(doc, 'B__move')!), id: 'orbit_1' } as unknown as CameraMotionClip & { director?: unknown }
    delete upstream.director
    upstream.motion = { ...upstream.motion, id: 'orbit_1', presetId: 'orbit-left' }
    doc.content.timeline.animation.cameraMotionClips!.unshift(upstream)
    const seq = doc.content.editorial!.sequences[0]
    seq.clips = [{ ...seq.clips[0], sourceFrameEnd: 239 }]
    const r = syncCameraMoves(doc, null, { force: true })
    assert.deepEqual(r.removed, ['B__move'])
    assert.deepEqual(camClips(r.document), [upstream])
  })

  test('compile warnings carry the cut id; a subject-required move without a subject is a warning, not a failure', () => {
    const ghost = movesDoc()
    cut(ghost, 'B').director!.move = { subject: 'ghost' }
    const g = syncCameraMoves(ghost, null)
    assert.deepEqual(g.written, [])
    assert.deepEqual(g.warnings.map((w) => [w.code, w.cutId, w.nodeId]), [['CAMERA_MOVE_SUBJECT_MISSING', 'B', 'ghost']])

    const follow = movesDoc()
    cut(follow, 'B').director = { shot: { size: 'close', move: 'follow' } }
    const f = syncCameraMoves(follow, null)
    assert.deepEqual(f.written, [])
    assert.deepEqual(f.warnings.map((w) => [w.code, w.cutId]), [['DIRECTOR_MOVE_SUBJECT_REQUIRED', 'B']])
    assert.equal(report(f, 'B').status, 'none')

    const keyed = syncCameraMoves(movesDoc(), {
      version: 1,
      encoding: 'compact-v1',
      fcurves: [{ id: 'fc1', t: 'camera_1', p: 'transform.position', i: 0, k: [[0, 1, 'linear']] }],
    })
    assert.deepEqual(keyed.warnings.map((w) => [w.code, w.cutId, w.nodeId]), [['CAMERA_KEYFRAMES_SUSPENDED', 'B', 'camera_1']])
    assert.deepEqual(keyed.written, ['B__move'])

    const bound = movesDoc()
    bound.content.nodes.find((n) => n.id === 'camera_1')!.camera!.subject = { nodeId: 'char_zhang', follow: true, offset: { x: 0, y: 1.6, z: 3 }, lookAtOffset: { x: 0, y: 1.4, z: 0 } } as never
    const o = syncCameraMoves(bound, null)
    assert.deepEqual(o.warnings.map((w) => [w.code, w.cutId, w.nodeId]), [['CAMERA_MOVE_OVERRIDDEN', 'B', 'camera_1']])
  })

  test('forceCutIds regenerates / recreates only that cut; other cuts keep their skips', () => {
    const doc = movesDoc()
    cut(doc, 'A').director = { shot: { size: 'full', move: 'pull-out' } }
    const both = syncCameraMoves(doc, null).document
    assert.deepEqual(camClips(both).map((c) => c.id), ['A__move', 'B__move'])
    trimInStudio(both, 'A__move')
    trimInStudio(both, 'B__move')
    const r = syncCameraMoves(both, null, { forceCutIds: new Set(['B']) })
    assert.deepEqual(r.written, ['B__move'])
    assert.deepEqual(r.skipped, [{ kind: 'move', id: 'A__move', reason: 'edited-outside-script' }])
    assert.equal(clip(r.document, 'B__move')!.frameEnd, 239)
    assert.equal(clip(r.document, 'A__move')!.frameEnd, 109)

    const gone = syncCameraMoves(doc, null).document
    gone.content.timeline.animation.cameraMotionClips = []
    const deleted = [{ id: 'A__move', by: 'studio' as const }, { id: 'B__move', by: 'studio' as const }]
    const re = syncCameraMoves(gone, null, { deleted, forceCutIds: new Set(['B']) })
    assert.deepEqual(re.written, ['B__move'])
    assert.deepEqual(re.skipped, [{ kind: 'move', id: 'A__move', reason: 'deleted-in-studio' }])
  })

  test('forceCutIds leaves an unedited, unchanged clip alone', () => {
    const doc = synced()
    const r = syncCameraMoves(doc, null, { forceCutIds: new Set(['A', 'B']) })
    assert.deepEqual(r.written, [])
    assert.equal(report(r, 'B').status, 'unchanged')
    assert.deepEqual(r.document, doc)
  })

  test('script-owned cuts tag their clip with the script id', () => {
    const doc = movesDoc()
    cut(doc, 'B').director!.scriptId = 'tavern'
    assert.equal(clip(syncCameraMoves(doc, null).document, 'B__move')!.director.scriptId, 'tavern')
    const mapped = syncCameraMoves(movesDoc(), null, { scriptCutIds: new Map([['B', 's2']]) })
    assert.equal(clip(mapped.document, 'B__move')!.director.scriptId, 's2')
  })
})

describe('moveSyncStatus', () => {
  const problems = (d: DirectorDocument, deleted?: { id: string; by: 'studio' | 'cli' }[]) =>
    moveSyncStatus(d, null, { deleted }).map((p) => [p.cutId, p.clipId, p.problem])

  test('clean -> []; retimed -> range; moved subject -> inputs; orphan; missing; deleted in Studio', () => {
    assert.deepEqual(moveSyncStatus(synced(), null), [])
    assert.deepEqual(moveSyncStatus(fixture(), null), [])

    const retimed = synced()
    cut(retimed, 'A').sourceFrameEnd = 149
    cut(retimed, 'B').sourceFrameStart = 150
    assert.deepEqual(problems(retimed), [['B', 'B__move', 'range']])

    const moved = synced()
    moved.content.nodes.find((n) => n.id === 'char_zhang')!.transform.position.z = 1
    assert.deepEqual(problems(moved), [['B', 'B__move', 'inputs']])

    const orphan = synced()
    orphan.content.editorial!.sequences[0].clips.pop()
    assert.deepEqual(problems(orphan), [['B', 'B__move', 'orphan']])

    assert.deepEqual(problems(movesDoc()), [['B', 'B__move', 'missing']])

    const studio = moveSyncStatus(movesDoc(), null, { deleted: [{ id: 'B__move', by: 'studio' }] })
    assert.deepEqual(studio.map((p) => p.problem), ['deleted-in-studio'])
    assert.match(studio[0].hint, /director move-sync --force/)
    assert.match(studio[0].hint, /director move --cut B/)
  })

  test('no missing for a move that compiles to nothing or a locked camera', () => {
    const still = movesDoc()
    cut(still, 'B').director = { shot: { size: 'close', move: 'track' }, move: { subject: 'char_zhang' } }
    assert.deepEqual(moveSyncStatus(still, null), [])
    const locked = movesDoc()
    locked.content.nodes.find((n) => n.id === 'camera_1')!.locked = true
    assert.deepEqual(moveSyncStatus(locked, null), [])
  })
})

// ---------------------------------------------------------------- edit ops

function ok(r: EditResult): EditSuccess {
  assert.ok(r.ok, `expected ok, got ${JSON.stringify(r)}`)
  return r
}

function fail(r: EditResult, code: string): EditFailure {
  assert.equal(r.ok, false, `expected ${code}, got ok`)
  if (r.ok) throw new Error('unreachable')
  assert.equal(r.code, code, r.message)
  return r
}

const nodeOf = (d: DirectorDocument, id: string): DraftNode | undefined => d.content.nodes.find((n) => n.id === id)
const cameraItem = (r: EditSuccess): CameraResolved => r.resolved.find((x) => x.kind === 'camera') as CameraResolved

function boxNode(id: string, size: [number, number, number], at: [number, number, number]): DraftNode {
  return {
    id,
    type: 'primitive',
    name: id,
    visible: true,
    locked: false,
    transform: { position: { x: at[0], y: at[1], z: at[2] }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    primitive: { kind: 'BoxGeometry', parameters: { width: size[0], height: size[1], depth: size[2] } },
  } as DraftNode
}

const CU_ZHANG = { op: 'frame', camera: 'cam_cu_zhang2', subject: '掌柜', size: 'close', side: 'front-left' }

/** fixture + director cuts: cut_1 static wide 0..119 on 主相机, cut_2 medium 120..239 on 主相机. */
function cutsDoc(): DirectorDocument {
  return ok(
    applyDirectorEdits(fixture(), null, [
      {
        op: 'cuts',
        cuts: [
          { camera: '主相机', start: 0, shot: { size: 'wide', move: 'static' } },
          { camera: '主相机', start: 5, shot: { size: 'medium' } },
        ],
      },
    ]),
  ).document
}

describe('frame', () => {
  test('creates a named camera, writes the pose and the framing record; the same edit twice is idempotent', () => {
    const r = ok(applyDirectorEdits(fixture(), null, [CU_ZHANG]))
    const item = cameraItem(r)
    assert.equal(item.created, true)
    assert.equal(item.id, 'cam_cu_zhang2')
    assert.ok(r.written.includes('cam_cu_zhang2'))
    const node = nodeOf(r.document, 'cam_cu_zhang2')!
    assert.equal(node.type, 'camera')
    assert.equal(node.name, 'cam_cu_zhang2')
    // the report rounds to 4 decimals, the node keeps the solver's 5
    const close4 = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
      assert.ok(Math.abs(a.x - b.x) <= 5e-5 && Math.abs(a.y - b.y) <= 5e-5 && Math.abs(a.z - b.z) <= 5e-5, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`)
    close4(item.position, node.transform.position)
    close4(item.rotation, node.transform.rotation)
    close4(item.lookAt, node.camera!.lookAt!)
    assert.ok(Math.abs(item.fov - node.camera!.fov) <= 5e-5)
    assert.equal(node.camera!.subject, undefined)
    const rec = framingRecordOf(node)!
    assert.deepEqual(rec.request, { subjects: ['char_zhang'], size: 'close', side: 'front-left', at: 0 })
    assert.equal(rec.solved.frame, 0)
    assert.deepEqual([item.size, item.angle, item.side], ['close', 'eye-level', 'front-left'])
    assert.deepEqual(item.subjects, [{ id: 'char_zhang', name: '掌柜', height: 1.6, heightSource: 'asset' }])
    assert.ok(item.focalLength > 80 && item.focalLength < 90, String(item.focalLength))
    assert.ok(item.distance > 1.5 && item.distance < 3, String(item.distance))
    assert.ok(item.screen.eyes)

    const again = ok(applyDirectorEdits(r.document, null, [CU_ZHANG]))
    assert.equal(cameraItem(again).created, false)
    assert.deepEqual(again.document, r.document)
    assert.equal(ok(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, name: '掌柜近景' }])).document.content.nodes.at(-1)!.name, '掌柜近景')
  })

  test('reframing an existing camera drops its bindings and keeps the rest of its camera settings', () => {
    const doc = fixture()
    const cam = nodeOf(doc, 'camera_1')!
    Object.assign(cam.camera!, {
      aspectRatio: '16:9',
      subject: { nodeId: 'char_liu', follow: true, offset: { x: 0, y: 1.6, z: 3 }, lookAtOffset: { x: 0, y: 1.4, z: 0 } },
      lookAtTarget: { nodeId: 'char_liu' },
    })
    const r = ok(applyDirectorEdits(doc, null, [{ op: 'frame', camera: '主相机', subject: '铁头刘', size: 'medium' }]))
    assert.equal(cameraItem(r).created, false)
    const out = nodeOf(r.document, 'camera_1')!
    const c = out.camera as Record<string, unknown>
    assert.equal(c.subject, undefined)
    assert.equal(c.lookAtTarget, undefined)
    assert.deepEqual([c.aspectRatio, c.near, c.far, c.isPrimary], ['16:9', 0.1, 2000, true])
    assert.equal(out.name, '主相机')
  })

  test('solve time: the first cut of the camera, else the timeline start; `at` wins', () => {
    const frameAt = (d: DirectorDocument, extra: Record<string, unknown> = {}) =>
      cameraItem(ok(applyDirectorEdits(d, null, [{ op: 'frame', camera: '主相机', subject: '掌柜', size: 'medium', ...extra }]))).at
    assert.deepEqual(frameAt(fixture()), { seconds: 0, frame: 0 })
    const doc = cutsDoc()
    const cuts2 = doc.content.editorial!.sequences[0].clips
    cuts2[0].cameraNodeId = 'other'
    assert.equal(frameAt(doc).frame, 120)
    assert.deepEqual(frameAt(fixture(), { at: '84f' }), { seconds: 3.5, frame: 84 })
  })

  test('refusals: wrong node types, ambiguous names, over = subject, bad enums, locked camera', () => {
    fail(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, subject: '主相机' }]), 'DIRECTOR_TARGET_NOT_FOUND')
    const asChar = fail(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, camera: '掌柜' }]), 'DIRECTOR_TARGET_NOT_FOUND')
    assert.deepEqual((asChar.details as { candidates: { id: string }[] }).candidates.map((c) => c.id), ['char_zhang'])
    fail(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, camera: 'char_zhang' }]), 'DIRECTOR_TARGET_NOT_FOUND')
    const dup = fixture()
    for (const id of ['cam_x', 'cam_y']) dup.content.nodes.push({ ...structuredClone(nodeOf(dup, 'camera_1')!), id, name: 'dup' })
    fail(applyDirectorEdits(dup, null, [{ ...CU_ZHANG, camera: 'dup' }]), 'DIRECTOR_TARGET_AMBIGUOUS')
    fail(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, over: '掌柜' }]), 'DIRECTOR_FRAME_INVALID')
    fail(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, size: 'huge' }]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, side: 'above' }]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, lens: '85' }]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, zoom: true }]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, subjects: ['掌柜'] }]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(fixture(), null, [{ ...CU_ZHANG, shoulder: 'left' }]), 'DIRECTOR_EDIT_INVALID')
    const locked = fixture()
    nodeOf(locked, 'camera_1')!.locked = true
    const before = structuredClone(locked)
    fail(applyDirectorEdits(locked, null, [{ ...CU_ZHANG, camera: '主相机' }]), 'DIRECTOR_CAMERA_LOCKED')
    assert.deepEqual(locked, before)
  })

  test('two-shot and over-the-shoulder report their subjects; D-07: a camera inside a box warns with the camera id', () => {
    const two = cameraItem(ok(applyDirectorEdits(fixture(), null, [{ op: 'frame', camera: 'cam_two', subjects: ['铁头刘', '掌柜'], size: 'full' }])))
    assert.deepEqual(two.subjects.map((s) => s.id), ['char_liu', 'char_zhang'])
    const ots = cameraItem(
      ok(applyDirectorEdits(fixture(), null, [{ op: 'frame', camera: 'cam_ots', subject: '掌柜', over: '铁头刘', size: 'medium', shoulder: 'left' }])),
    )
    assert.deepEqual([ots.over, ots.shoulder, ots.side], ['char_liu', 'left', undefined])

    const free = cameraItem(ok(applyDirectorEdits(fixture(), null, [CU_ZHANG])))
    const doc = fixture()
    const p = free.position
    doc.content.nodes.push(boxNode('box_1', [1, 1, 1], [p.x, p.y, p.z]))
    const r = ok(applyDirectorEdits(doc, null, [CU_ZHANG]))
    assert.deepEqual(cameraItem(r).position, p)
    const w = r.warnings.find((x) => x.code === 'CAMERA_INSIDE_OBSTACLE')
    assert.ok(w, JSON.stringify(r.warnings))
    assert.deepEqual([w.nodeId, w.otherNodeId, w.index], ['cam_cu_zhang2', 'box_1', 0])
    assert.ok(cameraItem(r).warnings.some((x) => x.code === 'CAMERA_INSIDE_OBSTACLE'))
  })
})

describe('move op', () => {
  test('sets shot.move + director.move and compiles; static clears both clip and parameters', () => {
    const r = ok(applyDirectorEdits(cutsDoc(), null, [{ op: 'move', cut: 'cut_2', move: 'push-in', to: 'extreme-close' }]))
    const c2 = cut(r.document, 'cut_2')
    assert.deepEqual(c2.director, { shot: { size: 'medium', move: 'push-in' }, move: { to: 'extreme-close' } })
    assert.deepEqual(r.written, ['cut_2', 'cut_2__move'])
    assert.ok(clip(r.document, 'cut_2__move'))
    assert.deepEqual(r.moves?.map((m) => [m.cutId, m.status]), [['cut_2', 'written']])
    const item = r.resolved.find((x) => x.kind === 'cut')
    assert.deepEqual(item && item.kind === 'cut' ? item.move : null, { to: 'extreme-close' })

    const s = ok(applyDirectorEdits(r.document, null, [{ op: 'move', cut: 'cut_2', move: 'static' }]))
    assert.deepEqual(cut(s.document, 'cut_2').director, { shot: { size: 'medium', move: 'static' } })
    assert.deepEqual(s.removed, ['cut_2__move'])
    assert.deepEqual(camClips(s.document), [])
  })

  test('refusals: unknown cut, subject required, bad fit, locked camera; subjects resolve by name', () => {
    fail(applyDirectorEdits(cutsDoc(), null, [{ op: 'move', cut: 'nope', move: 'push-in' }]), 'DIRECTOR_CUT_NOT_FOUND')
    fail(applyDirectorEdits(cutsDoc(), null, [{ op: 'move', cut: 'cut_2', move: 'follow' }]), 'DIRECTOR_MOVE_SUBJECT_REQUIRED')
    fail(applyDirectorEdits(cutsDoc(), null, [{ op: 'move', cut: 'cut_2', move: 'pan', zoom: true }]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(cutsDoc(), null, [{ op: 'move', cut: 'cut_2', move: 'static', subject: '掌柜' }]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(cutsDoc(), null, [{ op: 'move', cut: 'cut_2' }]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(cutsDoc(), null, [{ op: 'move', cut: 'cut_2', move: 'dolly' }]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(cutsDoc(), null, [{ op: 'move', cut: 'cut_2', move: 'follow', subject: '主相机' }]), 'DIRECTOR_TARGET_NOT_FOUND')
    const f = ok(applyDirectorEdits(cutsDoc(), null, [{ op: 'move', cut: 'cut_2', move: 'follow', subject: '铁头刘', side: 'behind' }]))
    assert.deepEqual(cut(f.document, 'cut_2').director!.move, { subject: 'char_liu', side: 'behind' })
    assert.equal(clip(f.document, 'cut_2__move')!.director.subject, 'char_liu')
    const locked = cutsDoc()
    nodeOf(locked, 'camera_1')!.locked = true
    fail(applyDirectorEdits(locked, null, [{ op: 'move', cut: 'cut_2', move: 'push-in' }]), 'DIRECTOR_CAMERA_LOCKED')
  })

  test('cut and cuts ops carry move parameters; a new kind without parameters clears the old ones', () => {
    const r = ok(
      applyDirectorEdits(fixture(), null, [
        {
          op: 'cuts',
          cuts: [
            { camera: '主相机', start: 0, shot: { size: 'full', move: 'follow' }, move: { subject: '铁头刘', side: 'behind', distance: 2 } },
            { camera: '主相机', start: 6.5, shot: { size: 'medium' } },
          ],
        },
      ]),
    )
    assert.deepEqual(cut(r.document, 'cut_1').director, { shot: { size: 'full', move: 'follow' }, move: { subject: 'char_liu', side: 'behind', distance: 2 } })
    assert.deepEqual(r.written, ['cut_1', 'cut_2', 'cut_1__move'])
    fail(
      applyDirectorEdits(fixture(), null, [{ op: 'cuts', cuts: [{ camera: '主相机', start: 0, move: { subject: '铁头刘' } }] }]),
      'DIRECTOR_EDIT_INVALID',
    )
    const p = ok(applyDirectorEdits(r.document, null, [{ op: 'cut', id: 'cut_1', shot: { move: 'pull-out' } }]))
    assert.deepEqual(cut(p.document, 'cut_1').director, { shot: { size: 'full', move: 'pull-out' } })
    assert.equal(clip(p.document, 'cut_1__move')!.director.move, 'pull-out')
    const m = ok(applyDirectorEdits(r.document, null, [{ op: 'cut', id: 'cut_1', move: { subject: '掌柜', distance: 3 } }]))
    assert.deepEqual(cut(m.document, 'cut_1').director!.move, { subject: 'char_zhang', distance: 3 })
  })

  test('move-sync: without force an edited clip is skipped, with force regenerated', () => {
    const doc = ok(applyDirectorEdits(cutsDoc(), null, [{ op: 'move', cut: 'cut_2', move: 'push-in' }])).document
    trimInStudio(doc, 'cut_2__move')
    const plain = ok(applyDirectorEdits(doc, null, [{ op: 'move-sync' }]))
    assert.deepEqual(plain.skipped, [{ kind: 'move', id: 'cut_2__move', reason: 'edited-outside-script' }])
    assert.deepEqual(plain.written, [])
    const forced = ok(applyDirectorEdits(doc, null, [{ op: 'move-sync', force: true }]))
    assert.deepEqual(forced.written, ['cut_2__move'])
    assert.equal(clip(forced.document, 'cut_2__move')!.frameEnd, 239)
    fail(applyDirectorEdits(doc, null, [{ op: 'move-sync', force: 'yes' }]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(doc, null, [{ op: 'move-sync', all: true }]), 'DIRECTOR_EDIT_INVALID')
  })

  test('a targeted move / cut edit forces its own clip only; Studio-deleted clips come back as recreated', () => {
    const doc = ok(
      applyDirectorEdits(cutsDoc(), null, [
        { op: 'move', cut: 'cut_1', move: 'push-in' },
        { op: 'move', cut: 'cut_2', move: 'push-in' },
      ]),
    ).document
    assert.deepEqual(camClips(doc).map((c) => c.id), ['cut_1__move', 'cut_2__move'])
    trimInStudio(doc, 'cut_1__move')
    trimInStudio(doc, 'cut_2__move')
    const r = ok(applyDirectorEdits(doc, null, [{ op: 'move', cut: 'cut_2', move: 'push-in' }]))
    assert.deepEqual(r.written, ['cut_2__move'])
    assert.deepEqual(r.skipped, [{ kind: 'move', id: 'cut_1__move', reason: 'edited-outside-script' }])

    const gone = structuredClone(doc)
    gone.content.timeline.animation.cameraMotionClips = []
    const deleted = [{ id: 'cut_1__move', by: 'studio' as const }, { id: 'cut_2__move', by: 'studio' as const }]
    const c = ok(applyDirectorEdits(gone, null, [{ op: 'cut', id: 'cut_2', shot: { move: 'push-in' } }], { deleted }))
    assert.deepEqual(c.recreated, ['cut_2__move'])
    assert.deepEqual(c.skipped, [{ kind: 'move', id: 'cut_1__move', reason: 'deleted-in-studio' }])
    // an edit that does not name the move leaves the Studio delete alone
    const t = ok(applyDirectorEdits(gone, null, [{ op: 'cut', id: 'cut_2', shot: { intent: 'reply' } }], { deleted }))
    assert.deepEqual(t.recreated, [])
  })

  test('every write ends with one sync: a path edit regenerates the follow clip in the same call', () => {
    const doc = ok(
      applyDirectorEdits(fixture(), null, [
        { op: 'cuts', cuts: [{ camera: '主相机', start: 0, shot: { size: 'full', move: 'follow' }, move: { subject: '铁头刘' } }] },
      ]),
    ).document
    const before = clip(doc, 'cut_1__move')!
    const r = ok(applyDirectorEdits(doc, null, [{ op: 'path', character: '铁头刘', waypoints: [{ x: -3, z: 3, at: 4 }] }]))
    assert.deepEqual(r.written, ['wpath_liu', 'cut_1__move'])
    assert.notEqual(clip(r.document, 'cut_1__move')!.director.inputs, before.director.inputs)
  })
})

describe('locked', () => {
  test('a cut edit on a locked camera writes the cut; the sync reports the move skipped', () => {
    const doc = cutsDoc()
    nodeOf(doc, 'camera_1')!.locked = true
    const r = ok(applyDirectorEdits(doc, null, [{ op: 'cut', id: 'cut_2', shot: { move: 'push-in' } }]))
    assert.deepEqual(r.written, ['cut_2'])
    assert.deepEqual(r.skipped, [{ kind: 'move', id: 'cut_2__move', reason: 'camera-locked' }])
    assert.deepEqual(camClips(r.document), [])
  })
})

// ---------------------------------------------------------------- cross-runtime camera golden
// The CONTEXT specifics on director-scene.json: follow 铁头刘 from behind at 2 m, OTS over his right shoulder onto
// 掌柜, close-up of 掌柜 from his left pushing in to extreme close. Each frame edit carries an explicit `at` equal to
// its cut start, so the first apply (no cuts yet) and a re-apply (cuts exist) solve at the same frame.
// Regenerate with UPDATE_DIRECTOR_GOLDEN=1 after an intended change to framing, moves or the bake.

const CAMERA_GOLDEN = join(FIXTURES, 'director-camera.golden.json')
const GOLDEN_TOL = 1e-9

const GOLDEN_EDITS = [
  { op: 'frame', camera: 'cam_follow', subject: '铁头刘', size: 'full', side: 'behind', at: '0f' },
  { op: 'frame', camera: 'cam_ots', subject: '掌柜', over: '铁头刘', shoulder: 'right', size: 'medium', at: '156f' },
  { op: 'frame', camera: 'cam_cu_zhang', subject: '掌柜', size: 'close', side: 'front-left', at: '200f' },
  {
    op: 'cuts',
    cuts: [
      { camera: 'cam_follow', start: '0f', end: '155f', shot: { size: 'full', move: 'follow' }, move: { subject: '铁头刘', side: 'behind', distance: 2 } },
      { camera: 'cam_ots', start: '156f', end: '199f', shot: { size: 'medium', move: 'static' } },
      { camera: 'cam_cu_zhang', start: '200f', end: '239f', shot: { size: 'close', move: 'push-in' }, move: { to: 'extreme-close' } },
    ],
  },
]

function sampleAt(c: CameraMotionClip, k: number) {
  const v = (suffix: string) => c.motion.curves.find((cv) => cv.id.endsWith(`:${suffix}`))!.keyframes[k].value
  // frame from the key time: one key per frame on a move, two keys (start, end) on a D-18 hold
  const ms = c.motion.curves[0].keyframes[k].time
  return { frame: c.frameStart + Math.round((ms * 24) / 1000), position: { x: v('px'), y: v('py'), z: v('pz') }, lookAt: { x: v('lx'), y: v('ly'), z: v('lz') }, fov: v('fov') }
}

function goldenOf(r: EditSuccess) {
  return {
    edits: GOLDEN_EDITS,
    written: r.written,
    resolved: r.resolved.filter((x) => x.kind === 'camera'),
    clips: camClips(r.document).map((c) => {
      const n = c.motion.curves[0].keyframes.length - 1
      return {
        id: c.id,
        cameraId: c.target.nodeId,
        frameStart: c.frameStart,
        frameEnd: c.frameEnd,
        director: (c as DirectorMoveClip).director,
        keys: Object.fromEntries(c.motion.curves.map((cv) => [cv.id, cv.keyframes.length])),
        first: sampleAt(c, 0),
        mid: sampleAt(c, Math.floor(n / 2)),
        last: sampleAt(c, n),
      }
    }),
    warnings: r.warnings,
  }
}

function assertNearDeep(actual: unknown, expected: unknown, at: string): void {
  if (typeof expected === 'number') {
    assert.equal(typeof actual, 'number', `${at}: ${String(actual)} vs ${expected}`)
    assert.ok(Math.abs((actual as number) - expected) <= GOLDEN_TOL, `${at}: ${String(actual)} vs ${expected}`)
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

test('camera golden: frame + move edits on director-scene.json match director-camera.golden.json and re-apply writes nothing', () => {
  const r = ok(applyDirectorEdits(fixture(), null, GOLDEN_EDITS))
  const actual = JSON.parse(JSON.stringify(goldenOf(r))) as unknown
  assert.deepEqual(camClips(r.document).map((c) => c.id), ['cut_1__move', 'cut_3__move', 'cut_1__hold'])
  if (process.env.UPDATE_DIRECTOR_GOLDEN === '1') {
    writeFileSync(CAMERA_GOLDEN, `${JSON.stringify(actual, null, 2)}\n`, 'utf8')
  }
  assert.ok(existsSync(CAMERA_GOLDEN), 'missing golden: run with UPDATE_DIRECTOR_GOLDEN=1')
  assertNearDeep(actual, JSON.parse(readFileSync(CAMERA_GOLDEN, 'utf8')) as unknown, 'golden')

  const again = ok(applyDirectorEdits(r.document, null, GOLDEN_EDITS))
  assert.equal(stableStringify(again.document), stableStringify(r.document))
  assert.ok((again.moves ?? []).length > 0)
  for (const m of again.moves ?? []) assert.equal(m.status, 'unchanged', JSON.stringify(m))
  assert.deepEqual(moveSyncStatus(r.document, null), [])
})

// ---------------------------------------------------------------- D-18 hold after a moving cut (05-25)

const HOLD_FPS = 24

/**
 * fixture + camera_2; cut list P push-in 0..59 (camera_1), S static 60..99 (camera_1, right after the move),
 * O static 100..139 (camera_2), T static 140..179 (camera_1, after another camera's cut), Q push-in 180..239
 * (camera_1). Without Q, T runs to the timeline end (239).
 */
function holdDoc(withNextMove = true): DirectorDocument {
  const doc = fixture()
  const cam2 = structuredClone(nodeOf(doc, 'camera_1')!)
  cam2.id = 'camera_2'
  cam2.name = 'cam2'
  cam2.transform.position = { x: 6, y: 1.6, z: 6 }
  ;(cam2.camera as { isPrimary?: boolean }).isPrimary = false
  doc.content.nodes.push(cam2)
  const push = (id: string, s: number, e: number): DirectorCut => ({
    id,
    cameraNodeId: 'camera_1',
    sourceFrameStart: s,
    sourceFrameEnd: e,
    director: { shot: { size: 'close', move: 'push-in' }, move: { subject: 'char_zhang' } },
  })
  const still = (id: string, cameraNodeId: string, s: number, e: number): DirectorCut => ({
    id,
    cameraNodeId,
    sourceFrameStart: s,
    sourceFrameEnd: e,
    director: { shot: { size: 'wide', move: 'static' } },
  })
  const clips = [
    push('P', 0, 59),
    still('S', 'camera_1', 60, 99),
    still('O', 'camera_2', 100, 139),
    ...(withNextMove ? [still('T', 'camera_1', 140, 179), push('Q', 180, 239)] : [still('T', 'camera_1', 140, 239)]),
  ]
  doc.content.editorial = { version: 1, activeSequenceId: 'seq', sequences: [{ id: 'seq', clips }] }
  return doc
}

const heldSynced = (withNextMove = true): DirectorDocument => syncCameraMoves(holdDoc(withNextMove), null).document
const anyClip = (d: DirectorDocument, id: string): CameraMotionClip | undefined => camClips(d).find((c) => c.id === id)
const range = (d: DirectorDocument, id: string): [number, number] | undefined => {
  const c = anyClip(d, id)
  return c ? [c.frameStart, c.frameEnd] : undefined
}
const poseAt = (d: DirectorDocument, cameraId: string, f: number) => evaluateCameraPose(nodeOf(d, cameraId)!, camClips(d), f, HOLD_FPS)
const moveEnd = (d: DirectorDocument, moveId: string) => {
  const m = anyClip(d, moveId)!
  return evaluateCameraPose(nodeOf(d, m.target.nodeId)!, [m], m.frameEnd, HOLD_FPS)
}

type Pose = { position: number[]; lookAt: number[]; fov: number }

function nearPose(a: Pose, b: Pose, at: string): void {
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(a.position[i] - b.position[i]) <= GOLDEN_TOL, `${at} position[${i}]: ${a.position[i]} vs ${b.position[i]}`)
    assert.ok(Math.abs(a.lookAt[i] - b.lookAt[i]) <= GOLDEN_TOL, `${at} lookAt[${i}]: ${a.lookAt[i]} vs ${b.lookAt[i]}`)
  }
  assert.ok(Math.abs(a.fov - b.fov) <= GOLDEN_TOL, `${at} fov: ${a.fov} vs ${b.fov}`)
}

const NO_HOLDS = { written: [], removed: [] }

describe('D-18 hold after a moving cut', () => {
  test('a later static cut on the camera, right after the move or after another camera, shows the held end pose', () => {
    const r = syncCameraMoves(holdDoc(), null)
    assert.deepEqual(r.written, ['P__move', 'Q__move'])
    assert.deepEqual(r.holds, { written: ['P__hold'], removed: [] })
    assert.deepEqual(camClips(r.document).map((c) => c.id), ['P__move', 'Q__move', 'P__hold'])
    const h = anyClip(r.document, 'P__hold')!
    assert.ok(isDirectorHoldClip(h))
    assert.equal(isDirectorMoveClip(h), false)
    assert.deepEqual([h.frameStart, h.frameEnd, h.target.nodeId], [60, 179, 'camera_1'])
    assert.deepEqual((h as DirectorHoldClip).director, { holdOf: 'P__move' })
    assert.equal(h.motion.presetId, 'director-hold')
    const end = moveEnd(r.document, 'P__move')
    for (let f = 60; f <= 179; f++) nearPose(poseAt(r.document, 'camera_1', f), end, `frame ${f}`)
    nearPose(poseAt(r.document, 'camera_1', 59), end, 'the move end')
    // the other camera's cut is untouched: camera_2 plays its placed pose
    nearPose(poseAt(r.document, 'camera_2', 120), evaluateCameraPose(nodeOf(r.document, 'camera_2')!, [], 120, HOLD_FPS), 'camera_2')
  })

  test('the hold stops the frame before the next move; the next move starts from its own first sample', () => {
    const doc = heldSynced()
    const q = anyClip(doc, 'Q__move')!
    nearPose(poseAt(doc, 'camera_1', 179), moveEnd(doc, 'P__move'), 'frame 179')
    nearPose(poseAt(doc, 'camera_1', 180), evaluateCameraPose(nodeOf(doc, 'camera_1')!, [q], 180, HOLD_FPS), 'frame 180')
    assert.equal(anyClip(doc, 'Q__hold'), undefined, 'Q ends at the timeline end')
  })

  test('no later clip: the hold runs to the timeline end; a move ending at the timeline end has none', () => {
    assert.deepEqual(range(heldSynced(false), 'P__hold'), [60, 239])
    const m = syncCameraMoves(movesDoc(), null)
    assert.deepEqual(m.holds, NO_HOLDS)
    assert.equal(camClips(m.document).some(isDirectorHoldClip), false)
  })

  test('a move trimmed shorter than its cut is kept and holds for the rest of the cut', () => {
    const doc = heldSynced()
    trimInStudio(doc, 'P__move')
    const r = syncCameraMoves(doc, null)
    assert.deepEqual(r.skipped, [{ kind: 'move', id: 'P__move', reason: 'edited-outside-script' }])
    assert.deepEqual(r.written, [])
    assert.deepEqual(r.holds, { written: ['P__hold'], removed: [] })
    assert.deepEqual(range(r.document, 'P__hold'), [50, 179])
    const end = moveEnd(r.document, 'P__move')
    for (const f of [49, 50, 59, 60, 179]) nearPose(poseAt(r.document, 'camera_1', f), end, `frame ${f}`)
  })

  test('same inputs write nothing; the input document is never mutated; edits report holds apart from written', () => {
    const doc = holdDoc()
    const before = structuredClone(doc)
    const r = syncCameraMoves(doc, null)
    assert.deepEqual(doc, before)
    const again = syncCameraMoves(r.document, null)
    assert.deepEqual(again.written, [])
    assert.deepEqual(again.holds, NO_HOLDS)
    assert.equal(stableStringify(again.document), stableStringify(r.document))

    const e = ok(applyDirectorEdits(holdDoc(), null, [{ op: 'move-sync' }]))
    assert.deepEqual(e.written, ['P__move', 'Q__move'])
    assert.deepEqual(e.holds, { written: ['P__hold'], removed: [] })
    const e2 = ok(applyDirectorEdits(e.document, null, [{ op: 'move-sync' }]))
    assert.deepEqual(e2.written, [])
    assert.equal(e2.holds, undefined)
    assert.equal(stableStringify(e2.document), stableStringify(e.document))
  })

  test('the hold goes with its move (static, orphan); a locked camera keeps its holds; an upstream clip caps the hold', () => {
    const stilled = heldSynced()
    cut(stilled, 'P').director!.shot!.move = 'static'
    const s = syncCameraMoves(stilled, null)
    assert.deepEqual(s.removed, ['P__move'])
    assert.deepEqual(s.holds, { written: [], removed: ['P__hold'] })
    assert.equal(anyClip(s.document, 'P__hold'), undefined)

    const orphan = heldSynced()
    const seq = orphan.content.editorial!.sequences[0]
    seq.clips = seq.clips.filter((c) => c.id !== 'P')
    const o = syncCameraMoves(orphan, null)
    assert.deepEqual(o.removed, ['P__move'])
    assert.deepEqual(o.holds.removed, ['P__hold'])

    const locked = heldSynced()
    nodeOf(locked, 'camera_1')!.locked = true
    anyClip(locked, 'P__hold')!.frameEnd = 150
    const kept = structuredClone(camClips(locked))
    const l = syncCameraMoves(locked, null, { force: true })
    assert.deepEqual(camClips(l.document), kept)
    assert.deepEqual(l.holds, NO_HOLDS)
    const fresh = holdDoc()
    nodeOf(fresh, 'camera_1')!.locked = true
    assert.deepEqual(camClips(syncCameraMoves(fresh, null).document), [])

    const capped = heldSynced()
    const upstream = { ...structuredClone(anyClip(capped, 'P__move')!), id: 'orbit_1', frameStart: 120, frameEnd: 130 } as CameraMotionClip & {
      director?: unknown
    }
    delete upstream.director
    upstream.motion = { ...upstream.motion, id: 'orbit_1', presetId: 'orbit-left' }
    camClips(capped).unshift(upstream)
    const c = syncCameraMoves(capped, null)
    assert.deepEqual(c.holds, { written: ['P__hold'], removed: [] })
    assert.deepEqual(range(c.document, 'P__hold'), [60, 119])
    assert.deepEqual(camClips(c.document)[0], upstream)
  })

  test('a deleted ref for a hold id does not stop the hold', () => {
    for (const by of ['studio', 'cli'] as const) {
      const r = syncCameraMoves(holdDoc(), null, { deleted: [{ id: 'P__hold', by }] })
      assert.deepEqual(r.holds.written, ['P__hold'], by)
      assert.deepEqual(r.skipped, [], by)
    }
  })

  test('holds are no moves: trackedIds, cutMoveSummaries and lint ignore them; pruning a move drops its hold', () => {
    const doc = heldSynced()
    assert.equal(trackedIds(doc).has('P__hold'), false)
    assert.ok(trackedIds(doc).has('P__move'))
    assert.deepEqual(
      cutMoveSummaries(doc, null).map((m) => [m.cutId, m.status, m.clipId]),
      [
        ['P', 'compiled', 'P__move'],
        ['S', 'none', null],
        ['O', 'none', null],
        ['T', 'none', null],
        ['Q', 'compiled', 'Q__move'],
      ],
    )
    const lint = lintDirectorScene(doc, null)
    assert.deepEqual(lint.coverage.unmeasured.filter((u) => /^camera-move:(S|O|T)$/.test(u)), [])
    const state = ['CAMERA_MOVE_OVERLAP', 'CAMERA_MOVE_OUT_OF_SYNC', 'CAMERA_KEYFRAMES_SUSPENDED']
    assert.deepEqual(lint.issues.filter((i) => state.includes(i.code)), [])
    assert.equal(lint.issues.some((i) => i.clipId === 'P__hold'), false)

    const pruned = structuredClone(doc)
    assert.ok(pruneDirectorReferences(pruned, new Set(['char_zhang'])))
    assert.deepEqual(camClips(pruned), [])
  })

  test('placement lint reads the held pose on frames a hold covers', () => {
    const doc = fixture()
    doc.content.editorial = {
      version: 1,
      activeSequenceId: 'seq',
      sequences: [
        {
          id: 'seq',
          clips: [
            {
              id: 'F',
              cameraNodeId: 'camera_1',
              sourceFrameStart: 0,
              sourceFrameEnd: 59,
              director: { shot: { size: 'full', move: 'follow' }, move: { subject: 'char_liu', side: 'behind', distance: 2 } },
            },
            { id: 'S', cameraNodeId: 'camera_1', sourceFrameStart: 60, sourceFrameEnd: 239, director: { shot: { size: 'wide', move: 'static' } } },
          ] as DirectorCut[],
        },
      ],
    }
    const held = syncCameraMoves(doc, null).document
    assert.deepEqual(range(held, 'F__hold'), [60, 239])
    const inside = (d: DirectorDocument) =>
      lintDirectorScene(d, null).issues.filter((i) => i.code === 'CAMERA_INSIDE_OBSTACLE' && i.nodeId === 'camera_1')

    // a held pose inside a box warns (the static cut S starts inside it)
    const end = moveEnd(held, 'F__move').position
    const a = structuredClone(held)
    a.content.nodes.push(boxNode('box_held', [0.4, 1, 0.4], [end[0], end[1], end[2]]))
    assert.deepEqual(inside(a).map((i) => [i.otherNodeId, i.frameStart]), [['box_held', 60]])

    // a placed pose inside a box, at a framing solve frame the hold covers, is never on air: no warning
    const b = structuredClone(held)
    const cam = nodeOf(b, 'camera_1')! as DraftNode & { director?: unknown }
    cam.director = { framing: { request: { subjects: ['char_zhang'], size: 'wide', at: 150 }, solved: { frame: 150, distance: 8, focalLength: 35 } } }
    const p = cam.transform.position
    b.content.nodes.push(boxNode('box_placed', [0.4, 1, 0.4], [p.x, p.y, p.z]))
    assert.deepEqual(inside(b), [])
    // without the hold the placed pose is on air again and warns
    const c = structuredClone(b)
    c.content.timeline.animation.cameraMotionClips = camClips(c).filter((x) => !isDirectorHoldClip(x))
    assert.deepEqual(inside(c).map((i) => i.otherNodeId), ['box_placed'])
  })
})
