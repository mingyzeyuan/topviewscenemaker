import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { CameraMotionClip, DirectorDocument, DraftNode, EditSequence, ScriptClip, WaypointPathClip } from '../../../contract/types'
import { createSubjectSampler } from '../camera'
import type { DirectorMoveClip } from '../camera'
import type { DirectorCut } from '../cuts'
import { applyDirectorEdits } from '../edits'
import type { EditFailure } from '../edits'
import type { DirectorIssue } from '../issues'
import { applySceneScript, ownedHash, stableStringify } from '../sceneScript'
import type { SceneScriptResult } from '../sceneScript'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json',
)

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

/** The fixture without its own (untagged) wpath_liu, so a script may give 铁头刘 a path. */
function bare(): DirectorDocument {
  const doc = fixture()
  doc.content.timeline.animation.waypointPathClips = []
  return doc
}

type Ok = Extract<SceneScriptResult, { ok: true }>

function ok(r: SceneScriptResult): Ok {
  assert.ok(r.ok, `expected ok, got ${JSON.stringify(r)}`)
  return r
}

function fail(r: SceneScriptResult, code: string): EditFailure {
  assert.equal(r.ok, false, `expected ${code}, got ok`)
  if (r.ok) throw new Error('unreachable')
  assert.equal(r.code, code, r.message)
  return r
}

const anim = (d: DirectorDocument) => d.content.timeline.animation
const paths = (d: DirectorDocument): WaypointPathClip[] => anim(d).waypointPathClips ?? []
const lines = (d: DirectorDocument): ScriptClip[] => anim(d).scriptClips ?? []
const line = (d: DirectorDocument, id: string) => lines(d).find((c) => c.id === id)
const seq = (d: DirectorDocument, id: string): EditSequence | undefined =>
  d.content.editorial?.sequences.find((s) => s.id === id)
const tag = (item: unknown) => (item as { director?: { scriptId?: string; written?: string } }).director

/** Base scene script: no item ids (positional / character keys), free fixture lanes. */
function script(): Record<string, unknown> {
  return {
    scriptId: 'tavern_s1',
    title: '酒馆 第一场',
    duration: 10,
    paths: [
      {
        character: '铁头刘',
        waypoints: [{ target: { relation: 'front', of: '掌柜', distance: 1 }, facing: '掌柜' }],
      },
    ],
    cuts: [
      { camera: 'camera_1', start: 0, end: 5, shot: { size: 'wide' } },
      { camera: 'camera_1', start: 5, shot: { size: 'close', intent: '掌柜回话' } },
    ],
    script: [
      { character: '铁头刘', kind: 'dialogue', text: '掌柜的，再来一壶！', start: 7.5, end: 8.5, to: '掌柜' },
      { character: '掌柜', kind: 'dialogue', text: '来了来了。', start: 8.625, end: 9.5, offscreen: true },
    ],
  }
}

// ---------------------------------------------------------------- hashing

test('stableStringify sorts object keys recursively and keeps array order', () => {
  assert.equal(stableStringify({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } }), '{"a":{"c":[3,{"e":2,"f":1}],"d":2},"b":1}')
  assert.equal(stableStringify({ a: undefined, b: null, c: 'x' }), '{"b":null,"c":"x"}')
  assert.equal(stableStringify([1.5, 'é', true]), '[1.5,"é",true]')
})

test('ownedHash is 8 lowercase hex chars and ignores director.written', () => {
  const a = { id: 'x', frameStart: 1, director: { scriptId: 's', written: 'deadbeef' } }
  const b = { frameStart: 1, director: { written: '00000000', scriptId: 's' }, id: 'x' }
  assert.match(ownedHash(a), /^[0-9a-f]{8}$/)
  assert.equal(ownedHash(a), ownedHash(b))
  assert.notEqual(ownedHash(a), ownedHash({ ...a, frameStart: 2 }))
  assert.notEqual(ownedHash(a), ownedHash({ ...a, director: { scriptId: 't' } }))
})

// ---------------------------------------------------------------- first apply

test('first apply stages a whole tagged scene with deterministic owned ids', () => {
  const input = bare()
  const before = JSON.stringify(input)
  const r = ok(applySceneScript(input, null, script()))
  assert.equal(JSON.stringify(input), before, 'input must not be mutated')
  const d = r.document

  const p = paths(d).find((c) => c.id === 'tavern_s1__p_char_liu')
  assert.ok(p, 'owned path')
  assert.equal(p.target.nodeId, 'char_liu')
  assert.equal(Math.round(p.waypoints[0].x * 1000) / 1000, 2)
  assert.equal(Math.round(p.waypoints[0].z * 1000) / 1000, 0)
  assert.deepEqual(p.waypoints[0].facing, { kind: 'node', nodeId: 'char_zhang' })

  const l1 = line(d, 'tavern_s1__l_1')
  const l2 = line(d, 'tavern_s1__l_2')
  assert.ok(l1 && l2, 'owned lines')
  assert.deepEqual([l1.frameStart, l1.frameEnd, l1.addressee], [180, 203, 'char_zhang'])
  assert.deepEqual([l2.frameStart, l2.frameEnd], [207, 227])
  assert.equal((tag(l2) as { offscreen?: boolean }).offscreen, true)
  assert.equal((tag(l1) as { offscreen?: boolean }).offscreen, undefined)

  const s = seq(d, 'tavern_s1')
  assert.ok(s, 'owned sequence')
  assert.equal(s.name, '酒馆 第一场')
  assert.equal(d.content.editorial?.activeSequenceId, 'tavern_s1')
  const cuts = s.clips as DirectorCut[]
  assert.deepEqual(
    cuts.map((c) => [c.id, c.cameraNodeId, c.sourceFrameStart, c.sourceFrameEnd, c.director?.shot?.size]),
    [
      ['tavern_s1__c_1', 'camera_1', 0, 119, 'wide'],
      ['tavern_s1__c_2', 'camera_1', 120, 239, 'close'],
    ],
  )
  assert.equal(cuts[1].director?.shot?.intent, '掌柜回话')

  for (const item of [p, l1, l2, ...cuts]) {
    assert.equal(tag(item)?.scriptId, 'tavern_s1')
    assert.equal(tag(item)?.written, ownedHash(item), `written hash of ${(item as { id: string }).id}`)
  }
  assert.equal(tag(s)?.scriptId, 'tavern_s1')
  assert.equal(tag(s)?.written, ownedHash(s.clips))

  assert.deepEqual(r.owned, {
    paths: ['tavern_s1__p_char_liu'],
    lines: ['tavern_s1__l_1', 'tavern_s1__l_2'],
    cuts: ['tavern_s1__c_1', 'tavern_s1__c_2'],
    sequenceId: 'tavern_s1',
  })
  assert.deepEqual(r.skipped, [])
  assert.deepEqual(r.removed, [])
  assert.deepEqual(r.recreated, [])
  assert.deepEqual(
    [...r.written].sort(),
    ['tavern_s1__c_1', 'tavern_s1__c_2', 'tavern_s1__l_1', 'tavern_s1__l_2', 'tavern_s1__p_char_liu'],
  )
  assert.deepEqual(
    r.resolved.map((x) => (x.kind === 'timeline' ? x.kind : `${x.kind}:${(x as { id: string }).id}`)),
    [
      'timeline',
      'path:tavern_s1__p_char_liu',
      'cut:tavern_s1__c_1',
      'cut:tavern_s1__c_2',
      'line:tavern_s1__l_1',
      'line:tavern_s1__l_2',
    ],
  )
})

