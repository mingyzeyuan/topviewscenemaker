import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, WaypointPathClip } from '../../../contract/types'
import { pruneDirectorReferences } from '../references'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json')

function loadFixture(): DirectorDocument {
  assert.ok(existsSync(FIXTURE), `fixture missing: ${FIXTURE}`)
  return structuredClone(JSON.parse(readFileSync(FIXTURE, 'utf8'))) as DirectorDocument
}

function anim(doc: DirectorDocument) {
  return doc.content.timeline.animation
}

function path(doc: DirectorDocument, id: string): WaypointPathClip {
  const clip = anim(doc).waypointPathClips?.find((c) => c.id === id)
  assert.ok(clip, `missing path ${id}`)
  return clip
}

test('deleting char_zhang drops its segments and clears addressee + facing references', () => {
  const doc = loadFixture()
  const before = loadFixture()
  assert.equal(pruneDirectorReferences(doc, new Set(['char_zhang'])), true)
  const script = anim(doc).scriptClips ?? []
  assert.deepEqual(script.map((c) => c.id), ['script_liu_walk', 'script_liu_line'])
  const line = script.find((c) => c.id === 'script_liu_line')
  assert.ok(line)
  assert.equal('addressee' in line, false)
  assert.equal(line.tone, '愤怒')
  const wpath = path(doc, 'wpath_liu')
  const [w1, w2, w3] = wpath.waypoints
  assert.equal('facing' in w2, false)
  assert.equal('facing' in w3, false)
  assert.equal(w2.wait, 24)
  // Everything else on the path is untouched.
  const expected = structuredClone(path(before, 'wpath_liu'))
  delete expected.waypoints[1].facing
  delete expected.waypoints[2].facing
  assert.deepEqual(wpath, expected)
  assert.deepEqual(w1, expected.waypoints[0])
  // Nodes and other arrays are not this function's job.
  assert.deepEqual(doc.content.nodes, before.content.nodes)
})

test('deleting char_liu drops its path and its segments, clears the other addressee', () => {
  const doc = loadFixture()
  assert.equal(pruneDirectorReferences(doc, new Set(['char_liu'])), true)
  assert.deepEqual(anim(doc).waypointPathClips, [])
  const script = anim(doc).scriptClips ?? []
  assert.deepEqual(script.map((c) => c.id), ['script_zhang_wipe', 'script_zhang_line'])
  const line = script.find((c) => c.id === 'script_zhang_line')
  assert.ok(line)
  assert.equal('addressee' in line, false)
})

test('node startFacing is removed with its target; angle facings stay', () => {
  const doc = loadFixture()
  const wpath = path(doc, 'wpath_liu')
  wpath.startFacing = { kind: 'node', nodeId: 'char_zhang' }
  wpath.waypoints[0].facing = { kind: 'angle', yaw: 45 }
  assert.equal(pruneDirectorReferences(doc, new Set(['char_zhang'])), true)
  assert.equal('startFacing' in wpath, false)
  assert.deepEqual(wpath.waypoints[0].facing, { kind: 'angle', yaw: 45 })

  const angled = loadFixture()
  path(angled, 'wpath_liu').startFacing = { kind: 'angle', yaw: 90 }
  pruneDirectorReferences(angled, new Set(['char_zhang']))
  assert.deepEqual(path(angled, 'wpath_liu').startFacing, { kind: 'angle', yaw: 90 })
})

test('deleting an unreferenced node changes nothing', () => {
  const doc = loadFixture()
  const script = anim(doc).scriptClips
  const paths = anim(doc).waypointPathClips
  assert.equal(pruneDirectorReferences(doc, new Set(['camera_1'])), false)
  assert.deepEqual(doc, loadFixture())
  // Arrays are not reassigned when nothing is dropped.
  assert.equal(anim(doc).scriptClips, script)
  assert.equal(anim(doc).waypointPathClips, paths)
})

test('document without director arrays is left alone', () => {
  const doc = loadFixture()
  delete anim(doc).scriptClips
  delete anim(doc).waypointPathClips
  const before = structuredClone(doc)
  assert.equal(pruneDirectorReferences(doc, new Set(['char_liu', 'char_zhang'])), false)
  assert.deepEqual(doc, before)
  assert.equal('scriptClips' in anim(doc), false)
  assert.equal('waypointPathClips' in anim(doc), false)
})

// ---- camera moves (03.1-06) ----

function moveClip(id: string, camera: string, subject?: string): Record<string, unknown> {
  return {
    id,
    target: { type: 'node', nodeId: camera },
    frameStart: 0,
    frameEnd: 23,
    ...(subject === undefined
      ? {}
      : { director: { cutId: id.replace(/__move$/, ''), sequenceId: 'seq_a', move: 'follow', subject, inputs: 'h', written: 'w' } }),
  }
}

