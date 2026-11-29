import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, WaypointPathClip } from '../../../contract/types'
import { applyDirectorEdits } from '../edits'
import { stableStringify } from '../sceneScript'
import {
  addWaitSeconds,
  appendWaypoint,
  deleteWaypoint,
  hitPolyline,
  insertWaypoint,
  moveWaypoint,
  placeStart,
  retimeWaypoint,
  setDeparture,
  setWaypointFacing,
  setWaypointWait,
  storedToSpec,
} from '../studio/pathEdits'

// Topview Director (D-03, PATH-05, Pitfall 3): every viewport / lane waypoint gesture is one `path` (or
// `path-clear`) edit with explicit waypoint ids and preserved facings, so the CLI reads back the same waypoints.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures')
const SCENES = ['director-export-scene.json', 'director-export-set-scene.json', 'director-lint-scene.json', 'director-scene.json']

const load = (name: string): DirectorDocument => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as DirectorDocument
const paths = (doc: DirectorDocument): WaypointPathClip[] => doc.content.timeline.animation.waypointPathClips ?? []
const LIU = 'phase31_camera__p_liu_walk'

function exportDoc() {
  const doc = load('director-export-scene.json')
  return { doc, clip: paths(doc).find((c) => c.id === LIU)! }
}

function applyOk(doc: DirectorDocument, edit: unknown): DirectorDocument {
  const r = applyDirectorEdits(doc, null, [edit])
  assert.equal(r.ok, true, r.ok ? '' : `${r.code}: ${r.message}`)
  return (r as { document: DirectorDocument }).document
}

const pathOf = (doc: DirectorDocument, id = LIU) => paths(doc).find((c) => c.id === id)!
const ids = (clip: WaypointPathClip) => clip.waypoints.map((w) => w.id)
const frames = (clip: WaypointPathClip) => clip.waypoints.map((w) => w.frame)

test('storedToSpec: applying it is a no-op for every waypoint path in the fixtures (byte-equal canonical JSON)', () => {
  let checked = 0
  for (const name of SCENES) {
    const doc = load(name)
    // any apply ends with the camera move sync; the export fixtures carry an older move-clip hash, so the
    // reference is an empty apply (same sync) and the path clip itself must equal the stored one
    const synced = applyDirectorEdits(doc, null, [])
    assert.equal(synced.ok, true)
    for (const clip of paths(doc)) {
      const out = applyOk(doc, storedToSpec(clip))
      assert.equal(stableStringify(pathOf(out, clip.id)), stableStringify(clip), `${name} ${clip.id}`)
      assert.equal(stableStringify(out), stableStringify((synced as { document: DirectorDocument }).document), `${name} ${clip.id} document`)
      checked++
    }
  }
  assert.ok(checked >= 4, `checked ${checked} paths`)
})

test('storedToSpec: explicit ids, frame times and converted facings', () => {
  const { clip } = exportDoc()
  assert.deepEqual(storedToSpec(clip), {
    op: 'path',
    id: LIU,
    character: { node: 'tietou_liu' },
    start: '0f',
    waypoints: [
      { id: 'door', x: -2.6518, z: -2.5568, at: '143f', wait: '48f' },
      { id: 'counter', x: 1.5, z: -1.5, at: '276f', facing: { node: 'zhanggui' } },
    ],
  })
  const angled: WaypointPathClip = {
    ...clip,
    startFacing: { kind: 'angle', yaw: 90 },
    waypoints: [{ id: 'a', x: 1, z: 2, frame: 10, facing: { kind: 'angle', yaw: -45 } }],
  }
  const spec = storedToSpec(angled)
  assert.deepEqual(spec.startFacing, { yaw: 90 })
  assert.deepEqual(spec.waypoints[0].facing, { yaw: -45 })
})