test('duration sets the timeline length; cutting fixture lines short is refused', () => {
  const s = script()
  s.duration = '300f'
  const r = ok(applySceneScript(bare(), null, s))
  assert.equal(r.document.content.timeline.frameEnd, 299)
  assert.equal(seq(r.document, 'tavern_s1')?.clips[1].sourceFrameEnd, 299)
  s.duration = '120f'
  delete s.cuts
  delete s.script
  const f = fail(applySceneScript(bare(), null, s), 'DIRECTOR_STRUCTURE_INVALID')
  assert.ok(((f.details as { issues: DirectorIssue[] }).issues ?? []).some((i) => i.code === 'SCRIPT_OUT_OF_RANGE'))
})

test('untagged items are unchanged by an apply', () => {
  const input = bare()
  const r = ok(applySceneScript(input, null, script()))
  for (const id of ['script_zhang_wipe', 'script_liu_walk', 'script_liu_line', 'script_zhang_line']) {
    assert.deepEqual(line(r.document, id), line(input, id))
  }
  assert.deepEqual(r.document.content.nodes, input.content.nodes)
})

test('activate: false leaves another active sequence active', () => {
  const input = bare()
  input.content.editorial = {
    version: 1,
    activeSequenceId: 'mine',
    sequences: [{ id: 'mine', clips: [{ id: 'm1', cameraNodeId: 'camera_1', sourceFrameStart: 0, sourceFrameEnd: 239 }] }],
  }
  const r = ok(applySceneScript(input, null, { ...script(), activate: false }))
  assert.equal(r.document.content.editorial?.activeSequenceId, 'mine')
  assert.deepEqual(seq(r.document, 'mine'), seq(input, 'mine'))
  assert.ok(seq(r.document, 'tavern_s1'))
})

test('a script path for a character with an unowned path fails with DIRECTOR_SCRIPT_CONFLICT', () => {
  const f = fail(applySceneScript(fixture(), null, script()), 'DIRECTOR_SCRIPT_CONFLICT')
  assert.deepEqual(f.details, { clipId: 'wpath_liu', characterId: 'char_liu' })
})

test('a relative target naming a character whose path comes later warns TARGET_RESOLVED_BEFORE_ITS_PATH', () => {
  const s = script()
  s.paths = [
    { id: 'liu', character: '铁头刘', waypoints: [{ id: 'stop', target: { relation: 'front', of: '掌柜', distance: 1 } }] },
    { id: 'zhang', character: '掌柜', waypoints: [{ id: 'z1', x: 3, z: 1.5 }] },
  ]
  const r = ok(applySceneScript(bare(), null, s))
  const w = r.warnings.filter((x) => x.code === 'TARGET_RESOLVED_BEFORE_ITS_PATH')
  assert.equal(w.length, 1, JSON.stringify(r.warnings))
  assert.equal(w[0].index, 0)
  assert.equal((w[0] as { waypoint?: number }).waypoint, 0)

  s.paths = [...(s.paths as unknown[])].reverse()
  const r2 = ok(applySceneScript(bare(), null, s))
  assert.equal(r2.warnings.filter((x) => x.code === 'TARGET_RESOLVED_BEFORE_ITS_PATH').length, 0)
})

test('a script line overlapping an untagged line in the same lane fails with DIRECTOR_STRUCTURE_INVALID', () => {
  const s = script()
  s.script = [{ id: 'clash', character: '铁头刘', kind: 'dialogue', text: '喂！', start: 3.6, end: 4.2 }]
  const f = fail(applySceneScript(bare(), null, s), 'DIRECTOR_STRUCTURE_INVALID')
  const codes = ((f.details as { issues: DirectorIssue[] }).issues ?? []).map((i) => i.code)
  assert.ok(codes.includes('SCRIPT_LANE_OVERLAP'), JSON.stringify(codes))
})

test('bad script shapes fail with DIRECTOR_EDIT_INVALID', () => {
  fail(applySceneScript(bare(), null, { ...script(), scriptId: 'a.b' }), 'DIRECTOR_EDIT_INVALID')
  fail(applySceneScript(bare(), null, { ...script(), scriptId: 'x'.repeat(41) }), 'DIRECTOR_EDIT_INVALID')
  fail(applySceneScript(bare(), null, { ...script(), foo: 1 }), 'DIRECTOR_EDIT_INVALID')
  fail(applySceneScript(bare(), null, null), 'DIRECTOR_EDIT_INVALID')
  const dup = script()
  dup.script = [
    { id: 'x', character: '铁头刘', kind: 'dialogue', text: 'a', start: 7.5, end: 8 },
    { id: 'x', character: '掌柜', kind: 'dialogue', text: 'b', start: 8.625, end: 9 },
  ]
  fail(applySceneScript(bare(), null, dup), 'DIRECTOR_EDIT_INVALID')
  const badLine = script()
  badLine.script = [{ id: 'y', character: '铁头刘', kind: 'dialogue', text: 'a', start: 7.5, end: 8, mood: 'x' }]
  fail(applySceneScript(bare(), null, badLine), 'DIRECTOR_EDIT_INVALID')
  const badLocal = script()
  badLocal.script = [{ id: 'a b', character: '铁头刘', kind: 'dialogue', text: 'a', start: 7.5, end: 8 }]
  fail(applySceneScript(bare(), null, badLocal), 'DIRECTOR_EDIT_INVALID')
})

