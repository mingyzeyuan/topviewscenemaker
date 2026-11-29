// Topview Director: environment plate planning (D-15 part 1, RESEARCH-ADDENDUM Q3). Wave 0 tests on the set fixture
// (04-16: export fixture + tavern set + setting): frame rule auto / first / none, the turn and lateral table on
// synthetic camera poses, dedupe per camera pose, the anchor, the profile field and the plan's plates and stills.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { DirectorDocument } from '../../../../contract/types'
import type { CameraView } from '../../geometry'
import { buildExportPlan } from '../exportPlan'
import type { ExportOptions, ExportPlan } from '../exportPlan'
import { cameraTravel, cutPlateFrames, planPlates } from '../plates'
import type { PlateRule } from '../plates'
import { GENERIC_PROFILE, H3_PROFILE, mergeProfile } from '../profiles'
import { compileShotList } from '../shotList'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(
  HERE, '..', '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures',
)
const loadSet = (): DirectorDocument =>
  JSON.parse(readFileSync(join(FIXTURES, 'director-export-set-scene.json'), 'utf8')) as DirectorDocument
const loadExport = (): DirectorDocument =>
  JSON.parse(readFileSync(join(FIXTURES, 'director-export-scene.json'), 'utf8')) as DirectorDocument

const C = (c: string) => `phase31_camera__c_${c}`

function plates(doc: DirectorDocument, rule: PlateRule) {
  const list = compileShotList(doc, null)
  if (!list.ok) throw new Error(list.message)
  return planPlates(doc, null, list.shots, rule)
}

/** h3 unless the options name a profile (04-25: the default is the neutral generic profile). */
function plan(opts?: ExportOptions, doc: DirectorDocument = loadSet()): ExportPlan & { segments: NonNullable<ExportPlan['segments']> } {
  const r = buildExportPlan(doc, null, { profile: 'h3', ...opts })
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
  return r as ExportPlan & { segments: NonNullable<ExportPlan['segments']> }
}

/** Put cut `cutId` on another camera (the cut list stays one continuous take). */
function recut(doc: DirectorDocument, cutId: string, cameraNodeId: string): DirectorDocument {
  const seq = doc.content.editorial!.sequences.find((s) => s.id === doc.content.editorial!.activeSequenceId)!
  seq.clips.find((c) => c.id === C(cutId))!.cameraNodeId = cameraNodeId
  return doc
}

function view(position: [number, number, number], forward: [number, number, number], fovDeg = 40): CameraView {
  const [x, y, z] = forward
  const l = Math.hypot(x, y, z)
  return {
    position: { x: position[0], y: position[1], z: position[2] },
    forward: { x: x / l, y: y / l, z: z / l },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    fovDeg,
    aspect: 16 / 9,
  }
}

const yaw = (deg: number): [number, number, number] => [Math.sin((deg * Math.PI) / 180), 0, -Math.cos((deg * Math.PI) / 180)]
const framesOf = (s: number, e: number, a: CameraView, b: CameraView) => cutPlateFrames(s, e, a, b, 'auto').map((x) => [x.frame, x.role])