test('moveWaypoint: position changes, ids, times, wait and facing stay', () => {
  const { doc, clip } = exportDoc()
  const out = pathOf(applyOk(doc, moveWaypoint(clip, 'door', -2, -3)))
  assert.deepEqual(ids(out), ['door', 'counter'])
  assert.deepEqual(frames(out), [143, 276])
  assert.equal(out.waypoints[0].x, -2)
  assert.equal(out.waypoints[0].z, -3)
  assert.equal(out.waypoints[0].wait, 48)
  assert.deepEqual(out.waypoints[1].facing, { kind: 'node', nodeId: 'zhanggui' })
  assert.deepEqual((out as { director?: unknown }).director, (clip as { director?: unknown }).director, 'the scene-script tag is kept (D-14 then sees the edit)')
})

test('insertWaypoint: keeps every id, new id unused, arrival frames strictly increase', () => {
  const { doc, clip } = exportDoc()
  // between door (departs 191) and counter (arrives 276)
  const edit = insertWaypoint(clip, 0, 0, -2.5, doc, 24)
  assert.ok(edit)
  const out = pathOf(applyOk(doc, edit))
  assert.deepEqual(ids(out), ['door', 'w1', 'counter'])
  const f = frames(out)
  assert.ok(f[1] > 143 + 48 && f[1] < 276, `inserted arrival ${f[1]}`)
  assert.equal(f[0], 143)
  assert.equal(f[2], 276)
  assert.deepEqual(out.waypoints[2].facing, { kind: 'node', nodeId: 'zhanggui' })
  assert.equal(out.waypoints[0].wait, 48)

  // before the first waypoint (from the start position)
  const first = pathOf(applyOk(doc, insertWaypoint(clip, -1, 0, 1, doc, 24)!))
  assert.deepEqual(ids(first), ['w1', 'door', 'counter'])
  assert.ok(first.waypoints[0].frame > 0 && first.waypoints[0].frame < 143)

  // the id skips ids in use
  const taken = { ...clip, waypoints: clip.waypoints.map((w, i) => ({ ...w, id: `w${i + 1}` })) }
  const e2 = insertWaypoint(taken, 0, 0, -2.5, doc, 24)!
  assert.deepEqual(e2.waypoints.map((w) => w.id), ['w1', 'w3', 'w2'])

  // after the last waypoint: walking speed (at omitted)
  const tail = insertWaypoint(clip, 1, 3, -1.5, doc, 24)!
  assert.equal(tail.waypoints[2].at, undefined)
  const t = pathOf(applyOk(doc, tail))
  assert.equal(t.waypoints[2].frame, 276 + Math.round((1.5 / 1.4) * 24))
})

test('insertWaypoint: null when the leg has no free frame', () => {
  const { doc, clip } = exportDoc()
  const tight: WaypointPathClip = {
    ...clip,
    frameEnd: 192,
    waypoints: [{ ...clip.waypoints[0] }, { ...clip.waypoints[1], frame: 192 }],
  }
  assert.equal(insertWaypoint(tight, 0, 0, -2, doc, 24), null)
})

test('retimeWaypoint: clamps between the previous departure + 1 and the next arrival - 1', () => {
  const { doc, clip } = exportDoc()
  assert.equal(retimeWaypoint(clip, 'door', 100).waypoints[0].at, '100f')
  assert.equal(retimeWaypoint(clip, 'door', -20).waypoints[0].at, '1f')
  // door waits 48: its departure must stay before counter's arrival (276)
  assert.equal(retimeWaypoint(clip, 'door', 400).waypoints[0].at, '227f')
  assert.equal(retimeWaypoint(clip, 'counter', 10).waypoints[1].at, '192f')
  assert.equal(retimeWaypoint(clip, 'counter', 300.4).waypoints[1].at, '300f')
  const out = pathOf(applyOk(doc, retimeWaypoint(clip, 'door', 400)))
  assert.deepEqual(frames(out), [227, 276])
  assert.deepEqual(out.waypoints[1].facing, { kind: 'node', nodeId: 'zhanggui' })
})