test('items without an id warn SCRIPT_ITEM_ID_MISSING with their index; items with ids do not', () => {
  const r = ok(applySceneScript(bare(), null, script()))
  const missing = r.warnings.filter((w) => w.code === 'SCRIPT_ITEM_ID_MISSING')
  const lineWarnings = missing.filter((w) => w.message.includes('tavern_s1__l_'))
  assert.deepEqual(lineWarnings.map((w) => w.index), [0, 1])
  assert.ok(lineWarnings[0].message.includes('tavern_s1__l_1'))
  assert.ok(missing.some((w) => w.message.includes('tavern_s1__c_1')))

  const s = script()
  ;(s.paths as Record<string, unknown>[])[0].id = 'liu'
  ;(s.cuts as Record<string, unknown>[]).forEach((c, k) => (c.id = `c${k + 1}`))
  ;(s.script as Record<string, unknown>[]).forEach((c, k) => (c.id = `l${k + 1}`))
  const r2 = ok(applySceneScript(bare(), null, s))
  assert.equal(r2.warnings.filter((w) => w.code === 'SCRIPT_ITEM_ID_MISSING').length, 0)
  assert.ok(line(r2.document, 'tavern_s1__l_l1'))
  assert.ok(paths(r2.document).some((p) => p.id === 'tavern_s1__p_liu'))
  assert.deepEqual(seq(r2.document, 'tavern_s1')?.clips.map((c) => c.id), ['tavern_s1__c_c1', 'tavern_s1__c_c2'])
})

// ---------------------------------------------------------------- re-apply

function first(): Ok {
  return ok(applySceneScript(bare(), null, script()))
}

const pathOf = (d: DirectorDocument) => paths(d).find((c) => c.id === 'tavern_s1__p_char_liu')

test('the director barrel exports the scene script', async () => {
  const barrel = await import('../index')
  assert.equal(barrel.applySceneScript, applySceneScript)
  assert.equal(barrel.ownedHash, ownedHash)
  assert.equal(barrel.stableStringify, stableStringify)
})

test('re-applying the same script is idempotent (also through JSON)', () => {
  const r1 = first()
  const r2 = ok(applySceneScript(r1.document, null, script()))
  assert.deepEqual(r2.document, r1.document)
  assert.deepEqual(r2.skipped, [])
  assert.deepEqual(r2.removed, [])
  assert.deepEqual(r2.written, [])
  assert.deepEqual(r2.owned, r1.owned)
  const r3 = ok(applySceneScript(JSON.parse(JSON.stringify(r1.document)) as DirectorDocument, null, script()))
  assert.deepEqual(r3.document, r1.document)
})

test('a changed script updates its own items and removes the ones it no longer lists', () => {
  const r1 = first()
  const s = script()
  const l = s.script as Record<string, unknown>[]
  l[0].text = '掌柜的，换一壶好酒！'
  s.script = [l[0]]
  const r2 = ok(applySceneScript(r1.document, null, s))
  assert.equal(line(r2.document, 'tavern_s1__l_1')?.text, '掌柜的，换一壶好酒！')
  assert.equal(line(r2.document, 'tavern_s1__l_2'), undefined)
  assert.deepEqual(r2.removed, ['tavern_s1__l_2'])
  assert.deepEqual(r2.written, ['tavern_s1__l_1'])
  assert.deepEqual(pathOf(r2.document), pathOf(r1.document))
  assert.deepEqual(seq(r2.document, 'tavern_s1'), seq(r1.document, 'tavern_s1'))
  assert.deepEqual(r2.owned.lines, ['tavern_s1__l_1'])
})

test('untagged script clips and untagged sequences survive every re-apply unchanged', () => {
  const input = bare()
  const mineSeq = { id: 'mine', name: 'Mine', clips: [{ id: 'm1', cameraNodeId: 'camera_1', sourceFrameStart: 0, sourceFrameEnd: 239 }] }
  input.content.editorial = { version: 1, activeSequenceId: 'mine', sequences: [structuredClone(mineSeq)] }
  let d = input
  for (const variant of [script(), { ...script(), script: [] }, script(), { ...script(), cuts: [] }]) {
    d = ok(applySceneScript(d, null, variant)).document
    assert.deepEqual(line(d, 'script_zhang_wipe'), line(input, 'script_zhang_wipe'))
    assert.deepEqual(seq(d, 'mine'), mineSeq)
  }
  assert.equal(seq(d, 'tavern_s1'), undefined, 'cuts: [] removes the owned sequence')
  assert.equal(d.content.editorial?.activeSequenceId, 'mine')
})

test('dropping all cuts removes the owned sequence and an editorial left without sequences', () => {
  const r1 = first()
  const s = script()
  delete s.cuts
  const r2 = ok(applySceneScript(r1.document, null, s))
  assert.equal('editorial' in r2.document.content, false)
  assert.deepEqual(r2.removed, ['tavern_s1__c_1', 'tavern_s1__c_2', 'tavern_s1'])
  assert.equal(r2.owned.sequenceId, null)
})

test('a Studio edit of the owned cuts is kept and skipped; force restores the script cuts', () => {
  const r1 = first()
  const edited = structuredClone(r1.document)
  const clips = seq(edited, 'tavern_s1')?.clips as DirectorCut[]
  clips[0].sourceFrameEnd = 100
  clips[1].sourceFrameStart = 101
  const r2 = ok(applySceneScript(edited, null, script()))
  assert.deepEqual(seq(r2.document, 'tavern_s1'), seq(edited, 'tavern_s1'))
  assert.deepEqual(r2.skipped, [{ kind: 'cuts', id: 'tavern_s1', reason: 'edited-outside-script' }])
  assert.equal(r2.resolved.filter((x) => x.kind === 'cut').length, 0)
  assert.deepEqual(r2.owned.cuts, ['tavern_s1__c_1', 'tavern_s1__c_2'])
  const r3 = ok(applySceneScript(edited, null, script(), { force: true }))
  assert.deepEqual(seq(r3.document, 'tavern_s1'), seq(r1.document, 'tavern_s1'))
  assert.deepEqual(r3.skipped, [])
  assert.deepEqual(r3.document, r1.document)
})

