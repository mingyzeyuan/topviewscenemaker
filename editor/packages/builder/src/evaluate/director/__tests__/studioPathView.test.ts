import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument } from '../../../contract/types'
import { characterColors } from '../colors'
import { pathViews, secondsLabel } from '../studio/pathView'

// Topview Director (D-03, PATH-04): per-character floor polylines in identity colour with waypoint labels.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures')
const load = (name: string): DirectorDocument => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as DirectorDocument

test('secondsLabel: one decimal only when the rounded tenth is non-zero', () => {
  assert.equal(secondsLabel(143 / 24), '6')
  assert.equal(secondsLabel(11.5), '11.5')
  assert.equal(secondsLabel(0), '0')
  assert.equal(secondsLabel(3.54), '3.5')
  assert.equal(secondsLabel(2), '2')
})

test('pathViews: one view per path clip in identity colour, labels with real times', () => {
  const doc = load('director-export-scene.json')
  const views = pathViews(doc, null, { fps: 24 })
  assert.equal(views.length, 1)
  const v = views[0]
  assert.equal(v.clipId, 'phase31_camera__p_liu_walk')
  assert.equal(v.nodeId, 'tietou_liu')
  assert.equal(v.color, characterColors(doc).get('tietou_liu')!.hex)
  assert.equal(v.color, '#1F5FE0')
  assert.deepEqual(
    v.labels.map((l) => [l.waypointId, l.frame, l.text, l.seconds, l.waitSeconds, l.x, l.z]),
    [
      ['start', 0, 'depart 0 s', 0, 0, 2.5, 4],
      ['door', 143, '6 s · wait 2 s', 6, 2, -2.6518, -2.5568],
      ['counter', 276, '11.5 s', 11.5, 0, 1.5, -1.5],
    ],
  )
  for (const label of v.labels) assert.equal(label.clipId, v.clipId)
})

test('pathViews: floor points at y 0.02 through every waypoint, segment legs align', () => {
  const doc = load('director-export-scene.json')
  const v = pathViews(doc, null, { fps: 24 })[0]
  assert.ok(v.points.length > 50, `points ${v.points.length}`)
  for (const p of v.points) assert.equal(p[1], 0.02)
  assert.deepEqual(v.points[0], [2.5, 0.02, 4])
  assert.deepEqual(v.points[v.points.length - 1], [1.5, 0.02, -1.5])
  const near = (x: number, z: number) => v.points.some((p) => Math.hypot(p[0] - x, p[2] - z) < 1e-9)
  assert.ok(near(-2.6518, -2.5568), 'passes through the door waypoint')
  // no repeated point while holding at the door
  for (let i = 1; i < v.points.length; i++) {
    const a = v.points[i - 1]
    const b = v.points[i]
    assert.ok(Math.hypot(a[0] - b[0], a[2] - b[2]) > 0, `point ${i} repeats`)
  }
  assert.equal(v.legs.length, v.points.length - 1)
  assert.equal(v.legs[0], 0)
  assert.equal(v.legs[v.legs.length - 1], 1)
  const doorAt = v.points.findIndex((p) => Math.hypot(p[0] + 2.6518, p[2] + 2.5568) < 1e-9)
  assert.equal(v.legs[doorAt - 1], 0, 'the segment arriving at the door is leg 0')
  assert.equal(v.legs[doorAt], 1, 'the segment leaving the door is leg 1')
})

test('pathViews: stepFrames controls density; characters without a path or a valid plan have no view', () => {
  const doc = load('director-export-scene.json')
  const coarse = pathViews(doc, null, { fps: 24, stepFrames: 12 })[0]
  const fine = pathViews(doc, null, { fps: 24 })[0]
  assert.ok(coarse.points.length < fine.points.length)
  const broken = structuredClone(doc)
  broken.content.timeline.animation.waypointPathClips![0].waypoints[1].frame = 10
  assert.deepEqual(pathViews(broken, null, { fps: 24 }), [])
  const none = structuredClone(doc)
  none.content.timeline.animation.waypointPathClips = []
  assert.deepEqual(pathViews(none, null, { fps: 24 }), [])
})