test('setWaypointWait: >= 0, clamped so the next arrival stays later; 0 removes the wait', () => {
  const { doc, clip } = exportDoc()
  assert.equal(setWaypointWait(clip, 'door', 24).waypoints[0].wait, '24f')
  assert.equal(setWaypointWait(clip, 'door', -5).waypoints[0].wait, undefined)
  assert.equal(setWaypointWait(clip, 'door', 999).waypoints[0].wait, '132f')
  const out = pathOf(applyOk(doc, setWaypointWait(clip, 'door', 0)))
  assert.equal(out.waypoints[0].wait, undefined)
  assert.deepEqual(frames(out), [143, 276])
  assert.deepEqual(out.waypoints[1].facing, { kind: 'node', nodeId: 'zhanggui' })
})

test('deleteWaypoint: the others keep ids and times; the last one clears the path', () => {
  const { doc, clip } = exportDoc()
  const out = pathOf(applyOk(doc, deleteWaypoint(clip, 'door')))
  assert.deepEqual(ids(out), ['counter'])
  assert.deepEqual(frames(out), [276])
  assert.deepEqual(out.waypoints[0].facing, { kind: 'node', nodeId: 'zhanggui' })
  const single = { ...clip, waypoints: [clip.waypoints[1]] }
  assert.deepEqual(deleteWaypoint(single, 'counter'), { op: 'path-clear', character: { node: 'tietou_liu' } })
  assert.equal(paths(applyOk(doc, deleteWaypoint(single, 'counter'))).length, 0)
})

test('appendWaypoint: walking speed; a new path for a character without one', () => {
  const { doc, clip } = exportDoc()
  const edit = appendWaypoint(clip, 'tietou_liu', 3, -1.5)
  assert.equal(edit.waypoints[2].at, undefined)
  const out = pathOf(applyOk(doc, edit))
  assert.deepEqual(ids(out), ['door', 'counter', 'w1'])
  const fresh = appendWaypoint(null, 'zhanggui', 2.5, 0)
  assert.deepEqual(fresh, { op: 'path', character: { node: 'zhanggui' }, waypoints: [{ id: 'w1', x: 2.5, z: 0 }] })
  const made = paths(applyOk(doc, fresh)).find((c) => c.target.nodeId === 'zhanggui')!
  assert.equal(made.id, 'wpath_zhanggui')
  assert.equal(made.waypoints[0].frame, Math.round((1.5 / 1.4) * 24))
})

test('hitPolyline: within 8 px -> segment and t; farther -> null', () => {
  const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]
  assert.deepEqual(hitPolyline(pts, { x: 50, y: 5 }), { segment: 0, t: 0.5 })
  const h = hitPolyline(pts, { x: 104, y: 25 })!
  assert.equal(h.segment, 1)
  assert.equal(h.t, 0.25)
  assert.equal(hitPolyline(pts, { x: 50, y: 9 }), null)
  assert.equal(hitPolyline(pts, { x: 50, y: 9 }, 10)?.segment, 0)
  assert.equal(hitPolyline([{ x: 0, y: 0 }], { x: 0, y: 0 }), null)
  // degenerate segment is skipped, the next one hits
  assert.equal(hitPolyline([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 50 }], { x: 2, y: 20 })?.segment, 1)
})

test('setWaypointFacing sets a node or angle facing and removes it, keeping the other waypoints', () => {
  const { doc, clip } = exportDoc()
  const pathOf = (d: DirectorDocument) => paths(d).find((c) => c.id === LIU)!
  const toNode = pathOf(applyOk(doc, setWaypointFacing(clip, 'door', { kind: 'node', nodeId: 'zhanggui' })))
  assert.deepEqual(toNode.waypoints[0].facing, { kind: 'node', nodeId: 'zhanggui' })
  assert.deepEqual(toNode.waypoints[1], clip.waypoints[1])
  const angle = pathOf(applyOk(doc, setWaypointFacing(clip, 'door', { kind: 'angle', yaw: 90 })))
  assert.deepEqual(angle.waypoints[0].facing, { kind: 'angle', yaw: 90 })
  const cleared = pathOf(applyOk(doc, setWaypointFacing(clip, 'counter', null)))
  assert.equal(cleared.waypoints[1].facing, undefined)
  assert.equal(cleared.waypoints[1].frame, clip.waypoints[1].frame)
})