test('a Studio edit of the owned path is kept and skipped; force overwrites it', () => {
  const r1 = first()
  const edited = structuredClone(r1.document)
  const p = pathOf(edited) as WaypointPathClip
  p.waypoints[0].x = 1.5
  const r2 = ok(applySceneScript(edited, null, script()))
  assert.deepEqual(pathOf(r2.document), p)
  assert.deepEqual(r2.skipped, [{ kind: 'path', id: 'tavern_s1__p_char_liu', reason: 'edited-outside-script' }])
  assert.equal(r2.resolved.filter((x) => x.kind === 'path').length, 0)
  assert.deepEqual(r2.owned.paths, ['tavern_s1__p_char_liu'])
  const r3 = ok(applySceneScript(edited, null, script(), { force: true }))
  assert.deepEqual(pathOf(r3.document), pathOf(r1.document))
  assert.deepEqual(r3.written, ['tavern_s1__p_char_liu'])
})

test('an edited owned line the script no longer lists is kept and skipped; force removes it', () => {
  const r1 = first()
  const edited = structuredClone(r1.document)
  const l2 = line(edited, 'tavern_s1__l_2') as ScriptClip
  l2.text = '马上来！'
  const s = script()
  s.script = [(s.script as unknown[])[0]]
  const r2 = ok(applySceneScript(edited, null, s))
  assert.deepEqual(line(r2.document, 'tavern_s1__l_2'), l2)
  assert.deepEqual(r2.skipped, [{ kind: 'line', id: 'tavern_s1__l_2', reason: 'edited-outside-script' }])
  assert.deepEqual(r2.removed, [])
  const r3 = ok(applySceneScript(edited, null, s, { force: true }))
  assert.equal(line(r3.document, 'tavern_s1__l_2'), undefined)
  assert.deepEqual(r3.removed, ['tavern_s1__l_2'])
  assert.deepEqual(r3.skipped, [])
})

test('moving the target re-resolves the relative stop on re-apply (D-12)', () => {
  const r1 = first()
  const moved = structuredClone(r1.document)
  const zhang = moved.content.nodes.find((n) => n.id === 'char_zhang')
  assert.ok(zhang)
  zhang.transform.position.x = 4
  const r2 = ok(applySceneScript(moved, null, script()))
  const p = pathOf(r2.document) as WaypointPathClip
  assert.equal(Math.round(p.waypoints[0].x * 1000) / 1000, 3)
  assert.deepEqual(r2.skipped, [])
  assert.deepEqual(r2.written, ['tavern_s1__p_char_liu'])
  assert.equal(tag(p)?.written, ownedHash(p))
})

test('an owned line the user deleted in Studio stays deleted; force recreates it', () => {
  const r1 = first()
  const gone = structuredClone(r1.document)
  gone.content.timeline.animation.scriptClips = lines(gone).filter((c) => c.id !== 'tavern_s1__l_1')
  const deleted = [{ id: 'tavern_s1__l_1', by: 'studio' as const }]
  const r2 = ok(applySceneScript(gone, null, script(), { deleted }))
  assert.equal(line(r2.document, 'tavern_s1__l_1'), undefined)
  assert.deepEqual(r2.skipped, [{ kind: 'line', id: 'tavern_s1__l_1', reason: 'deleted-in-studio' }])
  assert.deepEqual(r2.removed, [])
  assert.deepEqual(r2.recreated, [])
  assert.deepEqual(r2.document, gone)
  const r3 = ok(applySceneScript(gone, null, script(), { deleted, force: true }))
  assert.deepEqual(line(r3.document, 'tavern_s1__l_1'), line(r1.document, 'tavern_s1__l_1'))
  assert.deepEqual(r3.recreated, ['tavern_s1__l_1'])
  assert.deepEqual(r3.skipped, [])
})

test('a line the script dropped earlier is re-added by a later apply (tombstoned id recreated)', () => {
  const r1 = first()
  const s = script()
  s.script = [(s.script as unknown[])[0]]
  const r2 = ok(applySceneScript(r1.document, null, s))
  assert.deepEqual(r2.removed, ['tavern_s1__l_2'])
  const r3 = ok(applySceneScript(r2.document, null, script(), { deleted: [{ id: 'tavern_s1__l_2', by: 'cli' }] }))
  assert.deepEqual(line(r3.document, 'tavern_s1__l_2'), line(r1.document, 'tavern_s1__l_2'))
  assert.deepEqual(r3.recreated, ['tavern_s1__l_2'])
  assert.deepEqual(r3.skipped, [])
})

// ---------------------------------------------------------------- cameras (3.1)

const nodeOf = (d: DirectorDocument, id: string): DraftNode | undefined => d.content.nodes.find((n) => n.id === id)
const framingOf = (n: DraftNode | undefined) =>
  (n as { director?: { framing?: { request: Record<string, unknown> } } } | undefined)?.director?.framing

/** A script with one framed close-up camera and a cut on it. */
function camScript(): Record<string, unknown> {
  return {
    scriptId: 'tavern_s1',
    duration: 10,
    cameras: [{ id: 'cam_cu', name: '掌柜特写', subject: '掌柜', size: 'close', side: 'front-left' }],
    cuts: [
      { id: 'wide', camera: 'camera_1', start: 0, end: '119f', shot: { size: 'wide' } },
      { id: 'cu', camera: 'cam_cu', start: 5, shot: { size: 'close' } },
    ],
  }
}

function camFirst(): Ok {
  return ok(applySceneScript(bare(), null, camScript()))
}