describe('plate frame rule (turn / lateral table)', () => {
  test('static, small turn and a dolly along the view -> 1 plate (first frame)', () => {
    const a = view([0, 1.6, 0], yaw(0))
    assert.deepEqual(framesOf(10, 40, a, a), [[10, 'first']])
    assert.deepEqual(framesOf(10, 40, a, view([0.3, 1.6, 0], yaw(9))), [[10, 'first']])
    const dolly = view([0, 1.6, -3], yaw(0), 20)
    assert.deepEqual(cameraTravel(a, dolly), { turnDeg: 0, lateral: 0, travel: 3 })
    assert.deepEqual(framesOf(10, 40, a, dolly), [[10, 'first']], 'zoom and travel along the view are ignored')
  })

  test('turn < 30 deg and lateral < 2 m -> first + last; otherwise first + middle + last', () => {
    const a = view([0, 1.6, 0], yaw(0))
    assert.deepEqual(framesOf(10, 40, a, view([0, 1.6, 0], yaw(10.5))), [[10, 'first'], [40, 'last']])
    assert.deepEqual(framesOf(10, 40, a, view([0.6, 1.6, 0], yaw(0))), [[10, 'first'], [40, 'last']])
    assert.deepEqual(framesOf(10, 40, a, view([1.9, 1.6, -1], yaw(29))), [[10, 'first'], [40, 'last']])
    assert.deepEqual(framesOf(10, 41, a, view([0, 1.6, 0], yaw(30.5))), [[10, 'first'], [25, 'middle'], [41, 'last']])
    assert.deepEqual(framesOf(10, 41, a, view([2.1, 1.6, 0], yaw(0))), [[10, 'first'], [25, 'middle'], [41, 'last']])
  })

  test("rule 'first' and one-frame cuts give the first frame only", () => {
    const a = view([0, 1.6, 0], yaw(0))
    const b = view([5, 1.6, 0], yaw(90))
    assert.deepEqual(cutPlateFrames(10, 40, a, b, 'first'), [{ frame: 10, role: 'first' }])
    assert.deepEqual(cutPlateFrames(7, 7, a, b, 'auto'), [{ frame: 7, role: 'first' }])
  })
})

describe('planPlates on the set fixture', () => {
  test('auto: follow 3 (f0/f71/f143), master 1 (f144), OTS 1 (f276), push-in 1 (f300) = 6; anchor = master', () => {
    const r = plates(loadSet(), 'auto')
    assert.deepEqual(r.plates, [
      { id: 'plate_cam_follow_f0', cameraNodeId: 'cam_follow', frame: 0, role: 'first', cutIds: [C('c1')] },
      { id: 'plate_cam_follow_f71', cameraNodeId: 'cam_follow', frame: 71, role: 'middle', cutIds: [C('c1')] },
      { id: 'plate_cam_follow_f143', cameraNodeId: 'cam_follow', frame: 143, role: 'last', cutIds: [C('c1')] },
      { id: 'plate_cam_master_f144', cameraNodeId: 'cam_master', frame: 144, role: 'first', cutIds: [C('c2')] },
      { id: 'plate_cam_ots_f276', cameraNodeId: 'cam_ots', frame: 276, role: 'first', cutIds: [C('c3')] },
      { id: 'plate_cam_cu_zhang_f300', cameraNodeId: 'cam_cu_zhang', frame: 300, role: 'first', cutIds: [C('c4')] },
    ])
    assert.equal(r.anchor, 'plate_cam_master_f144')
    assert.deepEqual(r.byCut, {
      [C('c1')]: ['plate_cam_follow_f0', 'plate_cam_follow_f71', 'plate_cam_follow_f143'],
      [C('c2')]: ['plate_cam_master_f144'],
      [C('c3')]: ['plate_cam_ots_f276'],
      [C('c4')]: ['plate_cam_cu_zhang_f300'],
    })
    // the export fixture (no set) plans the same plates: the set blocks no camera
    assert.deepEqual(plates(loadExport(), 'auto'), r)
  })

  test('first: 1 per cut (4); none: no plates, no anchor', () => {
    const first = plates(loadSet(), 'first')
    assert.deepEqual(first.plates.map((p) => [p.id, p.role]), [
      ['plate_cam_follow_f0', 'first'], ['plate_cam_master_f144', 'first'], ['plate_cam_ots_f276', 'first'], ['plate_cam_cu_zhang_f300', 'first'],
    ])
    assert.equal(first.anchor, 'plate_cam_master_f144')
    assert.deepEqual(plates(loadSet(), 'none'), { plates: [], anchor: null, byCut: {} })
  })

  test('dedupe: two static cuts on the same camera pose share one plate listing both cuts', () => {
    const r = plates(recut(loadSet(), 'c3', 'cam_master'), 'auto')
    assert.equal(r.plates.length, 5)
    const master = r.plates.find((p) => p.cameraNodeId === 'cam_master')!
    assert.deepEqual(master, { id: 'plate_cam_master_f144', cameraNodeId: 'cam_master', frame: 144, role: 'first', cutIds: [C('c2'), C('c3')] })
    assert.deepEqual(r.byCut[C('c3')], ['plate_cam_master_f144'])
    assert.ok(!r.plates.some((p) => p.frame === 276))
  })

  test('anchor: the widest horizontal fov among static cuts, ties to the earlier cut; not a moving cut', () => {
    // c2 moved to the OTS camera: OTS (hfov 48) is the widest static cut; the push-in (hfov 28) and follow are not static
    const ots = plates(recut(loadSet(), 'c2', 'cam_ots'), 'auto')
    assert.equal(ots.anchor, 'plate_cam_ots_f144')
    assert.deepEqual(ots.plates.find((p) => p.id === 'plate_cam_ots_f144')!.cutIds, [C('c2'), C('c3')])
    // the follow camera (hfov 46) is wider than the push-in but it moves: with only moving cuts left the widest wins
    const moving = recut(recut(loadSet(), 'c2', 'cam_follow'), 'c3', 'cam_cu_zhang')
    const r = plates(moving, 'auto')
    assert.ok(r.anchor?.startsWith('plate_cam_follow_f'), r.anchor ?? 'null')
  })
})