test('setDeparture (D-13): arrivals stay; clamped to [bounds.first, first arrival - 1]; re-applies byte-identically', () => {
  const { doc, clip } = exportDoc()
  const later = setDeparture(clip, 60, { first: 0 })
  assert.equal(later.start, '60f')
  assert.deepEqual(later.waypoints, storedToSpec(clip).waypoints, 'every waypoint (ids, times, waits, facings) kept')
  const out = pathOf(applyOk(doc, later))
  assert.equal(out.frameStart, 60)
  assert.deepEqual(frames(out), [143, 276])
  assert.equal(out.waypoints[0].wait, 48)
  assert.equal(setDeparture(clip, 143, { first: 0 }).start, '142f', 'at the first arrival -> one frame before')
  assert.equal(setDeparture(clip, 400, { first: 0 }).start, '142f')
  assert.equal(setDeparture(clip, -10, { first: 0 }).start, '0f', 'before the timeline start -> bounds.first')
  assert.equal(setDeparture(clip, 59.6, { first: 0 }).start, '60f')
  // idempotent: the written clip reads back as the same edit, and applying it again changes nothing
  const doc1 = applyOk(doc, later)
  assert.deepEqual(storedToSpec(pathOf(doc1)), later)
  assert.equal(stableStringify(applyOk(doc1, setDeparture(pathOf(doc1), 60, { first: 0 }))), stableStringify(doc1))
})

test('addWaitSeconds (D-14): + seconds * fps frames, clamped like setWaypointWait', () => {
  const { doc, clip } = exportDoc()
  assert.equal(addWaitSeconds(clip, 'counter', 1, 24).waypoints[1].wait, '24f', 'no wait + 1 s at 24 fps')
  assert.equal(addWaitSeconds(clip, 'door', 1, 24).waypoints[0].wait, '72f', '48 + 24')
  assert.equal(addWaitSeconds(clip, 'door', 1, 30).waypoints[0].wait, '78f')
  // door arrives at 143, counter at 276: the wait stops at 132 frames, exactly as setWaypointWait clamps it
  assert.deepEqual(addWaitSeconds(clip, 'door', 10, 24), setWaypointWait(clip, 'door', 48 + 240))
  assert.equal(addWaitSeconds(clip, 'door', 10, 24).waypoints[0].wait, '132f')
  const out = pathOf(applyOk(doc, addWaitSeconds(clip, 'counter', 1, 24)))
  assert.equal(out.waypoints[1].wait, 24)
  assert.deepEqual(frames(out), [143, 276])
  assert.deepEqual(out.waypoints[1].facing, { kind: 'node', nodeId: 'zhanggui' })
})

test('placeStart (D-13): x / z set on the character, y and rotation kept, input untouched; not a character -> null', () => {
  const { doc } = exportDoc()
  const before = stableStringify(doc)
  const node = (d: DirectorDocument, id: string) => d.content.nodes.find((n) => n.id === id)!
  const staged = placeStart(doc, 'tietou_liu', 1.25, -0.5)!
  assert.ok(staged)
  assert.equal(stableStringify(doc), before, 'the input document is not mutated')
  const moved = node(staged, 'tietou_liu').transform
  const orig = node(doc, 'tietou_liu').transform
  assert.deepEqual(moved.position, { x: 1.25, y: orig.position.y, z: -0.5 })
  assert.deepEqual(moved.rotation, orig.rotation)
  assert.deepEqual(moved.scale, orig.scale)
  assert.equal(placeStart(doc, 'nobody', 0, 0), null)
  assert.equal(placeStart(doc, 'cam_master', 0, 0), null, 'a camera is not a path start')
})