describe('camera script', () => {
  test('a script camera is created, framed at its first cut and tagged with the script id', () => {
    const r = camFirst()
    const cam = nodeOf(r.document, 'cam_cu')
    assert.ok(cam, 'camera node')
    assert.equal(cam.type, 'camera')
    assert.equal(cam.name, '掌柜特写')
    assert.equal(tag(cam)?.scriptId, 'tavern_s1')
    assert.equal(tag(cam)?.written, ownedHash(cam))
    assert.deepEqual(framingOf(cam)?.request, { subjects: ['char_zhang'], size: 'close', at: 120, side: 'front-left' })
    assert.deepEqual(r.owned.cameras, ['cam_cu'])
    const item = r.resolved.find((x) => x.kind === 'camera')
    assert.ok(item && item.kind === 'camera')
    assert.equal(item.id, 'cam_cu')
    assert.equal(item.created, true)
    assert.equal(item.at.frame, 120)
    assert.ok(r.written.includes('cam_cu'))
    assert.deepEqual(r.skipped, [])
    assert.deepEqual(
      (seq(r.document, 'tavern_s1')?.clips as DirectorCut[]).map((c) => c.cameraNodeId),
      ['camera_1', 'cam_cu'],
    )
    // solved after the cuts exist
    const kinds = r.resolved.map((x) => x.kind)
    assert.ok(kinds.lastIndexOf('cut') < kinds.indexOf('camera'), kinds.join(','))
  })

  test('re-applying the same camera script writes nothing', () => {
    const r1 = camFirst()
    const r2 = ok(applySceneScript(r1.document, null, camScript()))
    assert.deepEqual(r2.document, r1.document)
    assert.deepEqual(r2.written, [])
    assert.deepEqual(r2.skipped, [])
    const item = r2.resolved.find((x) => x.kind === 'camera')
    assert.ok(item && item.kind === 'camera' && item.created === false)
    const r3 = ok(applySceneScript(JSON.parse(JSON.stringify(r1.document)) as DirectorDocument, null, camScript()))
    assert.deepEqual(r3.written, [])
  })

  test('an existing untagged camera with the script id is refused with DIRECTOR_SCRIPT_CONFLICT', () => {
    const doc = bare()
    const cam = structuredClone(nodeOf(doc, 'camera_1') as DraftNode)
    cam.id = 'cam_cu'
    cam.name = 'My cam'
    doc.content.nodes.push(cam)
    const f = fail(applySceneScript(doc, null, camScript()), 'DIRECTOR_SCRIPT_CONFLICT')
    assert.match(f.message, /cam_cu/)
    assert.match(f.message, /director frame/)
    assert.match(f.message, /new id/)
    const named = bare()
    ;(nodeOf(named, 'camera_1') as DraftNode).name = 'cam_cu'
    fail(applySceneScript(named, null, camScript()), 'DIRECTOR_SCRIPT_CONFLICT')
  })

  test('a camera moved in Studio is kept and skipped; force re-solves it', () => {
    const r1 = camFirst()
    const edited = structuredClone(r1.document)
    ;(nodeOf(edited, 'cam_cu') as DraftNode).transform.position.x += 1
    const r2 = ok(applySceneScript(edited, null, camScript()))
    assert.deepEqual(nodeOf(r2.document, 'cam_cu'), nodeOf(edited, 'cam_cu'))
    assert.deepEqual(r2.skipped, [{ kind: 'camera', id: 'cam_cu', reason: 'edited-outside-script' }])
    assert.equal(r2.resolved.filter((x) => x.kind === 'camera').length, 0)
    assert.deepEqual(r2.owned.cameras, ['cam_cu'])
    const r3 = ok(applySceneScript(edited, null, camScript(), { force: true }))
    assert.deepEqual(nodeOf(r3.document, 'cam_cu'), nodeOf(r1.document, 'cam_cu'))
    assert.deepEqual(r3.written, ['cam_cu'])
    assert.deepEqual(r3.skipped, [])
  })

  test('a camera deleted in Studio is not recreated; force recreates it', () => {
    const r1 = camFirst()
    const gone = structuredClone(r1.document)
    gone.content.nodes = gone.content.nodes.filter((n) => n.id !== 'cam_cu')
    const s = seq(gone, 'tavern_s1') as EditSequence
    s.clips = s.clips.filter((c) => c.cameraNodeId !== 'cam_cu') // Studio prunes the cuts of a deleted camera
    const deleted = [{ id: 'cam_cu', by: 'studio' as const }]
    const r2 = ok(applySceneScript(gone, null, camScript(), { deleted }))
    assert.equal(nodeOf(r2.document, 'cam_cu'), undefined)
    assert.deepEqual(r2.skipped, [
      { kind: 'camera', id: 'cam_cu', reason: 'deleted-in-studio' },
      { kind: 'cuts', id: 'tavern_s1', reason: 'edited-outside-script' },
    ])
    assert.deepEqual(r2.document, gone)
    assert.deepEqual(r2.owned.cameras, [])
    const r3 = ok(applySceneScript(gone, null, camScript(), { deleted, force: true }))
    assert.deepEqual(r3.document, r1.document)
    assert.deepEqual(r3.recreated, ['cam_cu'])
    assert.deepEqual(r3.skipped, [])
    // a cut list Studio did not prune would put a script cut on the deleted camera: refused, never a dangling cut
    const unpruned = structuredClone(r1.document)
    unpruned.content.nodes = unpruned.content.nodes.filter((n) => n.id !== 'cam_cu')
    const f = fail(applySceneScript(unpruned, null, { ...camScript(), title: 'x' }, { deleted }), 'DIRECTOR_SCRIPT_CONFLICT')
    assert.match(f.message, /deleted in Studio/)
  })

  test('a camera dropped from the script stays unchanged with a SCRIPT_CAMERA_DROPPED warning', () => {
    const r1 = camFirst()
    const s = camScript()
    s.cameras = []
    s.cuts = [{ id: 'wide', camera: 'camera_1', start: 0, shot: { size: 'wide' } }]
    const r2 = ok(applySceneScript(r1.document, null, s))
    assert.deepEqual(nodeOf(r2.document, 'cam_cu'), nodeOf(r1.document, 'cam_cu'))
    const w = r2.warnings.filter((x) => x.code === 'SCRIPT_CAMERA_DROPPED')
    assert.equal(w.length, 1)
    assert.equal(w[0].nodeId, 'cam_cu')
    assert.deepEqual(r2.owned.cameras, [])
    assert.ok(!r2.written.includes('cam_cu'))
  })

  test('bad camera items fail with DIRECTOR_EDIT_INVALID naming kind camera and the index', () => {
    const extra = camScript()
    extra.cameras = [{ id: 'cam_cu', subject: '掌柜', size: 'close' }, { id: 'cam_b', subject: '掌柜', size: 'close', zoom: 2 }]
    const f = fail(applySceneScript(bare(), null, extra), 'DIRECTOR_EDIT_INVALID')
    assert.deepEqual(f.details, { section: 'cameras', index: 1, kind: 'camera' })
    const size = camScript()
    size.cameras = [{ id: 'cam_cu', subject: '掌柜', size: 'huge' }]
    const g = fail(applySceneScript(bare(), null, size), 'DIRECTOR_EDIT_INVALID')
    assert.deepEqual(g.details, { section: 'cameras', kind: 'camera', index: 0 })
    for (const bad of [
      { subject: '掌柜', size: 'close' },
      { id: 'a b', subject: '掌柜', size: 'close' },
      { id: 'c', size: 'close' },
      { id: 'c', subject: '掌柜', size: 'close', lens: '50' },
      { id: 'c', subject: '掌柜', size: 'close', shoulder: 'left' },
    ]) {
      fail(applySceneScript(bare(), null, { ...camScript(), cameras: [bad] }), 'DIRECTOR_EDIT_INVALID')
    }
    fail(applySceneScript(bare(), null, { ...camScript(), cameras: {} }), 'DIRECTOR_EDIT_INVALID')
    const dup = camScript()
    dup.cameras = [{ id: 'cam_cu', subject: '掌柜', size: 'close' }, { id: 'cam_cu', subject: '铁头刘', size: 'full' }]
    fail(applySceneScript(bare(), null, dup), 'DIRECTOR_EDIT_INVALID')
    const who = camScript()
    who.cameras = [{ id: 'cam_cu', subject: '店小二', size: 'close' }]
    const h = fail(applySceneScript(bare(), null, who), 'DIRECTOR_TARGET_NOT_FOUND')
    assert.equal((h.details as { kind?: string; index?: number }).kind, 'camera')
    assert.equal((h.details as { kind?: string; index?: number }).index, 0)
  })

  test('a locked script camera is refused with DIRECTOR_CAMERA_LOCKED', () => {
    const r1 = camFirst()
    const locked = structuredClone(r1.document)
    ;(nodeOf(locked, 'cam_cu') as DraftNode).locked = true
    const f = fail(applySceneScript(locked, null, camScript()), 'DIRECTOR_CAMERA_LOCKED')
    assert.equal((f.details as { nodeId?: string }).nodeId, 'cam_cu')
  })

  test('owned.cameras appears only when the script has a cameras section', () => {
    assert.equal('cameras' in first().owned, false)
    const s = script()
    s.cameras = []
    assert.deepEqual(ok(applySceneScript(bare(), null, s)).owned.cameras, [])
  })
})

