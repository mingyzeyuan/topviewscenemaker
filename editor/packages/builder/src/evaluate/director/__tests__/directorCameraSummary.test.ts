// Topview Director: camera / move summaries for `director show` (CAM-01, CAM-02, D-06): framing records, locked and
// script-edited flags, lens, and per cut the compiled move's status and its start / mid / end camera pose.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { CameraMotionClip, DirectorDocument, DraftNode } from '../../../contract/types'
import { evaluateCameraPose } from '../../camera/CameraRig'
import { fovToFocalLength } from '../../camera/focalLength'
import { cameraSummaries, cutMoveSummaries } from '../camera'
import type { CutMoveSummary } from '../camera'
import type { DirectorCut } from '../cuts'
import { applyDirectorEdits } from '../edits'
import type { EditResult, EditSuccess } from '../edits'
import { ownedHash } from '../sceneScript'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures')

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(join(FIXTURES, 'director-scene.json'), 'utf8')) as DirectorDocument
}

function ok(r: EditResult): EditSuccess {
  assert.ok(r.ok, JSON.stringify(r))
  return r
}

/** The camera golden scene: follow (cut_1), OTS static (cut_2), close-up push-in (cut_3). */
function staged(): DirectorDocument {
  return ok(applyDirectorEdits(fixture(), null, [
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
  ])).document
}

const node = (d: DirectorDocument, id: string): DraftNode => d.content.nodes.find((n) => n.id === id)!
const camClips = (d: DirectorDocument): CameraMotionClip[] => d.content.timeline.animation.cameraMotionClips ?? []
const cutOf = (d: DirectorDocument, id: string): DirectorCut =>
  (d.content.editorial!.sequences.find((s) => s.id === d.content.editorial!.activeSequenceId)!.clips as DirectorCut[]).find((c) => c.id === id)!
const summary = (list: CutMoveSummary[], cutId: string): CutMoveSummary => {
  const hit = list.find((m) => m.cutId === cutId)
  assert.ok(hit, `no summary for ${cutId}: ${JSON.stringify(list)}`)
  return hit
}
const dist = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

describe('cameraSummaries', () => {
  test('framed camera: subjects with names, solve time, lens; unframed: null; lens from fov', () => {
    const d = staged()
    const list = cameraSummaries(d)
    assert.deepEqual(list.map((c) => c.id), d.content.nodes.filter((n) => n.type === 'camera').map((n) => n.id))
    const ots = list.find((c) => c.id === 'cam_ots')!
    assert.ok(ots.framing)
    assert.deepEqual(ots.framing.subjects, [{ id: 'char_zhang', name: '掌柜' }])
    assert.equal(ots.framing.size, 'medium')
    assert.equal(ots.framing.over, 'char_liu')
    assert.equal(ots.framing.shoulder, 'right')
    assert.deepEqual(ots.framing.at, { seconds: 6.5, frame: 156 })
    assert.equal(ots.framing.focalLength, Math.round(ots.framing.focalLength * 1e4) / 1e4)
    assert.ok(ots.framing.distance > 0)
    const cu = list.find((c) => c.id === 'cam_cu_zhang')!
    assert.equal(cu.framing!.side, 'front-left')
    assert.equal(cu.framing!.focalLength, 85)
    const fov = node(d, 'cam_cu_zhang').camera!.fov
    assert.equal(cu.fov, Math.round(fov * 1e4) / 1e4)
    assert.equal(cu.focalLength, Math.round(fovToFocalLength(fov) * 1e4) / 1e4)
    const plain = list.find((c) => c.id === 'camera_1')!
    assert.equal(plain.framing, null)
    assert.equal(plain.locked, false)
    assert.equal(plain.edited, false)
  })

  test('locked flag; a script camera reads edited once its node changes', () => {
    const d = staged()
    node(d, 'camera_1').locked = true
    const cam = node(d, 'cam_follow') as DraftNode & { director: Record<string, unknown> }
    cam.director.scriptId = 's1'
    cam.director.written = ownedHash(cam)
    let list = cameraSummaries(d)
    assert.equal(list.find((c) => c.id === 'camera_1')!.locked, true)
    assert.equal(list.find((c) => c.id === 'cam_follow')!.edited, false)
    cam.transform.position.x += 1
    list = cameraSummaries(d)
    assert.equal(list.find((c) => c.id === 'cam_follow')!.edited, true)
  })
})

