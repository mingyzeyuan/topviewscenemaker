import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, WaypointPathClip } from '../../../contract/types'
import type { DirectorIssue } from '../issues'
import { validateWaypointPaths, WAYPOINT_SPEED_RATIO_WARN } from '../waypointValidate'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json')

function loadFixture(): DirectorDocument {
  assert.ok(existsSync(FIXTURE), `fixture missing: ${FIXTURE}`)
  return structuredClone(JSON.parse(readFileSync(FIXTURE, 'utf8'))) as DirectorDocument
}

function liuClip(doc: DirectorDocument): WaypointPathClip {
  const clip = doc.content.timeline.animation.waypointPathClips?.[0]
  assert.ok(clip)
  return clip
}

function only(issues: DirectorIssue[], code: string): DirectorIssue[] {
  return issues.filter((i) => i.code === code)
}

function one(doc: DirectorDocument, code: string): DirectorIssue {
  const found = only(validateWaypointPaths(doc), code)
  assert.equal(found.length, 1, `${code}: ${JSON.stringify(validateWaypointPaths(doc))}`)
  return found[0]
}

/** char_liu at the origin walking +X: w1 (4,0) at frame 40 (pass-through unless wait given), w2 (8,0) at w2Frame. */
function straightDoc(w2Frame: number, w1Wait?: number): DirectorDocument {
  const doc = loadFixture()
  doc.content.nodes.find((n) => n.id === 'char_liu')!.transform.position = { x: 0, y: 0, z: 0 }
  const w1 = { id: 'w1', x: 4, z: 0, frame: 40, ...(w1Wait ? { wait: w1Wait } : {}) }
  doc.content.timeline.animation.waypointPathClips = [
    {
      id: 'wpath_liu',
      target: { type: 'character', nodeId: 'char_liu' },
      frameStart: 0,
      frameEnd: w2Frame,
      waypoints: [w1, { id: 'w2', x: 8, z: 0, frame: w2Frame }],
    },
  ]
  return doc
}

/**
 * The shared fixture's only finding: w1 is a pass-through with equal 36-frame legs on both sides but arc lengths
 * ~2.83 m vs ~2.24 m, so the pace jumps ~26% there (D-15 warning; no errors).
 */
function fixtureBaseline(): DirectorIssue[] {
  return validateWaypointPaths(loadFixture())
}

test('fixture: only the D-15 speed-ratio warning at w1; no waypointPathClips gives []', () => {
  const issues = fixtureBaseline()
  assert.equal(issues.length, 1, JSON.stringify(issues))
  const [w1] = issues
  assert.equal(w1.code, 'PATH_LEG_SPEED_RATIO')
  assert.equal(w1.severity, 'warning')
  assert.equal(w1.clipId, 'wpath_liu')
  assert.equal(w1.waypointId, 'w1')
  assert.ok(w1.ratio! > 1.25 && w1.ratio! < 1.27, `ratio ${w1.ratio}`)
  const doc = loadFixture()
  delete doc.content.timeline.animation.waypointPathClips
  assert.deepEqual(validateWaypointPaths(doc), [])
  doc.content.timeline.animation.waypointPathClips = []
  assert.deepEqual(validateWaypointPaths(doc), [])
})

test('missing and non-character targets are errors', () => {
  const ghost = loadFixture()
  liuClip(ghost).target.nodeId = 'ghost'
  const a = one(ghost, 'PATH_TARGET_MISSING')
  assert.equal(a.severity, 'error')
  assert.equal(a.clipId, 'wpath_liu')
  assert.equal(a.nodeId, 'ghost')
  const cam = loadFixture()
  liuClip(cam).target = { type: 'character', nodeId: 'camera_1' }
  const b = one(cam, 'PATH_TARGET_NOT_CHARACTER')
  assert.equal(b.severity, 'error')
  assert.equal(b.nodeId, 'camera_1')
})

test('a second path for the same character is reported on the second clip', () => {
  const doc = loadFixture()
  const second = structuredClone(liuClip(doc))
  second.id = 'wpath_liu_2'
  doc.content.timeline.animation.waypointPathClips!.push(second)
  const issue = one(doc, 'PATH_DUPLICATE_FOR_CHARACTER')
  assert.equal(issue.severity, 'error')
  assert.equal(issue.clipId, 'wpath_liu_2')
  assert.equal(issue.otherClipId, 'wpath_liu')
  assert.equal(issue.nodeId, 'char_liu')
})

test('empty waypoints are an error', () => {
  const doc = loadFixture()
  liuClip(doc).waypoints = []
  const issue = one(doc, 'PATH_EMPTY')
  assert.equal(issue.severity, 'error')
  assert.equal(validateWaypointPaths(doc).length, 1)
})

test('frameEnd must equal the last arrival frame', () => {
  const doc = loadFixture()
  liuClip(doc).frameEnd = 150
  const issue = one(doc, 'PATH_RANGE_MISMATCH')
  assert.equal(issue.severity, 'error')
  assert.ok(issue.detail?.includes('150') && issue.detail.includes('156'), issue.detail)
})