// ---------------------------------------------------------------- cut moves (3.1)

const FOLLOW = 'tavern_s1__c_f__move'
const PUSH = 'tavern_s1__c_cu__move'
const camClip = (d: DirectorDocument, id: string): DirectorMoveClip | undefined =>
  (d.content.timeline.animation.cameraMotionClips ?? []).find((c: CameraMotionClip) => c.id === id) as DirectorMoveClip | undefined

/** Camera position baked on frame clip.frameStart + k. */
function camAt(c: CameraMotionClip, k: number) {
  const v = (suffix: string) => c.motion.curves.find((cv) => cv.id.endsWith(`:${suffix}`))!.keyframes[k].value
  return { x: v('px'), y: v('py'), z: v('pz') }
}

/** Follow 铁头刘 from behind at 2 m while he walks, then push in on 掌柜; all in one script. */
function moveScript(): Record<string, unknown> {
  return {
    scriptId: 'tavern_s1',
    duration: 10,
    cameras: [
      { id: 'cam_follow', subject: '铁头刘', size: 'full', side: 'behind' },
      { id: 'cam_cu', subject: '掌柜', size: 'close', side: 'front-left' },
    ],
    paths: [{ id: 'liu', character: '铁头刘', waypoints: [{ id: 'bar', x: 2, z: 0 }] }],
    cuts: [
      {
        id: 'f',
        camera: 'cam_follow',
        start: 0,
        end: '95f',
        shot: { size: 'full', move: 'follow' },
        move: { subject: '铁头刘', side: 'behind', distance: 2 },
      },
      { id: 'cu', camera: 'cam_cu', start: '96f', shot: { size: 'close', move: 'push-in' }, move: { to: 'extreme-close' } },
    ],
  }
}

function moveFirst(): Ok {
  return ok(applySceneScript(bare(), null, moveScript()))
}

const cutOf = (d: DirectorDocument, id: string) => (seq(d, 'tavern_s1')?.clips as DirectorCut[]).find((c) => c.id === id)

