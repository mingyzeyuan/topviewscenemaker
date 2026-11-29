import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { DirectorDocument } from '../../../contract/types'
import { activeCutSequence } from '../cuts'
import { applyDirectorEdits } from '../edits'
import { moveBars, trimMoveClip } from '../studio/moveBars'
import { cameraLaneRanges, timelineLayout, uncoveredSpans } from '../studio/layout'

// Topview Director (D-02): switcher timeline layout. Frame <-> x mapping, camera lanes with used ranges (unused
// cameras too) and uncovered timeline spans.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

test('timelineLayout: frameToX(xToFrame(x)) within half a frame; zoom 2 doubles pxPerFrame; xToFrame clamps', () => {
  const o = { first: 0, last: 359, widthPx: 1224, zoom: 1, insetPx: 12 }
  const l = timelineLayout(o)
  assert.equal(l.pxPerFrame, 1200 / 360)
  assert.equal(l.frameToX(0), 12)
  for (let x = 12; x <= 12 + 359 * l.pxPerFrame; x += 0.73) {
    assert.ok(Math.abs(l.frameToX(l.xToFrame(x)) - x) <= l.pxPerFrame / 2 + 1e-9, `x=${x}`)
  }
  assert.equal(timelineLayout({ ...o, zoom: 2 }).pxPerFrame, 2 * l.pxPerFrame)
  assert.equal(l.xToFrame(-100), 0)
  assert.equal(l.xToFrame(99999), 359)
  assert.equal(l.xToFrame(l.frameToX(144)), 144)
  const shifted = timelineLayout({ ...o, first: 24, last: 47 })
  assert.equal(shifted.xToFrame(shifted.frameToX(30)), 30)
})

test('cameraLaneRanges: every camera in node order, unused ones with []', () => {
  const lanes = cameraLaneRanges(fixture())
  assert.deepEqual(lanes.map((l) => l.cameraId), ['cam-main', 'cam_master', 'cam_cu_zhang', 'cam_follow', 'cam_ots'])
  assert.deepEqual(lanes[0], { cameraId: 'cam-main', name: '主相机', ranges: [] })
  assert.deepEqual(lanes[3].ranges, [{ cutId: 'phase31_camera__c_c1', start: 0, end: 143 }])
  assert.deepEqual(lanes[1].ranges, [{ cutId: 'phase31_camera__c_c2', start: 144, end: 275 }])
})

test('cameraLaneRanges: a camera used twice lists both ranges in cut order', () => {
  const doc = fixture()
  const seq = activeCutSequence(doc)!
  seq.clips[2].cameraNodeId = 'cam_master'
  const master = cameraLaneRanges(doc).find((l) => l.cameraId === 'cam_master')!
  assert.deepEqual(master.ranges.map((r) => r.cutId), ['phase31_camera__c_c2', 'phase31_camera__c_c3'])
})

test('uncoveredSpans: [] on the fixture; with one cut left, the rest of the timeline', () => {
  assert.deepEqual(uncoveredSpans(fixture()), [])
  const doc = fixture()
  const seq = activeCutSequence(doc)!
  seq.clips = [seq.clips[1]]
  assert.deepEqual(uncoveredSpans(doc), [{ start: 0, end: 143 }, { start: 276, end: 359 }])
  seq.clips = []
  assert.deepEqual(uncoveredSpans(doc), [{ start: 0, end: 359 }])
  doc.content.editorial = undefined
  assert.deepEqual(uncoveredSpans(doc), [{ start: 0, end: 359 }])
})

// ---------------------------------------------------------------- D-17 move bars on the camera lanes (05-26)

/** The export fixture after one move sync: c1 follow on cam_follow 0..143 with its D-18 hold 144..359; c4 push-in. */
function synced(): DirectorDocument {
  const r = applyDirectorEdits(fixture(), null, [{ op: 'move-sync' }])
  assert.ok(r.ok, JSON.stringify(r))
  return r.document
}

const C1 = 'phase31_camera__c_c1__move'
const camClip = (doc: DirectorDocument, id: string) =>
  doc.content.timeline.animation.cameraMotionClips.find((c) => c.id === id)

describe('D-17 move bars', () => {
  test('moveBars: only director move clips of that camera, with the cut range and the hold range', () => {
    const doc = synced()
    assert.deepEqual(moveBars(doc, 'cam_follow'), [{
      clipId: C1,
      cutId: 'phase31_camera__c_c1',
      start: 0,
      end: 143,
      cutStart: 0,
      cutEnd: 143,
      hold: { start: 144, end: 359 },
    }])
    assert.deepEqual(moveBars(doc, 'cam_cu_zhang').map((b) => [b.clipId, b.start, b.end, b.hold]), [
      ['phase31_camera__c_c4__move', 300, 359, null],
    ])
    assert.deepEqual(moveBars(doc, 'cam_master'), [])
    // an upstream camera clip on the same camera is not a bar
    const upstream = structuredClone(camClip(doc, C1)!) as unknown as Record<string, unknown>
    delete upstream.director
    upstream.id = 'scene_clip'
    ;(upstream.motion as Record<string, unknown>).presetId = 'orbit'
    doc.content.timeline.animation.cameraMotionClips.push(upstream as never)
    assert.deepEqual(moveBars(doc, 'cam_follow').map((b) => b.clipId), [C1])
  })

  test('trimMoveClip: end / start edges move one frame range, clamped inside the cut and to 2 frames', () => {
    const doc = synced()
    const before = JSON.stringify(doc)
    const curves = JSON.stringify(camClip(doc, C1)!.motion.curves)
    const end = trimMoveClip(doc, C1, 'end', 100)!
    assert.deepEqual([camClip(end, C1)!.frameStart, camClip(end, C1)!.frameEnd], [0, 100])
    assert.equal(JSON.stringify(camClip(end, C1)!.motion.curves), curves)
    assert.equal(JSON.stringify(doc), before, 'input not mutated')
    assert.equal(trimMoveClip(doc, C1, 'end', 500), null, 'beyond the cut end clamps to 143 = unchanged')
    assert.equal(camClip(trimMoveClip(doc, C1, 'end', -20)!, C1)!.frameEnd, 1, 'at least 2 frames')
    const start = trimMoveClip(doc, C1, 'start', 30.4)!
    assert.deepEqual([camClip(start, C1)!.frameStart, camClip(start, C1)!.frameEnd], [30, 143])
    assert.equal(camClip(trimMoveClip(doc, C1, 'start', 999)!, C1)!.frameStart, 142)
    assert.equal(trimMoveClip(doc, C1, 'start', -50), null, 'before the cut start clamps to 0 = unchanged')
    assert.equal(trimMoveClip(doc, 'nope', 'end', 10), null)
    assert.equal(trimMoveClip(doc, 'phase31_camera__c_c1__hold', 'end', 200), null, 'holds are not trimmable')
  })

  test('after a trim, move-sync keeps the clip as edited and the hold starts at the new end + 1', () => {
    const trimmed = trimMoveClip(synced(), C1, 'end', 100)!
    const r = applyDirectorEdits(trimmed, null, [{ op: 'move-sync' }])
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual([camClip(r.document, C1)!.frameStart, camClip(r.document, C1)!.frameEnd], [0, 100])
    assert.deepEqual(r.skipped?.find((s) => s.id === C1), { kind: 'move', id: C1, reason: 'edited-outside-script' })
    assert.deepEqual(moveBars(r.document, 'cam_follow')[0].hold, { start: 101, end: 359 })
  })
})