test('waypoint frames must increase past the previous departure', () => {
  const backwards = loadFixture()
  liuClip(backwards).waypoints[1].frame = 40
  const a = one(backwards, 'WAYPOINT_FRAMES_NOT_INCREASING')
  assert.equal(a.severity, 'error')
  assert.equal(a.waypointId, 'w2')

  const early = loadFixture()
  liuClip(early).waypoints[0].frame = 12 // == frameStart
  assert.equal(one(early, 'WAYPOINT_FRAMES_NOT_INCREASING').waypointId, 'w1')

  const overlap = loadFixture()
  liuClip(overlap).waypoints[1].wait = 72 // 84 + 72 >= 156
  assert.equal(one(overlap, 'WAYPOINT_FRAMES_NOT_INCREASING').waypointId, 'w3')
})

test('node facing toward a missing node is a warning', () => {
  const doc = loadFixture()
  liuClip(doc).waypoints[1].facing = { kind: 'node', nodeId: 'ghost' }
  const issue = one(doc, 'WAYPOINT_FACING_TARGET_MISSING')
  assert.equal(issue.severity, 'warning')
  assert.equal(issue.waypointId, 'w2')
  assert.equal(issue.nodeId, 'ghost')
})

test('a waypoint on the previous point is a zero-length leg warning', () => {
  const doc = loadFixture()
  const wps = liuClip(doc).waypoints
  wps[1].x = wps[0].x
  wps[1].z = wps[0].z
  const issue = one(doc, 'WAYPOINT_ZERO_LENGTH_LEG')
  assert.equal(issue.severity, 'warning')
  assert.equal(issue.waypointId, 'w2')
})

test('D-12: character off the ground plane is a warning (tolerance 1e-3)', () => {
  const high = loadFixture()
  high.content.nodes.find((n) => n.id === 'char_liu')!.transform.position.y = 0.3
  const issue = one(high, 'PATH_CHARACTER_OFF_GROUND')
  assert.equal(issue.severity, 'warning')
  assert.equal(issue.nodeId, 'char_liu')

  const near = loadFixture()
  near.content.nodes.find((n) => n.id === 'char_liu')!.transform.position.y = 0.0005
  assert.deepEqual(validateWaypointPaths(near), fixtureBaseline())

  const raised = loadFixture()
  raised.content.environment.display!.groundHeight = 0.3
  raised.content.nodes.find((n) => n.id === 'char_liu')!.transform.position.y = 0.3
  assert.deepEqual(validateWaypointPaths(raised), fixtureBaseline())
})

test('D-15: speed ratio at a pass-through waypoint above the threshold is a warning', () => {
  assert.equal(WAYPOINT_SPEED_RATIO_WARN, 1.25)
  // leg 0: 4 m in 40 frames with a 12-frame ease-in -> v = 4/34; leg 1: 4 m in 50 frames, ease-out -> v = 4/44
  const issue = one(straightDoc(90), 'PATH_LEG_SPEED_RATIO')
  assert.equal(issue.severity, 'warning')
  assert.equal(issue.waypointId, 'w1')
  assert.ok(issue.ratio !== undefined && issue.ratio > WAYPOINT_SPEED_RATIO_WARN, `ratio ${issue.ratio}`)
  assert.ok(Math.abs(issue.ratio! - 44 / 34) < 1e-2, `ratio ${issue.ratio} ~ ${44 / 34}`)
})

test('D-15: ratio below the threshold and stops are never reported', () => {
  // 38/34 ~ 1.12
  assert.deepEqual(validateWaypointPaths(straightDoc(84)), [])
  // same uneven timing but w1 is a stop
  assert.deepEqual(validateWaypointPaths(straightDoc(90, 2)), [])
})

test('facing on a pass-through waypoint is a warning; on a stop or the last waypoint it is fine', () => {
  const pass = loadFixture()
  liuClip(pass).waypoints[0].facing = { kind: 'angle', yaw: 0 }
  const issue = one(pass, 'WAYPOINT_FACING_ON_PASS_THROUGH')
  assert.equal(issue.severity, 'warning')
  assert.equal(issue.waypointId, 'w1')

  const stop = loadFixture()
  liuClip(stop).waypoints[0].facing = { kind: 'angle', yaw: 0 }
  liuClip(stop).waypoints[0].wait = 6
  assert.equal(only(validateWaypointPaths(stop), 'WAYPOINT_FACING_ON_PASS_THROUGH').length, 0)
  // the fixture already has facings on w2 (wait 24) and w3 (last): no issue
  assert.equal(only(fixtureBaseline(), 'WAYPOINT_FACING_ON_PASS_THROUGH').length, 0)
})

test('never throws on malformed data; deterministic', () => {
  const doc = loadFixture()
  const clips = doc.content.timeline.animation.waypointPathClips as unknown as unknown[]
  clips.push(null, { id: 'x' }, { id: 'y', target: { type: 'character', nodeId: 'char_zhang' }, waypoints: 'nope' })
  const a = validateWaypointPaths(doc)
  const b = validateWaypointPaths(doc)
  assert.deepEqual(a, b)
  assert.ok(a.length >= 2)
})