describe('camera script moves', () => {
  test('a script cut move compiles to a clip tagged with the script id', () => {
    const r = moveFirst()
    const c = camClip(r.document, FOLLOW)
    assert.ok(c, 'follow clip')
    assert.equal(c.director.scriptId, 'tavern_s1')
    assert.equal(c.director.cutId, 'tavern_s1__c_f')
    assert.equal(c.target.nodeId, 'cam_follow')
    assert.deepEqual([c.frameStart, c.frameEnd], [0, 95])
    assert.deepEqual(cutOf(r.document, 'tavern_s1__c_f')?.director?.move, { subject: 'char_liu', side: 'behind', distance: 2 })
    assert.equal(camClip(r.document, PUSH)?.director.scriptId, 'tavern_s1')
    assert.ok(r.written.includes(FOLLOW) && r.written.includes(PUSH), r.written.join(','))
    assert.deepEqual(
      (r.moves ?? []).map((m) => [m.clipId, m.status]),
      [
        [FOLLOW, 'written'],
        [PUSH, 'written'],
      ],
    )
  })

  test('the follow bakes the path the same script writes (paths compile before moves)', () => {
    const r1 = moveFirst()
    const s = moveScript()
    s.paths = [{ id: 'liu', character: '铁头刘', waypoints: [{ id: 'bar', x: -3, z: 4 }] }]
    const r2 = ok(applySceneScript(r1.document, null, s))
    assert.ok(r2.written.includes('tavern_s1__p_liu') && r2.written.includes(FOLLOW), r2.written.join(','))
    const k = 47
    const liu = createSubjectSampler(r2.document, null).pose('char_liu', k)
    assert.ok(liu)
    assert.ok(liu.z > 1, `walker moves along +z on the new path (z ${liu.z})`)
    const cam = camAt(camClip(r2.document, FOLLOW)!, k)
    const gap = Math.hypot(cam.x - liu.x, cam.z - liu.z)
    assert.ok(Math.abs(gap - 2) < 0.75, `camera ${gap.toFixed(3)} m from the walker at mid-cut`)
    assert.ok(cam.z < liu.z && Math.abs(cam.x - liu.x) < 0.5, 'straight behind a walker heading +z')
    // the first apply followed the old path (heading +x along z = 0)
    const old = camAt(camClip(r1.document, FOLLOW)!, k)
    assert.ok(Math.abs(old.z) < 0.5, `old follow stays on z = 0 (z ${old.z})`)
    assert.notEqual(camClip(r2.document, FOLLOW)!.director.inputs, camClip(r1.document, FOLLOW)!.director.inputs)
  })

  test('re-applying the move script writes nothing and reports every move unchanged', () => {
    const r1 = moveFirst()
    const r2 = ok(applySceneScript(r1.document, null, moveScript()))
    assert.deepEqual(r2.document, r1.document)
    assert.deepEqual(r2.written, [])
    assert.deepEqual(r2.skipped, [])
    assert.deepEqual(
      (r2.moves ?? []).map((m) => m.status),
      ['unchanged', 'unchanged'],
    )
  })

  test('a move clip trimmed in Studio is kept and skipped (kind move); force regenerates it', () => {
    const r1 = moveFirst()
    const edited = structuredClone(r1.document)
    camClip(edited, FOLLOW)!.frameEnd -= 10
    const r2 = ok(applySceneScript(edited, null, moveScript()))
    assert.deepEqual(camClip(r2.document, FOLLOW), camClip(edited, FOLLOW))
    assert.deepEqual(r2.skipped, [{ kind: 'move', id: FOLLOW, reason: 'edited-outside-script' }])
    assert.deepEqual(r2.written, [])
    const r3 = ok(applySceneScript(edited, null, moveScript(), { force: true }))
    assert.deepEqual(camClip(r3.document, FOLLOW), camClip(r1.document, FOLLOW))
    assert.deepEqual(r3.written, [FOLLOW])
    assert.deepEqual(r3.skipped, [])
    assert.deepEqual(r3.document, r1.document)
  })

  test('a cut changed to static drops its unedited move clip and lists it in removed', () => {
    const r1 = moveFirst()
    const s = moveScript()
    const cuts = s.cuts as Record<string, unknown>[]
    cuts[1] = { id: 'cu', camera: 'cam_cu', start: '96f', shot: { size: 'close', move: 'static' } }
    const r2 = ok(applySceneScript(r1.document, null, s))
    assert.equal(camClip(r2.document, PUSH), undefined)
    assert.deepEqual(r2.removed, [PUSH])
    assert.ok(r2.written.includes('tavern_s1__c_cu'))
    assert.deepEqual(camClip(r2.document, FOLLOW), camClip(r1.document, FOLLOW))
  })

  test('a follow without subject on a camera with no framing subject fails DIRECTOR_MOVE_SUBJECT_REQUIRED', () => {
    const s = moveScript()
    s.cuts = [
      { id: 'w', camera: 'camera_1', start: 0, end: '47f', shot: { size: 'wide' } },
      { id: 'f', camera: 'camera_1', start: '48f', shot: { size: 'full', move: 'follow' } },
    ]
    const f = fail(applySceneScript(bare(), null, s), 'DIRECTOR_MOVE_SUBJECT_REQUIRED')
    assert.deepEqual(f.details, { section: 'cuts', kind: 'cut', index: 1, cutId: 'tavern_s1__c_f' })
    // a framed script camera lends its framing subject
    s.cuts = [{ id: 'f', camera: 'cam_follow', start: 0, shot: { size: 'full', move: 'follow' } }]
    const r = ok(applySceneScript(bare(), null, s))
    assert.equal(camClip(r.document, FOLLOW)?.director.subject, 'char_liu')
  })

  test('--force reaches only the script cuts: an edited clip of a cut the script does not own stays skipped', () => {
    // a targeted cut list (not the script's) with a follow clip the user trimmed in Studio
    const e = applyDirectorEdits(fixture(), null, [
      { op: 'cuts', cuts: [{ camera: '主相机', start: 0, shot: { size: 'full', move: 'follow' }, move: { subject: '铁头刘' } }] },
    ])
    assert.ok(e.ok, JSON.stringify(e))
    const d0 = e.document
    camClip(d0, 'cut_1__move')!.frameEnd -= 10
    const s = moveScript()
    delete s.paths // the fixture's own (untagged) path for 铁头刘 stays
    const r1 = ok(applySceneScript(d0, null, s))
    assert.deepEqual(r1.skipped, [{ kind: 'move', id: 'cut_1__move', reason: 'edited-outside-script' }])
    assert.deepEqual(camClip(r1.document, 'cut_1__move'), camClip(d0, 'cut_1__move'))
    const scriptClip = camClip(r1.document, FOLLOW)
    assert.ok(scriptClip)
    const edited = structuredClone(r1.document)
    camClip(edited, FOLLOW)!.frameEnd -= 5
    const r2 = ok(applySceneScript(edited, null, s, { force: true }))
    assert.deepEqual(camClip(r2.document, FOLLOW), scriptClip)
    assert.deepEqual(camClip(r2.document, 'cut_1__move'), camClip(d0, 'cut_1__move'))
    assert.deepEqual(r2.skipped, [{ kind: 'move', id: 'cut_1__move', reason: 'edited-outside-script' }])
    assert.deepEqual(r2.written, [FOLLOW])
  })

  test('a script without cameras or moves reports no moves', () => {
    const r = first()
    assert.equal('moves' in r, false)
    assert.equal(r.document.content.timeline.animation.cameraMotionClips?.length ?? 0, 0)
  })
})

// ---------------------------------------------------------------- cast: identity colours (D-09, D-14)

