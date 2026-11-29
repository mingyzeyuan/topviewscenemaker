import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { DirectorDocument, DraftNode, EditorialData, ScriptClip, WaypointPathClip } from '../../../contract/types'
import { materializeEditorial, moveEditClip, pruneMissingCameraClips, updateEditClip } from '../../editSequenceOps'
import type { DirectorCut } from '../cuts'
import { DEFAULT_WALK_SPEED, applyDirectorEdits } from '../edits'
import type { EditFailure, EditResult, EditSuccess, ResolvedItem } from '../edits'
import type { DirectorIssue } from '../issues'
import { isPickLocked, lockTargetIds } from '../studio/lock'
import { createTargetContext, resolveTarget } from '../targets'
import { buildWaypointPlan } from '../waypointPath'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json',
)

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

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

function issueCodes(r: EditFailure): string[] {
  return ((r.details as { issues: DirectorIssue[] }).issues ?? []).map((i) => i.code)
}

const anim = (d: DirectorDocument) => d.content.timeline.animation
const paths = (d: DirectorDocument): WaypointPathClip[] => anim(d).waypointPathClips ?? []
const lines = (d: DirectorDocument): ScriptClip[] => anim(d).scriptClips ?? []
const pathFor = (d: DirectorDocument, nodeId: string) => paths(d).find((c) => c.target.nodeId === nodeId)
const r4 = (x: number) => Math.round(x * 1e4) / 1e4

function item<K extends ResolvedItem['kind']>(r: EditSuccess, kind: K, i = 0): Extract<ResolvedItem, { kind: K }> {
  const hit = r.resolved.filter((x) => x.kind === kind)[i]
  assert.ok(hit, `no resolved ${kind} #${i} in ${JSON.stringify(r.resolved)}`)
  return hit as Extract<ResolvedItem, { kind: K }>
}

const LIU_WAYPOINTS = [
  { x: -1, z: 2, at: 2 },
  { x: 1, z: 1, at: 3.5, wait: 1, facing: '掌柜' },
  { x: 2, z: 0, at: 6.5, facing: '掌柜' },
]

// ---------------------------------------------------------------- timeline

test('DEFAULT_WALK_SPEED is 1.4 m/s (D-16)', () => {
  assert.equal(DEFAULT_WALK_SPEED, 1.4)
})

test('timeline duration in seconds or frames sets only frameEnd', () => {
  const doc = fixture()
  doc.content.timeline.frameEnd = 300
  const input = JSON.stringify(doc)
  for (const duration of [10, '10', '240f']) {
    const r = ok(applyDirectorEdits(doc, null, [{ op: 'timeline', duration }]))
    assert.equal(r.document.content.timeline.frameEnd, 239)
    assert.equal(r.document.content.timeline.frameStart, 0)
    const expected = fixture()
    assert.deepEqual(r.document, expected)
    assert.deepEqual(item(r, 'timeline'), {
      kind: 'timeline',
      start: { seconds: 0, frame: 0 },
      end: { seconds: 9.9583, frame: 239 },
      frames: 240,
    })
  }
  assert.equal(JSON.stringify(doc), input, 'input document is not mutated')
})