describe('plateFrames profile field and plan plates', () => {
  test('profile: h3 auto, generic auto (04-25); mergeProfile validates plateFrames', () => {
    assert.equal(H3_PROFILE.plateFrames, 'auto')
    assert.equal(GENERIC_PROFILE.plateFrames, 'auto')
    const ok = mergeProfile(H3_PROFILE, { plateFrames: 'first' })
    assert.ok(ok.ok && ok.profile.plateFrames === 'first' && ok.overridden.includes('plateFrames'))
    for (const bad of ['none', 'all', 3, null]) {
      const r = mergeProfile(H3_PROFILE, { plateFrames: bad })
      assert.ok(!r.ok && r.code === 'EXPORT_PROFILE_INVALID' && r.details.field === 'plateFrames', String(bad))
    }
  })

  test('plan: plates {rule, items, anchor}; one still per plate at the segment size with characters hidden', () => {
    const p = plan()
    assert.equal(p.plates.rule, 'auto')
    assert.equal(p.plates.items.length, 6)
    assert.equal(p.plates.anchor, 'plate_cam_master_f144')
    assert.deepEqual(p.videoJob.stills, p.plates.items.map((it) => ({
      file: `plates/${it.id}.png`, frame: it.frame, cameraNodeId: it.cameraNodeId, hideCharacters: true, width: 896, height: 512,
    })))
    assert.deepEqual(p.sizes.segment, { width: 896, height: 512 })
    assert.ok(!p.warnings.some((w) => w.code === 'PLATE_SETTING_EMPTY'), 'the set fixture has setting text')
  })

  test('options.plates beats the profile; generic defaults to auto (04-25); bad values refuse', () => {
    assert.equal(plan({ plates: 'first' }).plates.items.length, 4)
    assert.equal(plan({ profile: 'generic' }).plates.rule, 'auto')
    assert.equal(plan({ profile: 'generic', plates: 'first' }).plates.items.length, 4)
    assert.equal(plan({ profile: 'generic', plates: 'auto' }).plates.items.length, 6)
    assert.equal(plan({ profileOverride: { plateFrames: 'first' } }).plates.items.length, 4)
    assert.equal(plan({ profileOverride: { plateFrames: 'first' }, plates: 'auto' }).plates.items.length, 6)
    for (const bad of ['all', 1, 'AUTO']) {
      const r = buildExportPlan(loadSet(), null, { plates: bad } as unknown as ExportOptions)
      assert.ok(!r.ok && r.code === 'EXPORT_PROFILE_INVALID' && r.details.field === 'plates', String(bad))
    }
  })

  test("none: plates {rule: 'none', items: [], anchor: null}, no stills key, no warning", () => {
    const none = plan({ plates: 'none' })
    assert.deepEqual(none.plates, { rule: 'none', items: [], anchor: null })
    assert.ok(!('stills' in none.videoJob))
    const bare = plan({ plates: 'none' }, loadExport())
    assert.ok(!bare.warnings.some((w) => w.code === 'PLATE_SETTING_EMPTY'))
  })

  test('PLATE_SETTING_EMPTY when plates exist and the scene has no setting text', () => {
    const p = plan({}, loadExport())
    assert.equal(p.setting, null)
    assert.deepEqual(p.warnings.filter((w) => w.code === 'PLATE_SETTING_EMPTY'), [{ code: 'PLATE_SETTING_EMPTY', plates: 6 }])
  })
})

