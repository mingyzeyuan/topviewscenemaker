// Cross-runtime export golden: `director` command 'export-plan' through the built @topview/3d-builder/evaluate dist
// must give the same plan as builder src for every golden case
// (src/evaluate/director/export/__tests__/exportPlan.test.ts writes director-export.golden.json; sceneData.test.ts writes
// director-scene-data.golden.json). 04-25 (D-23): the default plan is the neutral generic profile.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runDirector } from '../director.mjs'

const fixtureRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../agent/topview_3d_cli/contracts/director-v1/fixtures',
)

function load(name) {
  return JSON.parse(readFileSync(join(fixtureRoot, name), 'utf8'))
}

test('director export-plan: dist output equals director-export.golden.json for every case', () => {
  const golden = load('director-export.golden.json')
  assert.equal(golden.fixture, 'director-export-scene.json')
  assert.deepEqual(golden.cases.map((c) => c.name), ['h3 en ranges', 'h3 en h3-shots', 'h3 zh ranges', 'generic'])
  for (const c of golden.cases) {
    const r = runDirector({ command: 'export-plan', document: load(golden.fixture), fcurves: null, options: c.options })
    assert.equal(r.ok, true, `${c.name}: ${JSON.stringify(r).slice(0, 300)}`)
    assert.deepEqual(JSON.parse(JSON.stringify(r)), c.plan, c.name)
  }
})

test('director export-plan: dist output equals director-export-set.golden.json (set + setting fixture, 04-16)', () => {
  const golden = load('director-export-set.golden.json')
  assert.equal(golden.fixture, 'director-export-set-scene.json')
  assert.deepEqual(golden.cases.map((c) => c.name), ['h3 en ranges', 'h3 en h3-shots', 'h3 zh ranges', 'h3 en ranges scene anchor', 'generic'])
  for (const c of golden.cases) {
    const r = runDirector({ command: 'export-plan', document: load(golden.fixture), fcurves: null, options: c.options })
    assert.equal(r.ok, true, `${c.name}: ${JSON.stringify(r).slice(0, 300)}`)
    assert.deepEqual(JSON.parse(JSON.stringify(r)), c.plan, c.name)
    assert.equal(r.setting.text, 'a dim wooden village tavern at night, lit by oil lamps', c.name)
  }
  // 04-23 (D-19, D-20): one segment with every cut and the anchor plate as the one environment picture
  const scene = golden.cases[3].plan
  assert.equal(scene.group, 'scene')
  assert.equal(scene.segments.length, 1)
  assert.deepEqual([scene.segments[0].keptFrames, scene.segments[0].renderedFrames], [360, 362])
  assert.deepEqual(scene.plates.items.map((p) => p.id), ['plate_cam_master_f144'])
})

test('director export-plan: dist output equals director-scene-data.golden.json (plan.scene, both fixtures)', () => {
  const golden = load('director-scene-data.golden.json')
  assert.deepEqual(golden.cases.map((c) => c.name), ['export generic', 'export h3', 'set generic', 'set h3 scene anchor'])
  for (const c of golden.cases) {
    const r = runDirector({ command: 'export-plan', document: load(c.fixture), fcurves: null, options: c.options })
    assert.equal(r.ok, true, c.name)
    assert.deepEqual(JSON.parse(JSON.stringify(r.scene)), c.scene, c.name)
    assert.ok(!JSON.stringify(r.scene).includes('Picture'), c.name)
  }
})

test('director export-plan: the default plan is neutral (no segments, prompt or <Picture N>)', () => {
  const r = runDirector({ command: 'export-plan', document: load('director-export-set-scene.json'), fcurves: null })
  assert.equal(r.ok, true)
  assert.deepEqual([r.profile.id, r.profile.neutral, r.segments, r.prompt], ['generic', true, null, null])
  assert.deepEqual(r.videoJob.clips.map((c) => [c.file, c.frames.length]), [['whitebox.mp4', 360]])
  assert.ok(!JSON.stringify(r).includes('<Picture'))
  // 05-08 (D-09): identity colours reach the neutral plan only as scene.json markers
  assert.ok(!JSON.stringify(r).includes('<Video'))
  assert.deepEqual(r.scene.characters.map((c) => c.marker), [{ color: '#1F5FE0', name: 'blue' }, { color: '#D92B2B', name: 'red' }])
})

test('director export-plan: the plan feeds the video job shape of director-export', () => {
  const r = runDirector({ command: 'export-plan', document: load('director-export-scene.json'), fcurves: null, options: { profile: 'h3' } })
  assert.equal(r.ok, true)
  assert.deepEqual(r.videoJob.clips.map((c) => c.file), ['whitebox.mp4', 'segments/01/whitebox.mp4', 'segments/02/whitebox.mp4', 'segments/03/whitebox.mp4'])
  const pad = r.videoJob.clips[3].frames.slice(84)
  assert.deepEqual(pad.map((f) => [f.frame, f.cameraNodeId, f.holdCameraAt]), [360, 361, 362, 363, 364, 365].map((f) => [f, 'cam_cu_zhang', 359]))
})

test('director export-plan: refusals come back as { ok: false, code, message, details } (no throw)', () => {
  const document = load('director-export-scene.json')
  const tooLong = runDirector({ command: 'export-plan', document, fcurves: null, options: { profile: 'h3', max: '5s' } })
  assert.equal(tooLong.ok, false)
  assert.equal(tooLong.code, 'EXPORT_CUT_TOO_LONG')
  assert.equal(tooLong.details.cutId, 'phase31_camera__c_c1')
  assert.equal(typeof tooLong.message, 'string')

  const bad = runDirector({ command: 'export-plan', document, fcurves: null, options: { profile: 'kling' } })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'EXPORT_PROFILE_INVALID')
  assert.equal(bad.details.field, 'profile')
})

test('director export-plan: a missing document still throws DIRECTOR_DOCUMENT_MISSING', () => {
  assert.throws(() => runDirector({ command: 'export-plan', fcurves: null }), /DIRECTOR_DOCUMENT_MISSING/)
})