test('timeline shrink below a script clip is a new structural error', () => {
  const r = fail(applyDirectorEdits(fixture(), null, [{ op: 'timeline', duration: 5 }]), 'DIRECTOR_STRUCTURE_INVALID')
  assert.ok(issueCodes(r).includes('SCRIPT_OUT_OF_RANGE'), JSON.stringify(r.details))
  fail(applyDirectorEdits(fixture(), null, [{ op: 'timeline', duration: 0 }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(fixture(), null, [{ op: 'timeline', duration: -1 }]), 'DIRECTOR_EDIT_INVALID')
})

test('unknown op or field is DIRECTOR_EDIT_INVALID naming it, with the edit index', () => {
  let r = fail(applyDirectorEdits(fixture(), null, [{ op: 'teleport' }]), 'DIRECTOR_EDIT_INVALID')
  assert.match(r.message, /teleport/)
  assert.equal((r.details as { index: number }).index, 0)
  r = fail(
    applyDirectorEdits(fixture(), null, [{ op: 'timeline', duration: 10 }, { op: 'timeline', duration: 10, fps: 30 }]),
    'DIRECTOR_EDIT_INVALID',
  )
  assert.match(r.message, /fps/)
  assert.equal((r.details as { index: number }).index, 1)
  r = fail(applyDirectorEdits(fixture(), null, [{ op: 'constructor' }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(fixture(), null, ['path'] as unknown[]), 'DIRECTOR_EDIT_INVALID')
})

// ---------------------------------------------------------------- path

test('absolute path with arrival times reproduces the fixture wpath_liu and keeps its id', () => {
  const doc = fixture()
  const r = ok(
    applyDirectorEdits(doc, null, [{ op: 'path', character: '铁头刘', start: 0.5, waypoints: LIU_WAYPOINTS }]),
  )
  assert.deepEqual(pathFor(r.document, 'char_liu'), pathFor(fixture(), 'char_liu'))
  assert.deepEqual(r.document, fixture(), 'nothing else changed')
  assert.deepEqual(r.written, ['wpath_liu'])
  assert.deepEqual(r.recreated, [])

  const p = item(r, 'path')
  assert.equal(p.id, 'wpath_liu')
  assert.equal(p.characterId, 'char_liu')
  assert.equal(p.characterName, '铁头刘')
  assert.deepEqual(p.start, { seconds: 0.5, frame: 12 })
  assert.deepEqual(p.end, { seconds: 6.5, frame: 156 })
  assert.deepEqual(
    p.waypoints.map((w) => [w.id, w.arrive.frame, w.depart.frame, w.timed]),
    [['w1', 48, 48, 'given'], ['w2', 84, 108, 'given'], ['w3', 156, 156, 'given']],
  )
  assert.deepEqual(p.waypoints[1].depart, { seconds: 4.5, frame: 108 })
  assert.deepEqual(p.waypoints[1].facing, { kind: 'node', nodeId: 'char_zhang' })

  const f = fixture()
  const plan = buildWaypointPlan(f.content.nodes[1], pathFor(f, 'char_liu')!, 24)!
  assert.deepEqual(
    p.legs,
    plan.legs.map((l, i) => ({
      from: i === 0 ? 'start' : `w${i}`,
      to: `w${i + 1}`,
      metresPerSecond: r4((l.L / l.T) * 24),
      cruiseMetresPerSecond: r4(l.v * 24),
    })),
  )
  // metresPerSecond is the leg average lint judges (D-09), not the eased cruise peak.
  assert.ok(p.legs.every((l) => l.metresPerSecond <= l.cruiseMetresPerSecond))
})

test('path on a character without one gets wpath_<characterId>; spec.id wins', () => {
  const wp = [{ x: 3, z: 2, at: 2 }]
  let r = ok(applyDirectorEdits(fixture(), null, [{ op: 'path', character: '掌柜', waypoints: wp }]))
  assert.equal(pathFor(r.document, 'char_zhang')?.id, 'wpath_char_zhang')
  assert.equal(pathFor(r.document, 'char_zhang')?.frameStart, 0)
  r = ok(applyDirectorEdits(fixture(), null, [{ op: 'path', id: 'zhang_path', character: '掌柜', waypoints: wp }]))
  assert.equal(pathFor(r.document, 'char_zhang')?.id, 'zhang_path')
  assert.equal(paths(r.document).length, 2)
  fail(
    applyDirectorEdits(fixture(), null, [{ op: 'path', id: 'bad id!', character: '掌柜', waypoints: wp }]),
    'DIRECTOR_EDIT_INVALID',
  )
  // an id already used by another clip or a node is refused
  fail(
    applyDirectorEdits(fixture(), null, [{ op: 'path', id: 'wpath_liu', character: '掌柜', waypoints: wp }]),
    'DIRECTOR_EDIT_INVALID',
  )
  fail(
    applyDirectorEdits(fixture(), null, [{ op: 'path', id: 'char_liu', character: '掌柜', waypoints: wp }]),
    'DIRECTOR_EDIT_INVALID',
  )
})

test('waypoints without a time are filled at walking speed from the previous departure (D-16)', () => {
  const r = ok(
    applyDirectorEdits(fixture(), null, [
      { op: 'path', character: '掌柜', waypoints: [{ x: 3, z: 2, wait: 1 }, { x: 5, z: 2 }, { x: 5, z: 4, at: 6 }] },
    ]),
  )
  const clip = pathFor(r.document, 'char_zhang')!
  // 2 m / 1.4 m/s * 24 = 34.29 -> 34 frames
  assert.deepEqual(clip.waypoints.map((w) => [w.frame, w.wait]), [[34, 24], [92, undefined], [144, undefined]])
  assert.equal(clip.frameEnd, 144)
  assert.deepEqual(item(r, 'path').waypoints.map((w) => w.timed), ['walking-speed', 'walking-speed', 'given'])

  const fast = ok(
    applyDirectorEdits(fixture(), null, [{ op: 'path', character: '掌柜', speed: 2, waypoints: [{ x: 3, z: 2 }] }]),
  )
  assert.equal(pathFor(fast.document, 'char_zhang')!.waypoints[0].frame, 24)

  // a tiny leg still takes at least one frame
  const tiny = ok(
    applyDirectorEdits(fixture(), null, [{ op: 'path', character: '掌柜', waypoints: [{ x: 3, z: 0.001 }] }]),
  )
  assert.equal(pathFor(tiny.document, 'char_zhang')!.waypoints[0].frame, 1)

  for (const speed of [0, -1, 'fast']) {
    fail(
      applyDirectorEdits(fixture(), null, [{ op: 'path', character: '掌柜', speed, waypoints: [{ x: 3, z: 2 }] }]),
      'DIRECTOR_EDIT_INVALID',
    )
  }
})

test('relative target resolves at the arrival frame and reports target + basis', () => {
  const r = ok(
    applyDirectorEdits(fixture(), null, [
      {
        op: 'path',
        character: '铁头刘',
        waypoints: [{ target: { relation: 'front', of: '掌柜', distance: 1 }, facing: '掌柜', at: 3 }],
      },
    ]),
  )
  const clip = pathFor(r.document, 'char_liu')!
  assert.deepEqual(clip.waypoints, [{ id: 'w1', x: 2, z: 0, frame: 72, facing: { kind: 'node', nodeId: 'char_zhang' } }])
  const w = item(r, 'path').waypoints[0]
  assert.equal(w.target?.relation, 'front')
  assert.equal(w.target?.targetNodeId, 'char_zhang')
  assert.equal(w.target?.frontBasis, 'facing')
  assert.equal(w.target?.distanceFrom, 'centre')
  assert.equal(w.target?.frame, 72)
})

test('`to` without a time resolves at departure, times the leg, resolves again (static target)', () => {
  const r = ok(applyDirectorEdits(fixture(), null, [{ op: 'path', character: '铁头刘', waypoints: [{ to: '掌柜' }] }]))
  const clip = pathFor(r.document, 'char_liu')!
  // from (-3,0) to 1 m short of 掌柜 at (3,0): (2,0), 5 m / 1.4 * 24 = 85.7 -> 86
  assert.deepEqual(clip.waypoints, [{ id: 'w1', x: 2, z: 0, frame: 86 }])
  const w = item(r, 'path').waypoints[0]
  assert.equal(w.timed, 'walking-speed')
  assert.equal(w.target?.relation, 'to')
})

test('`to` a moving target re-times once and stores the position at the arrival frame', () => {
  const doc = fixture()
  anim(doc).waypointPathClips!.push({
    id: 'wpath_zhang',
    target: { type: 'character', nodeId: 'char_zhang' },
    frameStart: 0,
    frameEnd: 96,
    waypoints: [{ id: 'z1', x: 3, z: 4, frame: 96 }],
  })
  const r = ok(applyDirectorEdits(doc, null, [{ op: 'path', character: '铁头刘', waypoints: [{ to: '掌柜' }] }]))
  const ctx = createTargetContext(doc, null)
  const from = { x: -3, z: 0 }
  const at = (frame: number) => {
    const t = resolveTarget(ctx, { relation: 'to', of: '掌柜' }, frame, from, 'char_liu')
    assert.ok(t.ok)
    return t.value
  }
  const frames = (p: { x: number; z: number }) =>
    Math.max(1, Math.round((Math.hypot(p.x - from.x, p.z - from.z) / 1.4) * 24))
  const t1 = frames(at(0))
  const t2 = frames(at(t1))
  assert.notEqual(t1, t2, 'the target moved between departure and first arrival')
  const w = pathFor(r.document, 'char_liu')!.waypoints[0]
  assert.equal(w.frame, t2)
  const expected = at(t2)
  assert.equal(w.x, r4(expected.x))
  assert.equal(w.z, r4(expected.z))
  assert.equal(item(r, 'path').waypoints[0].target?.frame, t2)
})

test('waypoint needs exactly one of x+z, to, target', () => {
  const bad = [
    { x: 1, z: 1, target: { relation: 'front', of: '掌柜' } },
    { x: 1, z: 1, to: '掌柜' },
    { at: 2 },
    { x: 1 },
    { x: 1, z: 'a' },
  ]
  for (const w of bad) {
    const r = fail(
      applyDirectorEdits(fixture(), null, [
        { op: 'timeline', duration: 10 },
        { op: 'path', character: '铁头刘', waypoints: [{ x: 0, z: 1, at: 1 }, w] },
      ]),
      'DIRECTOR_EDIT_INVALID',
    )
    const details = r.details as { index: number; waypoint: number }
    assert.equal(details.index, 1)
    assert.equal(details.waypoint, 1)
  }
  fail(
    applyDirectorEdits(fixture(), null, [{ op: 'path', character: '铁头刘', waypoints: [{ x: 0, z: 1, speed: 2 }] }]),
    'DIRECTOR_EDIT_INVALID',
  )
  fail(applyDirectorEdits(fixture(), null, [{ op: 'path', character: '铁头刘', waypoints: [] }]), 'DIRECTOR_EDIT_INVALID')
  fail(
    applyDirectorEdits(fixture(), null, [{ op: 'path', character: '主相机', waypoints: [{ x: 0, z: 1 }] }]),
    'DIRECTOR_TARGET_NOT_FOUND',
  )
  fail(
    applyDirectorEdits(fixture(), null, [
      { op: 'path', character: '铁头刘', waypoints: [{ target: { relation: 'front', of: '门' } }] },
    ]),
    'DIRECTOR_TARGET_NOT_FOUND',
  )
})

test('arrival frames that do not increase are a structural error', () => {
  const r = fail(
    applyDirectorEdits(fixture(), null, [
      { op: 'path', character: '铁头刘', waypoints: [{ x: -1, z: 2, at: 3 }, { x: 1, z: 1, at: 2 }] },
    ]),
    'DIRECTOR_STRUCTURE_INVALID',
  )
  assert.ok(issueCodes(r).includes('WAYPOINT_FRAMES_NOT_INCREASING'))
})

test('startFacing resolves at the character position', () => {
  const r = ok(
    applyDirectorEdits(fixture(), null, [
      { op: 'path', character: '铁头刘', startFacing: { x: -3, z: 5 }, waypoints: [{ x: -1, z: 2, at: 2 }] },
    ]),
  )
  assert.deepEqual(pathFor(r.document, 'char_liu')!.startFacing, { kind: 'angle', yaw: 0 })
})

test('path-clear removes the character path; none -> DIRECTOR_PATH_NOT_FOUND', () => {
  const r = ok(applyDirectorEdits(fixture(), null, [{ op: 'path-clear', character: '铁头刘' }]))
  assert.equal(pathFor(r.document, 'char_liu'), undefined)
  assert.deepEqual(item(r, 'removed'), { kind: 'removed', entity: 'path', id: 'wpath_liu' })
  fail(applyDirectorEdits(fixture(), null, [{ op: 'path-clear', character: '掌柜' }]), 'DIRECTOR_PATH_NOT_FOUND')
})

// ---------------------------------------------------------------- lines

const ZHANG_LINE = {
  op: 'line',
  character: '掌柜',
  kind: 'dialogue',
  text: '客官里边请',
  start: 7.5,
  end: 9,
  to: '铁头刘',
  tone: '热情',
  offscreen: true,
}

test('line compiles to a ScriptClip with addressee, tone and offscreen (D-15)', () => {
  const r = ok(applyDirectorEdits(fixture(), null, [ZHANG_LINE]))
  const clip = lines(r.document).find((c) => c.id === 'line_1')
  assert.deepEqual(clip, {
    id: 'line_1',
    target: { type: 'character', nodeId: 'char_zhang' },
    kind: 'dialogue',
    text: '客官里边请',
    frameStart: 180,
    frameEnd: 215,
    tone: '热情',
    addressee: 'char_liu',
    director: { offscreen: true },
  })
  assert.deepEqual(r.written, ['line_1'])
  const l = item(r, 'line')
  assert.equal(l.characterId, 'char_zhang')
  assert.equal(l.lineKind, 'dialogue')
  assert.equal(l.addressee, 'char_liu')
  assert.equal(l.offscreen, true)
  assert.deepEqual(l.range.promptSeconds, [7.5, 9])
  assert.deepEqual(l.range.start, { seconds: 7.5, frame: 180 })
})

test('line with the id of an existing script clip replaces it in place', () => {
  const r = ok(
    applyDirectorEdits(fixture(), null, [
      { op: 'line', id: 'script_liu_line', character: '铁头刘', kind: 'dialogue', text: '酒！', start: 3.5, end: 4.5 },
    ]),
  )
  const all = lines(r.document)
  assert.equal(all.length, 4)
  assert.deepEqual(all[2], {
    id: 'script_liu_line',
    target: { type: 'character', nodeId: 'char_liu' },
    kind: 'dialogue',
    text: '酒！',
    frameStart: 84,
    frameEnd: 107,
  })
})

test('replacing a line keeps passthrough fields the line spec does not own', () => {
  const doc = fixture()
  const target = lines(doc)[2] as ScriptClip & Record<string, unknown>
  target.studioColor = '#f00'
  target.director = { scriptId: 's1', offscreen: true }
  const r = ok(
    applyDirectorEdits(doc, null, [
      { op: 'line', id: 'script_liu_line', character: '铁头刘', kind: 'dialogue', text: '酒！', start: 3.5, end: 4.5 },
    ]),
  )
  const out = lines(r.document)[2] as ScriptClip & Record<string, unknown>
  assert.equal(out.studioColor, '#f00')
  assert.deepEqual(out.director, { scriptId: 's1' })
})

test('invalid lines are refused', () => {
  const base = { op: 'line', character: '铁头刘', kind: 'action', text: '坐下', start: 7, end: 8 }
  fail(applyDirectorEdits(fixture(), null, [{ ...base, offscreen: true }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(fixture(), null, [{ ...base, to: '掌柜' }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(fixture(), null, [{ ...base, kind: 'dialogue', text: '  ' }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(fixture(), null, [{ ...base, kind: 'song' }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(fixture(), null, [{ ...base, end: undefined }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(fixture(), null, [{ ...base, start: 8, end: 7 }]), 'DIRECTOR_EDIT_INVALID')
  const cam = fail(applyDirectorEdits(fixture(), null, [{ ...base, character: '主相机' }]), 'DIRECTOR_TARGET_NOT_FOUND')
  assert.ok(Array.isArray((cam.details as { candidates: unknown[] }).candidates))
})

test('a line overlapping its lane is refused; an existing overlap elsewhere does not block', () => {
  const r = fail(
    applyDirectorEdits(fixture(), null, [
      { op: 'line', character: '铁头刘', kind: 'dialogue', text: '再来一壶', start: 4, end: 5 },
    ]),
    'DIRECTOR_STRUCTURE_INVALID',
  )
  assert.ok(issueCodes(r).includes('SCRIPT_LANE_OVERLAP'))

  const doc = fixture()
  lines(doc).push({
    id: 'zhang_clash',
    target: { type: 'character', nodeId: 'char_zhang' },
    kind: 'dialogue',
    text: '啊',
    frameStart: 130,
    frameEnd: 140,
  })
  ok(
    applyDirectorEdits(doc, null, [
      { op: 'line', character: '铁头刘', kind: 'dialogue', text: '再来一壶', start: 7.5, end: 9 },
    ]),
  )
})

test('line-remove removes a line; unknown id -> DIRECTOR_LINE_NOT_FOUND', () => {
  const r = ok(applyDirectorEdits(fixture(), null, [{ op: 'line-remove', id: 'script_liu_line' }]))
  assert.equal(lines(r.document).some((c) => c.id === 'script_liu_line'), false)
  assert.deepEqual(item(r, 'removed'), { kind: 'removed', entity: 'line', id: 'script_liu_line' })
  fail(applyDirectorEdits(fixture(), null, [{ op: 'line-remove', id: 'nope' }]), 'DIRECTOR_LINE_NOT_FOUND')
})

// ---------------------------------------------------------------- tombstones + passthrough

test('auto ids skip tombstoned ids; explicit tombstoned ids are recreated (checker B1)', () => {
  let r = ok(applyDirectorEdits(fixture(), null, [ZHANG_LINE], { deleted: [{ id: 'line_1', by: 'cli' }] }))
  assert.ok(lines(r.document).some((c) => c.id === 'line_2'))
  assert.deepEqual(r.recreated, [])

  const repath = [
    { op: 'path-clear', character: '铁头刘' },
    { op: 'path', character: '铁头刘', waypoints: [{ x: -1, z: 2, at: 2 }] },
  ]
  r = ok(applyDirectorEdits(fixture(), null, repath))
  assert.equal(pathFor(r.document, 'char_liu')?.id, 'wpath_char_liu')
  r = ok(applyDirectorEdits(fixture(), null, repath, { deleted: [{ id: 'wpath_char_liu', by: 'cli' }] }))
  assert.equal(pathFor(r.document, 'char_liu')?.id, 'wpath_char_liu_2')

  r = ok(
    applyDirectorEdits(fixture(), null, [{ ...ZHANG_LINE, id: 'line_1' }], { deleted: [{ id: 'line_1', by: 'studio' }] }),
  )
  assert.ok(lines(r.document).some((c) => c.id === 'line_1'))
  assert.deepEqual(r.recreated, ['line_1'])
})

test('untouched parts stay byte-equal; arrays appear only when written', () => {
  const doc = fixture()
  const r = ok(
    applyDirectorEdits(doc, null, [{ op: 'path', character: '掌柜', waypoints: [{ x: 3, z: 2, at: 2 }] }]),
  )
  assert.equal(JSON.stringify(lines(r.document)), JSON.stringify(lines(doc)))
  assert.equal(JSON.stringify(r.document.content.nodes), JSON.stringify(doc.content.nodes))
  assert.equal('editorial' in r.document.content, false)

  const bare = fixture()
  delete anim(bare).waypointPathClips
  delete anim(bare).scriptClips
  const line = ok(applyDirectorEdits(bare, null, [ZHANG_LINE]))
  assert.equal('waypointPathClips' in anim(line.document), false)
  assert.equal(lines(line.document).length, 1)
  const path = ok(
    applyDirectorEdits(bare, null, [{ op: 'path', character: '掌柜', waypoints: [{ x: 3, z: 2, at: 2 }] }]),
  )
  assert.equal(paths(path.document).length, 1)
  assert.equal('scriptClips' in anim(path.document), false)
})

test('later edits in one batch see earlier ones', () => {
  const r = ok(
    applyDirectorEdits(fixture(), null, [
      { op: 'line-remove', id: 'script_liu_line' },
      { op: 'line', character: '铁头刘', kind: 'dialogue', text: '再来一壶', start: 4, end: 5 },
    ]),
  )
  assert.ok(lines(r.document).some((c) => c.text === '再来一壶'))
})

// ---------------------------------------------------------------- cuts

const CUTS = [
  { camera: '主相机', start: 0, shot: { size: 'wide', move: 'static' } },
  { camera: 'camera_1', start: 5, shot: { size: 'close', intent: '掌柜 answers' } },
]

function withCameras(doc: DirectorDocument, ...ids: string[]): DirectorDocument {
  const cam = doc.content.nodes.find((n) => n.id === 'camera_1')!
  for (const id of ids) doc.content.nodes.push({ ...structuredClone(cam), id, name: id })
  return doc
}

function cutsDoc(base: DirectorDocument = fixture()): DirectorDocument {
  return ok(applyDirectorEdits(base, null, [{ op: 'cuts', cuts: CUTS }])).document
}

const active = (d: DirectorDocument): DirectorCut[] => {
  const ed = d.content.editorial!
  return ed.sequences.find((s) => s.id === ed.activeSequenceId)!.clips as DirectorCut[]
}
const spans = (d: DirectorDocument) => active(d).map((c) => [c.id, c.sourceFrameStart, c.sourceFrameEnd])

test('cuts creates the director_cuts sequence with shot notes; end omitted = next start - 1', () => {
  const r = ok(applyDirectorEdits(fixture(), null, [{ op: 'cuts', cuts: CUTS }]))
  assert.deepEqual(r.document.content.editorial, {
    version: 1,
    activeSequenceId: 'director_cuts',
    sequences: [
      {
        id: 'director_cuts',
        name: 'Director cuts',
        clips: [
          {
            id: 'cut_1',
            cameraNodeId: 'camera_1',
            sourceFrameStart: 0,
            sourceFrameEnd: 119,
            director: { shot: { size: 'wide', move: 'static' } },
          },
          {
            id: 'cut_2',
            cameraNodeId: 'camera_1',
            sourceFrameStart: 120,
            sourceFrameEnd: 239,
            director: { shot: { size: 'close', intent: '掌柜 answers' } },
          },
        ],
      },
    ],
  })
  assert.deepEqual(r.written, ['cut_1', 'cut_2'])
  assert.deepEqual(item(r, 'cut'), {
    kind: 'cut',
    id: 'cut_1',
    cameraNodeId: 'camera_1',
    cameraName: '主相机',
    range: {
      start: { seconds: 0, frame: 0 },
      end: { seconds: 4.9583, frame: 119 },
      promptSeconds: [0, 5],
      prompt: '[0:00-0:05]',
    },
    shot: { size: 'wide', move: 'static' },
  })
  // the rest of the document is untouched
  const rest = structuredClone(r.document)
  delete rest.content.editorial
  assert.deepEqual(rest, fixture())
})

test('cuts with an explicit sequence writes and activates it; other sequences untouched', () => {
  const doc = cutsDoc()
  const before = structuredClone(doc.content.editorial!.sequences[0])
  const r = ok(applyDirectorEdits(doc, null, [{ op: 'cuts', sequence: 'alt', cuts: [{ camera: '主相机', start: 0 }] }]))
  const ed = r.document.content.editorial!
  assert.equal(ed.activeSequenceId, 'alt')
  assert.equal(ed.sequences.length, 2)
  assert.deepEqual(ed.sequences[0], before)
  // auto ids stay unique across sequences
  assert.deepEqual(spans(r.document), [['cut_3', 0, 239]])
  fail(
    applyDirectorEdits(doc, null, [{ op: 'cuts', sequence: 'bad seq', cuts: [{ camera: '主相机', start: 0 }] }]),
    'DIRECTOR_EDIT_INVALID',
  )
})

test('cuts: gap, wrong camera type, bad shot, unknown field', () => {
  const gap = fail(
    applyDirectorEdits(fixture(), null, [
      { op: 'cuts', cuts: [{ camera: '主相机', start: 0, end: 4 }, { camera: '主相机', start: 5 }] },
    ]),
    'DIRECTOR_STRUCTURE_INVALID',
  )
  assert.ok(issueCodes(gap).includes('CUT_GAP'))
  fail(applyDirectorEdits(fixture(), null, [{ op: 'cuts', cuts: [{ camera: '掌柜', start: 0 }] }]), 'DIRECTOR_TARGET_NOT_FOUND')
  const shot = fail(
    applyDirectorEdits(fixture(), null, [{ op: 'cuts', cuts: [{ camera: '主相机', start: 0, shot: { size: 'huge' } }] }]),
    'DIRECTOR_EDIT_INVALID',
  )
  assert.match(shot.message, /wide, full, medium, close, extreme-close/)
  fail(
    applyDirectorEdits(fixture(), null, [{ op: 'cuts', cuts: [{ camera: '主相机', start: 0, lens: 35 }] }]),
    'DIRECTOR_EDIT_INVALID',
  )
  fail(applyDirectorEdits(fixture(), null, [{ op: 'cuts', cuts: [{ camera: '主相机' }] }]), 'DIRECTOR_EDIT_INVALID')
})

test('cut with a range overwrites it and splits the cut it lands in', () => {
  const doc = cutsDoc()
  const r = ok(
    applyDirectorEdits(doc, null, [{ op: 'cut', camera: 'camera_1', start: 2, end: 3, shot: { size: 'medium' } }]),
  )
  assert.deepEqual(spans(r.document), [
    ['cut_1', 0, 47],
    ['cut_3', 48, 71],
    ['cut_1_r', 72, 119],
    ['cut_2', 120, 239],
  ])
  const byId = new Map(active(r.document).map((c) => [c.id, c]))
  assert.deepEqual(byId.get('cut_3')!.director, { shot: { size: 'medium' } })
  assert.deepEqual(byId.get('cut_1_r')!.director, { shot: { size: 'wide', move: 'static' } })
  assert.deepEqual([...r.written].sort(), ['cut_1', 'cut_1_r', 'cut_3'])
  assert.equal(item(r, 'cut').id, 'cut_3')
})

test('cut by id without a range changes only camera / shot (merged)', () => {
  const doc = withCameras(cutsDoc(), 'cam_b')
  let r = ok(applyDirectorEdits(doc, null, [{ op: 'cut', id: 'cut_2', shot: { move: 'push-in' } }]))
  assert.deepEqual(active(r.document)[1], {
    id: 'cut_2',
    cameraNodeId: 'camera_1',
    sourceFrameStart: 120,
    sourceFrameEnd: 239,
    director: { shot: { size: 'close', intent: '掌柜 answers', move: 'push-in' } },
  })
  assert.deepEqual(active(r.document)[0], active(doc)[0])
  // 03.1: the push-in now compiles to a move clip on the cut's camera
  assert.deepEqual(r.written, ['cut_2', 'cut_2__move'])
  assert.deepEqual(anim(r.document).cameraMotionClips.map((c) => [c.id, c.frameStart, c.frameEnd]), [['cut_2__move', 120, 239]])
  r = ok(applyDirectorEdits(doc, null, [{ op: 'cut', id: 'cut_2', camera: 'cam_b' }]))
  assert.equal(active(r.document)[1].cameraNodeId, 'cam_b')
  assert.deepEqual(active(r.document)[1].director, active(doc)[1].director)
  fail(applyDirectorEdits(doc, null, [{ op: 'cut', id: 'nope', shot: { size: 'wide' } }]), 'DIRECTOR_CUT_NOT_FOUND')
  fail(applyDirectorEdits(doc, null, [{ op: 'cut', id: 'cut_2' }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(doc, null, [{ op: 'cut', shot: { size: 'wide' } }]), 'DIRECTOR_EDIT_INVALID')
  fail(applyDirectorEdits(doc, null, [{ op: 'cut', id: 'cut_2', camera: '掌柜' }]), 'DIRECTOR_TARGET_NOT_FOUND')
})

test('first cut on a missing list creates the sequence; a later hole is CUT_GAP', () => {
  const r = ok(applyDirectorEdits(fixture(), null, [{ op: 'cut', camera: '主相机', start: 0, end: 5 }]))
  assert.equal(r.document.content.editorial!.activeSequenceId, 'director_cuts')
  assert.deepEqual(spans(r.document), [['cut_1', 0, 119]])
  const g = fail(
    applyDirectorEdits(r.document, null, [{ op: 'cut', camera: '主相机', start: 6, end: 8 }]),
    'DIRECTOR_STRUCTURE_INVALID',
  )
  assert.ok(issueCodes(g).includes('CUT_GAP'))
  // end omitted on a new cut = up to the next cut start (or the timeline end)
  const tail = ok(applyDirectorEdits(r.document, null, [{ op: 'cut', camera: '主相机', start: 5 }]))
  assert.deepEqual(spans(tail.document), [['cut_1', 0, 119], ['cut_2', 120, 239]])
  fail(applyDirectorEdits(r.document, null, [{ op: 'cut', start: 5 }]), 'DIRECTOR_EDIT_INVALID')
})

test('cut-remove closes the hole; unknown -> DIRECTOR_CUT_NOT_FOUND', () => {
  let r = ok(applyDirectorEdits(cutsDoc(), null, [{ op: 'cut-remove', id: 'cut_2' }]))
  assert.deepEqual(spans(r.document), [['cut_1', 0, 239]])
  assert.deepEqual(r.written, ['cut_1'])
  assert.deepEqual(item(r, 'removed'), { kind: 'removed', entity: 'cut', id: 'cut_2' })
  r = ok(applyDirectorEdits(cutsDoc(), null, [{ op: 'cut-remove', id: 'cut_1' }]))
  assert.deepEqual(spans(r.document), [['cut_2', 0, 239]])
  fail(applyDirectorEdits(cutsDoc(), null, [{ op: 'cut-remove', id: 'nope' }]), 'DIRECTOR_CUT_NOT_FOUND')
  fail(applyDirectorEdits(fixture(), null, [{ op: 'cut-remove', id: 'cut_1' }]), 'DIRECTOR_CUT_NOT_FOUND')
})

test('cuts keep extra fields and director sub-fields the edit does not name', () => {
  const doc = cutsDoc()
  const c2 = active(doc)[1] as DirectorCut & Record<string, unknown>
  c2.studioNote = 'keep me'
  c2.director = { ...c2.director, scriptId: 's1' }
  let r = ok(applyDirectorEdits(doc, null, [{ op: 'cut', id: 'cut_2', shot: { move: 'push-in' } }]))
  let out = active(r.document)[1] as DirectorCut & Record<string, unknown>
  assert.equal(out.studioNote, 'keep me')
  assert.deepEqual(out.director, { scriptId: 's1', shot: { size: 'close', intent: '掌柜 answers', move: 'push-in' } })

  r = ok(applyDirectorEdits(doc, null, [{ op: 'cut', id: 'cut_2', start: 4 }]))
  assert.deepEqual(spans(r.document), [['cut_1', 0, 95], ['cut_2', 96, 239]])
  out = active(r.document)[1] as DirectorCut & Record<string, unknown>
  assert.equal(out.studioNote, 'keep me')
  assert.equal(out.director?.scriptId, 's1')

  // whole-list write of the same id keeps passthrough, replaces the shot
  r = ok(applyDirectorEdits(doc, null, [{ op: 'cuts', cuts: [{ id: 'cut_2', camera: '主相机', start: 0 }] }]))
  out = active(r.document)[0] as DirectorCut & Record<string, unknown>
  assert.equal(out.studioNote, 'keep me')
  assert.deepEqual(out.director, { scriptId: 's1' })
})

test('auto cut ids skip tombstoned ids', () => {
  const r = ok(applyDirectorEdits(fixture(), null, [{ op: 'cuts', cuts: CUTS }], { deleted: [{ id: 'cut_1', by: 'cli' }] }))
  assert.deepEqual(active(r.document).map((c) => c.id), ['cut_2', 'cut_3'])
})

test('Studio editorial ops keep director data (VALIDATION SHOT-02, checker W7)', () => {
  const base = withCameras(fixture(), 'cam_b', 'cam_c')
  const doc = ok(
    applyDirectorEdits(base, null, [
      {
        op: 'cuts',
        cuts: [
          { camera: 'camera_1', start: 0, shot: { size: 'wide' } },
          { camera: 'cam_b', start: 3, shot: { size: 'close', angle: 'low' } },
          { camera: 'cam_c', start: 6, shot: { size: 'medium', intent: '掌柜 answers' } },
        ],
      },
    ]),
  ).document
  const seq = doc.content.editorial!.sequences[0] as EditorialData['sequences'][number] & { director?: unknown }
  seq.director = { scriptId: 'tavern' }
  const cutDirector = new Map(active(doc).map((c) => [c.id, structuredClone(c.director)]))

  const check = (ed: EditorialData | null | undefined, label: string) => {
    assert.ok(ed, label)
    const s = ed!.sequences[0] as typeof seq
    assert.deepEqual(s.director, { scriptId: 'tavern' }, `${label}: sequence director`)
    for (const c of s.clips as DirectorCut[]) assert.deepEqual(c.director, cutDirector.get(c.id), `${label}: ${c.id}`)
  }
  const opOk = (r: ReturnType<typeof updateEditClip>, label: string) => {
    assert.ok(r.ok, `${label}: ${JSON.stringify(r)}`)
    if (r.ok) check(r.editorial, label)
  }
  opOk(updateEditClip(doc, 'cut_1', { cameraNodeId: 'cam_b' }), 'updateEditClip camera')
  opOk(updateEditClip(doc, 'cut_2', { sourceFrameStart: 80, sourceFrameEnd: 130 }), 'updateEditClip trim')
  opOk(moveEditClip(doc, 'cut_3', 0), 'moveEditClip')
  check(materializeEditorial(doc), 'materializeEditorial')
  const pruned = structuredClone(doc)
  pruned.content.nodes = pruned.content.nodes.filter((n) => n.id !== 'cam_c')
  const after = pruneMissingCameraClips(pruned)
  check(after, 'pruneMissingCameraClips')
  assert.deepEqual(after!.sequences[0].clips.map((c) => c.id), ['cut_1', 'cut_2'])
})

// ---------------------------------------------------------------- character identity colour (D-09)

const colorOf = (d: DirectorDocument, id: string) =>
  (d.content.nodes.find((n) => n.id === id) as { director?: Record<string, unknown> }).director?.color

test('character op: palette id or #RRGGBB sets node.director.color; null clears only the colour', () => {
  const doc = fixture()
  const liu = doc.content.nodes.find((n) => n.id === 'char_liu') as { director?: Record<string, unknown> }
  liu.director = { note: 'keep me' }
  const r1 = ok(applyDirectorEdits(doc, null, [{ op: 'character', character: '铁头刘', color: 'green' }]))
  assert.deepEqual(colorOf(r1.document, 'char_liu'), { hex: '#1E9E46', name: 'green' })
  assert.equal((r1.document.content.nodes.find((n) => n.id === 'char_liu') as typeof liu).director?.note, 'keep me')
  assert.deepEqual(r1.written, ['char_liu'])
  assert.deepEqual(item(r1, 'character'), { kind: 'character', id: 'char_liu', name: '铁头刘', color: { hex: '#1E9E46', name: 'green' } })
  assert.equal(colorOf(doc, 'char_liu'), undefined, 'input not mutated')

  const r2 = ok(applyDirectorEdits(r1.document, null, [{ op: 'character', character: 'char_zhang', color: '#e0379b' }]))
  assert.deepEqual(colorOf(r2.document, 'char_zhang'), { hex: '#E0379B', name: 'pink' })

  const r3 = ok(applyDirectorEdits(r2.document, null, [{ op: 'character', character: 'char_liu', color: null }]))
  assert.equal(colorOf(r3.document, 'char_liu'), undefined)
  assert.deepEqual((r3.document.content.nodes.find((n) => n.id === 'char_liu') as typeof liu).director, { note: 'keep me' })
  assert.deepEqual(colorOf(r3.document, 'char_zhang'), { hex: '#E0379B', name: 'pink' })
  assert.deepEqual(item(r3, 'character').color, null)

  // a scene-script tag is dropped by a Studio / CLI write (the colour then counts as edited, D-14)
  const tagged = structuredClone(r2.document)
  ;(tagged.content.nodes.find((n) => n.id === 'char_zhang') as typeof liu).director = {
    color: { hex: '#E0379B', name: 'pink', scriptId: 's', written: 'abcdef01' },
  }
  const r4 = ok(applyDirectorEdits(tagged, null, [{ op: 'character', character: 'char_zhang', color: 'pink' }]))
  assert.deepEqual(colorOf(r4.document, 'char_zhang'), { hex: '#E0379B', name: 'pink' })
})

test('character op: applying twice is byte-identical; clearing a missing colour changes nothing', () => {
  const edit = [{ op: 'character', character: 'char_liu', color: 'Navy' }]
  const once = ok(applyDirectorEdits(fixture(), null, edit)).document
  const twice = ok(applyDirectorEdits(once, null, edit)).document
  assert.equal(JSON.stringify(twice), JSON.stringify(once))
  const clear = [{ op: 'character', character: 'char_zhang', color: null }]
  const plain = fixture()
  assert.equal(JSON.stringify(ok(applyDirectorEdits(plain, null, clear)).document), JSON.stringify(plain))
})

test('character op: unknown node, a camera, a bad or missing colour and unknown fields are refused', () => {
  const doc = fixture()
  const before = JSON.stringify(doc)
  fail(applyDirectorEdits(doc, null, [{ op: 'character', character: 'nobody', color: 'blue' }]), 'DIRECTOR_TARGET_NOT_FOUND')
  fail(applyDirectorEdits(doc, null, [{ op: 'character', character: 'camera_1', color: 'blue' }]), 'DIRECTOR_TARGET_NOT_FOUND')
  for (const color of ['orange', '#12345', 7, undefined]) {
    const edit: Record<string, unknown> = { op: 'character', character: 'char_liu' }
    if (color !== undefined) edit.color = color
    const f = fail(applyDirectorEdits(doc, null, [edit]), 'DIRECTOR_EDIT_INVALID')
    assert.equal((f.details as { index: number }).index, 0)
  }
  fail(applyDirectorEdits(doc, null, [{ op: 'character', character: 'char_liu', color: 'blue', name: 'x' }]), 'DIRECTOR_EDIT_INVALID')
  assert.equal(JSON.stringify(doc), before)
})

// ---------------------------------------------------------------- lock (05.1 D-04)

const EXPORT_FIXTURE = join(dirname(FIXTURE), 'director-export-scene.json')

/** The export fixture plus a set: group bench with primitives bench_a / bench_b under it, and a prop stool. */
function withSet(): DirectorDocument {
  const doc = JSON.parse(readFileSync(EXPORT_FIXTURE, 'utf8')) as DirectorDocument
  const nodes = doc.content.nodes
  const counter = nodes.find((n) => n.id === 'counter') as DraftNode
  const bench = {
    id: 'bench',
    type: 'group',
    name: 'bench',
    visible: true,
    locked: false,
    transform: structuredClone(counter.transform),
    group: { appearance: { color: '#ccc' }, kind: 'table' },
  } as unknown as DraftNode
  const child = (id: string) => ({ ...structuredClone(counter), id, name: id, parentId: 'bench' }) as DraftNode
  const stool = {
    id: 'stool',
    type: 'prop',
    name: '凳子',
    visible: true,
    locked: false,
    transform: structuredClone(counter.transform),
  } as unknown as DraftNode
  nodes.push(bench, child('bench_a'), child('bench_b'), stool)
  return doc
}

const lockedIds = (d: DirectorDocument) => d.content.nodes.filter((n) => n.locked === true).map((n) => n.id).sort()

describe('lock op (D-04)', () => {
  test('locks by node, by props scope and a group; re-running writes nothing; all unlocks', () => {
    const doc = withSet()
    const r1 = ok(applyDirectorEdits(doc, null, [{ op: 'lock', nodes: ['柜台'], locked: true }]))
    assert.deepEqual(lockedIds(r1.document), ['counter'])
    assert.ok(r1.written.includes('counter'), JSON.stringify(r1.written))
    assert.deepEqual(item(r1, 'lock'), { kind: 'lock', locked: true, nodes: [{ id: 'counter', name: '柜台', type: 'primitive' }] })

    const again = ok(applyDirectorEdits(r1.document, null, [{ op: 'lock', nodes: ['柜台'], locked: true }]))
    assert.deepEqual(again.written, [])
    assert.deepEqual(item(again, 'lock').nodes, [])
    assert.equal(JSON.stringify(again.document), JSON.stringify(r1.document))

    const props = ok(applyDirectorEdits(doc, null, [{ op: 'lock', scope: 'props', locked: true }]))
    assert.deepEqual(lockedIds(props.document), ['bench_a', 'bench_b', 'counter', 'door', 'stool'])
    assert.deepEqual(lockedIds(props.document), [...lockTargetIds(doc.content.nodes, 'props', true)].sort())

    // D-02: a group lock covers its children for picking, but only the group carries the flag
    const group = ok(applyDirectorEdits(doc, null, [{ op: 'lock', nodes: ['bench'], locked: true }]))
    assert.deepEqual(lockedIds(group.document), ['bench'])
    const byId = new Map(group.document.content.nodes.map((n) => [n.id, n]))
    assert.equal(byId.get('bench_a')?.locked, false)
    assert.equal(isPickLocked((id) => byId.get(id), 'bench_a'), true)

    const all = ok(applyDirectorEdits(props.document, null, [{ op: 'lock', scope: 'all', locked: false }]))
    assert.deepEqual(lockedIds(all.document), [])
    assert.deepEqual(item(all, 'lock').nodes.map((n) => n.id).sort(), ['bench_a', 'bench_b', 'counter', 'door', 'stool'])
  })

  test('bad lock edits are refused and the input is never mutated', () => {
    const doc = withSet()
    const before = JSON.stringify(doc)
    const bad: Record<string, unknown>[] = [
      { op: 'lock', locked: true },
      { op: 'lock', nodes: ['door'], scope: 'props', locked: true },
      { op: 'lock', nodes: [], locked: true },
      { op: 'lock', nodes: 'door', locked: true },
      { op: 'lock', scope: 'set', locked: true },
      { op: 'lock', nodes: ['door'], locked: 'yes' },
      { op: 'lock', nodes: ['door'] },
      { op: 'lock', nodes: ['door'], locked: true, extra: 1 },
    ]
    for (const edit of bad) fail(applyDirectorEdits(doc, null, [edit]), 'DIRECTOR_EDIT_INVALID')
    fail(applyDirectorEdits(doc, null, [{ op: 'lock', nodes: ['nope'], locked: true }]), 'DIRECTOR_TARGET_NOT_FOUND')
    ok(applyDirectorEdits(doc, null, [{ op: 'lock', scope: 'all', locked: true }]))
    assert.equal(JSON.stringify(doc), before)
  })
})