describe('scene script cast', () => {
  const nodeColor = (d: DirectorDocument, id: string) =>
    (d.content.nodes.find((n) => n.id === id) as { director?: Record<string, unknown> }).director?.color as
      | Record<string, unknown>
      | undefined
  const castScript = (cast: unknown[] = [{ character: '铁头刘', color: 'green' }, { character: '掌柜', color: '#e0379b' }]) => ({
    ...script(),
    cast,
  })

  test('first apply writes owned colours; re-apply unchanged changes nothing', () => {
    const r1 = ok(applySceneScript(bare(), null, castScript()))
    const liu = nodeColor(r1.document, 'char_liu')
    assert.deepEqual({ ...liu, written: undefined }, { hex: '#1E9E46', name: 'green', scriptId: 'tavern_s1', written: undefined })
    assert.equal(liu?.written, ownedHash({ hex: '#1E9E46', name: 'green', scriptId: 'tavern_s1' }))
    assert.equal(nodeColor(r1.document, 'char_zhang')?.hex, '#E0379B')
    assert.equal(nodeColor(r1.document, 'char_zhang')?.name, 'pink')
    assert.ok(r1.written.includes('char_liu') && r1.written.includes('char_zhang'), JSON.stringify(r1.written))
    assert.deepEqual(r1.owned.cast, ['char_liu', 'char_zhang'])
    assert.deepEqual(r1.skipped, [])

    const r2 = ok(applySceneScript(r1.document, null, castScript()))
    assert.equal(stableStringify(r2.document), stableStringify(r1.document))
    assert.deepEqual(r2.skipped, [])
    assert.ok(!r2.written.includes('char_liu'), JSON.stringify(r2.written))
  })

  test('a colour changed by the character op is kept and skipped; force overwrites it', () => {
    const r1 = ok(applySceneScript(bare(), null, castScript()))
    const edited = applyDirectorEdits(r1.document, null, [{ op: 'character', character: 'char_liu', color: 'navy' }])
    assert.ok(edited.ok)
    const r2 = ok(applySceneScript(edited.document, null, castScript()))
    assert.deepEqual(nodeColor(r2.document, 'char_liu'), { hex: '#1E2F8C', name: 'navy' })
    assert.deepEqual(r2.skipped, [{ kind: 'cast', id: 'char_liu', reason: 'edited-outside-script' }])
    assert.deepEqual(r2.owned.cast, ['char_zhang'])

    // a hand-edited owned colour (hash mismatch) is skipped too
    const hand = structuredClone(r1.document)
    nodeColor(hand, 'char_zhang')!.hex = '#FF0000'
    const r3 = ok(applySceneScript(hand, null, castScript()))
    assert.deepEqual(r3.skipped, [{ kind: 'cast', id: 'char_zhang', reason: 'edited-outside-script' }])
    assert.equal(nodeColor(r3.document, 'char_zhang')?.hex, '#FF0000')

    const r4 = ok(applySceneScript(edited.document, null, castScript(), { force: true }))
    assert.equal(stableStringify(nodeColor(r4.document, 'char_liu')), stableStringify(nodeColor(r1.document, 'char_liu')))
    assert.deepEqual(r4.skipped, [])
  })

  test('a character dropped from cast loses its owned colour; no cast section leaves colours alone', () => {
    const r1 = ok(applySceneScript(bare(), null, castScript()))
    const r2 = ok(applySceneScript(r1.document, null, castScript([{ character: '掌柜', color: 'pink' }])))
    assert.equal(nodeColor(r2.document, 'char_liu'), undefined)
    assert.deepEqual(r2.owned.cast, ['char_zhang'])
    const r3 = ok(applySceneScript(r1.document, null, script()))
    assert.equal(stableStringify(r3.document.content.nodes), stableStringify(r1.document.content.nodes))
    assert.equal('cast' in r3.owned, false)
  })

  test('bad cast entries are refused', () => {
    const cases: unknown[] = [
      'green',
      [{ character: '铁头刘' }],
      [{ character: '铁头刘', color: 'orange' }],
      [{ character: '铁头刘', color: 'blue', extra: 1 }],
      [{ character: '铁头刘', color: 'blue' }, { character: 'char_liu', color: 'red' }],
    ]
    for (const cast of cases) {
      const f = fail(applySceneScript(bare(), null, { ...script(), cast }), 'DIRECTOR_EDIT_INVALID')
      assert.match(f.message, /cast/)
    }
    fail(applySceneScript(bare(), null, { ...script(), cast: [{ character: 'camera_1', color: 'blue' }] }), 'DIRECTOR_TARGET_NOT_FOUND')
  })
})

describe('scene script lock (05.1 D-04)', () => {
  test('lock locks set nodes, is idempotent, never unlocks, and is left out when absent', () => {
    const doc = JSON.parse(readFileSync(join(dirname(FIXTURE), 'director-export-scene.json'), 'utf8')) as DirectorDocument
    const counter = doc.content.nodes.find((n) => n.id === 'counter') as DraftNode
    const child = (id: string) => ({ ...structuredClone(counter), id, name: id, parentId: 'bench' }) as DraftNode
    const extra = [
      { id: 'bench', type: 'group', name: 'bench', visible: true, locked: false, transform: structuredClone(counter.transform),
        group: { appearance: { color: '#ccc' }, kind: 'table' } },
      child('bench_a'),
      child('bench_b'),
      { id: 'stool', type: 'prop', name: '凳子', visible: true, locked: false, transform: structuredClone(counter.transform) },
    ] as unknown as DraftNode[]
    doc.content.nodes.push(...extra)
    const lockedIds = (d: DirectorDocument) => d.content.nodes.filter((n) => n.locked === true).map((n) => n.id).sort()
    const props = ['bench_a', 'bench_b', 'counter', 'door', 'stool']

    const r1 = ok(applySceneScript(doc, null, { scriptId: 'set_s1', lock: { allProps: true } }))
    assert.deepEqual(lockedIds(r1.document), props)
    const lockItem = r1.resolved.find((x) => x.kind === 'lock') as Extract<(typeof r1.resolved)[number], { kind: 'lock' }>
    assert.equal(lockItem.locked, true)
    assert.deepEqual(lockItem.nodes.map((n) => n.id).sort(), props)
    for (const id of props) assert.ok(r1.written.includes(id), JSON.stringify(r1.written))
    assert.deepEqual(lockedIds(doc), [], 'input not mutated')

    const r2 = ok(applySceneScript(r1.document, null, { scriptId: 'set_s1', lock: { allProps: true } }))
    assert.equal(stableStringify(r2.document), stableStringify(r1.document))
    assert.equal(r2.resolved.some((x) => x.kind === 'lock'), false)
    assert.deepEqual(r2.written.filter((id) => props.includes(id)), [])

    const r3 = ok(applySceneScript(doc, null, { scriptId: 'set_s1', lock: { nodes: ['柜台', '全景'] } }))
    assert.deepEqual(lockedIds(r3.document), ['cam_master', 'counter'])

    // no lock section: the locks stay as they are (never owned, never unlocked)
    const r4 = ok(applySceneScript(r1.document, null, { scriptId: 'set_s1' }))
    assert.deepEqual(lockedIds(r4.document), props)

    for (const lock of [{ allProps: true, extra: 1 }, {}, { allProps: 'yes' }, { nodes: [] }, { nodes: 'door' }, [true]]) {
      const f = fail(applySceneScript(doc, null, { scriptId: 'set_s1', lock }), 'DIRECTOR_EDIT_INVALID')
      assert.equal((f.details as { section?: string }).section, 'lock', JSON.stringify(lock))
    }
    const nf = fail(applySceneScript(doc, null, { scriptId: 'set_s1', lock: { nodes: ['nope'] } }), 'DIRECTOR_TARGET_NOT_FOUND')
    assert.equal((nf.details as { section?: string }).section, 'lock')
    // a camera of this script cannot be locked by it (the next apply would refuse the locked owned camera)
    const own = { scriptId: 'set_s1', cameras: [{ id: 'cam_master', size: 'wide', subject: '掌柜' }], lock: { nodes: ['全景'] } }
    assert.match(fail(applySceneScript(doc, null, own), 'DIRECTOR_EDIT_INVALID').message, /camera of this script/)
  })
})