describe('cutMoveSummaries', () => {
  test('compiled push-in: clip id, poses from the camera rig, end closer to the subject; static cut: none', () => {
    const d = staged()
    const list = cutMoveSummaries(d, null)
    assert.deepEqual(list.map((m) => m.cutId), ['cut_1', 'cut_2', 'cut_3'])
    const push = summary(list, 'cut_3')
    assert.equal(push.kind, 'push-in')
    assert.deepEqual(push.spec, { to: 'extreme-close' })
    assert.equal(push.status, 'compiled')
    assert.equal(push.clipId, 'cut_3__move')
    assert.equal(push.subject, 'char_zhang')
    assert.ok(push.poses)
    assert.deepEqual([push.poses.start.frame, push.poses.mid.frame, push.poses.end.frame], [200, 219, 239])
    const raw = evaluateCameraPose(node(d, 'cam_cu_zhang'), camClips(d), 200, d.content.timeline.fps)
    const r4 = (v: number) => Math.round(v * 1e4) / 1e4
    assert.deepEqual(push.poses.start.position, { x: r4(raw.position[0]), y: r4(raw.position[1]), z: r4(raw.position[2]) })
    assert.equal(push.poses.start.fov, r4(raw.fov))
    const zhang = node(d, 'char_zhang').transform.position
    assert.ok(dist(push.poses.end.position, zhang) < dist(push.poses.start.position, zhang) - 0.1)

    const follow = summary(list, 'cut_1')
    assert.equal(follow.status, 'compiled')
    assert.equal(follow.subject, 'char_liu')

    assert.deepEqual(summary(list, 'cut_2'), { cutId: 'cut_2', kind: 'static', spec: null, clipId: null, status: 'none', subject: null, poses: null })
  })

  test('trimmed clip -> edited; retimed cut -> out-of-sync', () => {
    const trimmed = staged()
    camClips(trimmed).find((c) => c.id === 'cut_3__move')!.frameEnd -= 10
    assert.equal(summary(cutMoveSummaries(trimmed, null), 'cut_3').status, 'edited')

    const retimed = staged()
    cutOf(retimed, 'cut_3').sourceFrameEnd = 230
    const m = summary(cutMoveSummaries(retimed, null), 'cut_3')
    assert.equal(m.status, 'out-of-sync')
    assert.ok(m.poses)
  })

  test('moving cut without clip -> missing; deleted by Studio -> deleted-in-studio', () => {
    const d = staged()
    d.content.timeline.animation.cameraMotionClips = camClips(d).filter((c) => c.id !== 'cut_3__move')
    const missing = summary(cutMoveSummaries(d, null), 'cut_3')
    assert.equal(missing.status, 'missing')
    assert.equal(missing.clipId, null)
    assert.equal(missing.poses, null)
    assert.equal(missing.subject, 'char_zhang')
    const deleted = summary(cutMoveSummaries(d, null, { deleted: [{ id: 'cut_3__move', by: 'studio' }] }), 'cut_3')
    assert.equal(deleted.status, 'deleted-in-studio')
    assert.equal(summary(cutMoveSummaries(d, null, { deleted: [{ id: 'cut_3__move', by: 'cli' }] }), 'cut_3').status, 'missing')
  })

  test('no active sequence -> []; same document -> deep-equal summaries', () => {
    assert.deepEqual(cutMoveSummaries(fixture(), null), [])
    const d = staged()
    assert.deepEqual(cutMoveSummaries(d, null), cutMoveSummaries(structuredClone(d), null))
    assert.deepEqual(cameraSummaries(d), cameraSummaries(structuredClone(d)))
  })
})