/** fixture + two cameras, compiled move clips, two cut sequences and framing records */
function moveFixture(): DirectorDocument {
  const doc = loadFixture()
  const cam = doc.content.nodes.find((n) => n.id === 'camera_1')
  assert.ok(cam)
  const cam2 = { ...structuredClone(cam), id: 'camera_2', name: 'camera_2' }
  doc.content.nodes.push(cam2)
  ;(cam as unknown as Record<string, unknown>).director = {
    framing: { request: { subjects: ['char_liu'], size: 'MS', at: 0 }, solved: { frame: 0, distance: 2, focalLength: 35 } },
  }
  ;(cam2 as unknown as Record<string, unknown>).director = {
    scriptId: 'scene_a',
    written: 'x',
    framing: { request: { subjects: ['char_zhang'], size: 'MCU', over: 'char_liu', at: 0 }, solved: { frame: 0, distance: 1.5, focalLength: 50 } },
  }
  anim(doc).cameraMotionClips = [
    moveClip('cut_follow__move', 'camera_1', 'char_liu'),
    moveClip('cut_zhang__move', 'camera_2', 'char_zhang'),
    moveClip('upstream_orbit', 'camera_1'),
  ] as never
  doc.content.editorial = {
    version: 1,
    activeSequenceId: 'seq_a',
    sequences: [
      {
        id: 'seq_a',
        clips: [
          { id: 'cut_follow', cameraNodeId: 'camera_1', sourceFrameStart: 0, sourceFrameEnd: 23, director: { shot: { size: 'MS', move: 'follow' }, move: { subject: 'char_liu', lag: 0.25 } } },
          { id: 'cut_pan', cameraNodeId: 'camera_2', sourceFrameStart: 24, sourceFrameEnd: 47, director: { shot: { size: 'MS', move: 'pan' }, move: { subject: 'char_zhang', aim: 'char_liu' } } },
        ],
      },
      {
        id: 'seq_b',
        clips: [
          { id: 'cut_b', cameraNodeId: 'camera_1', sourceFrameStart: 0, sourceFrameEnd: 47, director: { shot: { size: 'WS', move: 'pan' }, move: { aim: { x: 1, y: 1.5, z: 0 }, subject: 'char_liu' } } },
        ],
      },
    ],
  } as never
  return doc
}

type CutMove = { subject?: string; aim?: unknown; lag?: number }
function cutOf(doc: DirectorDocument, id: string): { director: { shot: Record<string, unknown>; move: CutMove } } {
  for (const s of doc.content.editorial?.sequences ?? []) {
    const cut = s.clips.find((c) => c.id === id)
    if (cut) return cut as never
  }
  throw new Error(`missing cut ${id}`)
}
const directorOf = (doc: DirectorDocument, id: string) =>
  (doc.content.nodes.find((n) => n.id === id) as unknown as { director?: Record<string, unknown> }).director

test('move: deleting char_liu drops its compiled move clips and keeps upstream and other director clips', () => {
  const doc = moveFixture()
  assert.equal(pruneDirectorReferences(doc, new Set(['char_liu'])), true)
  assert.deepEqual(anim(doc).cameraMotionClips.map((c) => c.id), ['cut_zhang__move', 'upstream_orbit'])
})

test('move: cut move subject and node aim are cleared in every sequence; point aim, other fields and shot.move stay', () => {
  const doc = moveFixture()
  pruneDirectorReferences(doc, new Set(['char_liu']))
  assert.deepEqual(cutOf(doc, 'cut_follow').director.move, { lag: 0.25 })
  assert.equal(cutOf(doc, 'cut_follow').director.shot.move, 'follow')
  assert.deepEqual(cutOf(doc, 'cut_pan').director.move, { subject: 'char_zhang' })
  assert.deepEqual(cutOf(doc, 'cut_b').director.move, { aim: { x: 1, y: 1.5, z: 0 } })
  assert.equal(cutOf(doc, 'cut_b').director.shot.move, 'pan')
})

test('move: framing records naming the deleted node in subjects or over are dropped, other director fields stay', () => {
  const doc = moveFixture()
  pruneDirectorReferences(doc, new Set(['char_liu']))
  // camera_1 held only the framing record
  assert.equal(directorOf(doc, 'camera_1'), undefined)
  // camera_2 is framed on char_zhang over char_liu's shoulder
  assert.deepEqual(directorOf(doc, 'camera_2'), { scriptId: 'scene_a', written: 'x' })

  const other = moveFixture()
  pruneDirectorReferences(other, new Set(['char_zhang']))
  assert.ok(directorOf(other, 'camera_1')?.framing)
  assert.deepEqual(directorOf(other, 'camera_2'), { scriptId: 'scene_a', written: 'x' })
  assert.deepEqual(anim(other).cameraMotionClips.map((c) => c.id), ['cut_follow__move', 'upstream_orbit'])
})

test('move: an unrelated delete changes nothing; documents without editorial or move clips are left alone', () => {
  const doc = moveFixture()
  const clips = anim(doc).cameraMotionClips
  assert.equal(pruneDirectorReferences(doc, new Set(['camera_9'])), false)
  assert.deepEqual(doc, moveFixture())
  assert.equal(anim(doc).cameraMotionClips, clips)

  const bare = moveFixture()
  delete bare.content.editorial
  anim(bare).cameraMotionClips = []
  delete anim(bare).scriptClips
  delete anim(bare).waypointPathClips
  for (const n of bare.content.nodes) delete (n as unknown as Record<string, unknown>).director
  const before = structuredClone(bare)
  assert.equal(pruneDirectorReferences(bare, new Set(['char_liu'])), false)
  assert.deepEqual(bare, before)
  assert.equal('editorial' in bare.content, false)
})