describe("plate rule 'anchor' (D-20): one environment picture", () => {
  const ALL = ['c1', 'c2', 'c3', 'c4'].map(C)
  /** the set fixture without its bound scene reference (characters only) */
  const noSceneRef = (): DirectorDocument => {
    const doc = loadSet()
    ;(doc.content as { director?: { references?: unknown[] } }).director!.references = []
    return doc
  }

  test('anchor: plates = [the auto anchor plate] serving every cut; byCut maps every cut to it', () => {
    const r = plates(loadSet(), 'anchor')
    assert.deepEqual(r.plates, [{ id: 'plate_cam_master_f144', cameraNodeId: 'cam_master', frame: 144, role: 'first', cutIds: ALL }])
    assert.equal(r.anchor, 'plate_cam_master_f144')
    assert.deepEqual(r.byCut, Object.fromEntries(ALL.map((id) => [id, ['plate_cam_master_f144']])))
    // same anchor choice as auto
    assert.equal(plates(recut(loadSet(), 'c2', 'cam_ots'), 'anchor').anchor, plates(recut(loadSet(), 'c2', 'cam_ots'), 'auto').anchor)
  })

  test('anchor plan: one still; every segment starts with the anchor (n 1), then characters', () => {
    const p = plan({ plates: 'anchor' }, noSceneRef())
    assert.equal(p.plates.rule, 'anchor')
    assert.deepEqual(p.plates.items.map((it) => it.id), ['plate_cam_master_f144'])
    assert.deepEqual(p.videoJob.stills!.map((s) => s.file), ['plates/plate_cam_master_f144.png'])
    for (const seg of p.segments) {
      const [first, ...rest] = seg.pictures
      assert.deepEqual([first.n, first.plateId], [1, 'plate_cam_master_f144'])
      assert.ok(rest.every((x) => x.bind.type === 'character'), JSON.stringify(seg.pictures))
    }
  })

  test('scene + anchor: one segment with pictures [anchor, 铁头刘, 掌柜] (3)', () => {
    const p = plan({ plates: 'anchor', group: 'scene', max: '362f' }, noSceneRef())
    assert.equal(p.segments.length, 1)
    assert.deepEqual(p.segments[0].pictures.map((x) => x.plateId ?? x.refId), ['plate_cam_master_f144', 'ref_aaaaaaaaaaaa', 'ref_bbbbbbbbbbbb'])
    assert.deepEqual(p.segments[0].pictures.map((x) => x.n), [1, 2, 3])
  })

  test('a bound scene reference keeps its place before the anchor plate', () => {
    const p = plan({ plates: 'anchor', group: 'scene', max: '362f' })
    assert.deepEqual(p.segments[0].pictures.map((x) => x.plateId ?? x.refId), [
      'ref_cccccccccccc', 'plate_cam_master_f144', 'ref_aaaaaaaaaaaa', 'ref_bbbbbbbbbbbb',
    ])
  })

  test('mergeProfile accepts plateFrames anchor; auto / first / none unchanged', () => {
    const ok = mergeProfile(H3_PROFILE, { plateFrames: 'anchor' })
    assert.ok(ok.ok && ok.profile.plateFrames === 'anchor')
    assert.equal(plan({ profileOverride: { plateFrames: 'anchor' } }).plates.items.length, 1)
    assert.equal(plan({ plates: 'auto' }).plates.items.length, 6)
    assert.equal(plan({ plates: 'first' }).plates.items.length, 4)
    assert.equal(plan({ plates: 'none' }).plates.items.length, 0)
  })
})
