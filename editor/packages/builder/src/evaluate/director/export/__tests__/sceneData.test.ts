// Topview Director: neutral scene data (D-23, 04-25). buildSceneData through buildExportPlan on both export fixtures:
// shots in edit time (half-open), cameras, shot notes, moves, visible characters with ground positions, lines with
// speaker / tone / addressee / voice-over, characters and references, environment images, setting; identical for the
// generic and h3 profiles apart from the plate rule; deterministic; and the cross-runtime scene-data golden.
// Regenerate the golden with UPDATE_DIRECTOR_GOLDEN=1 after an intended change.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { DirectorDocument } from '../../../../contract/types'
import { buildExportPlan } from '../exportPlan'
import type { ExportOptions, ExportPlan } from '../exportPlan'
import { compileShotList } from '../shotList'
import { buildSceneData } from '../sceneData'
import { referenceBindings } from '../references'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(
  HERE, '..', '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures',
)
const GOLDEN = join(FIXTURES, 'director-scene-data.golden.json')
const load = (name: string): DirectorDocument => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as DirectorDocument
const EXPORT = 'director-export-scene.json'
const SET = 'director-export-set-scene.json'
const TAVERN = 'a dim wooden village tavern at night, lit by oil lamps'

function plan(opts: ExportOptions = {}, fixture = SET): ExportPlan {
  const r = buildExportPlan(load(fixture), null, opts)
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
  return r
}

const suffix = (id: string) => id.replace(/^phase31_camera__[cl]_/, '')
const withoutImages = ({ environmentImages: _images, ...rest }: ExportPlan['scene']) => rest

describe('buildSceneData on the set fixture (generic default)', () => {
  const scene = plan().scene

  test('header: version, kind, fps, frames, seconds, sequence, setting', () => {
    assert.equal(scene.version, 1)
    assert.equal(scene.kind, 'director-scene')
    assert.deepEqual([scene.fps, scene.frames, scene.seconds], [24, 360, 15])
    assert.deepEqual(scene.sequence, { id: 'phase31_camera', name: '铁头刘讨酒（机位与运镜）' })
    assert.equal(scene.setting, TAVERN)
  })

  test('shots: edit start/end half-open in frames and seconds, source range, cameras', () => {
    assert.deepEqual(scene.shots.map((s) => [s.index, suffix(s.cutId)]), [[1, 'c1'], [2, 'c2'], [3, 'c3'], [4, 'c4']])
    assert.deepEqual(scene.shots.map((s) => [s.start.frame, s.end.frame]), [[0, 144], [144, 276], [276, 300], [300, 360]])
    assert.deepEqual(scene.shots.map((s) => [s.start.seconds, s.end.seconds]), [[0, 6], [6, 11.5], [11.5, 12.5], [12.5, 15]])
    assert.deepEqual(scene.shots[2].source, { frameStart: 276, frameEnd: 299 })
    assert.deepEqual(scene.shots.map((s) => s.camera), [
      { id: 'cam_follow', name: '跟拍' },
      { id: 'cam_master', name: '全景' },
      { id: 'cam_ots', name: '过肩' },
      { id: 'cam_cu_zhang', name: '掌柜特写' },
    ])
  })

  test('shot notes and moves: c1 follows 铁头刘, c4 pushes in to an extreme close-up', () => {
    assert.deepEqual(scene.shots[0].shot, { size: 'medium', move: 'follow', angle: 'eye-level', intent: 'follow 铁头刘 from behind to the door' })
    assert.deepEqual(scene.shots[0].move, { kind: 'follow', subjectId: 'tietou_liu', to: null })
    assert.equal(scene.shots[1].move, null)
    assert.deepEqual(scene.shots[3].move, { kind: 'push-in', subjectId: 'zhanggui', to: 'extreme-close' })
  })

  test('visible characters: id, name, side, share, moving, ground position at the middle frame', () => {
    assert.deepEqual(scene.shots.map((s) => s.visible.map((v) => v.name)), [['铁头刘'], ['铁头刘', '掌柜'], ['铁头刘', '掌柜'], ['掌柜']])
    const liu = scene.shots[0].visible[0]
    assert.deepEqual([liu.id, liu.moving], ['tietou_liu', true])
    const ots = scene.shots[2].visible
    assert.deepEqual(ots.map((v) => [v.id, v.side, v.share, v.moving]), [
      ['tietou_liu', 'left', 1, false],
      ['zhanggui', ots[1].side, 1, false],
    ])
    for (const shot of scene.shots) {
      for (const v of shot.visible) {
        assert.ok(['left', 'center', 'right'].includes(v.side))
        assert.ok(v.share > 0 && v.share <= 1)
        for (const x of [v.position.x, v.position.z]) assert.equal(Math.round(x * 1e3) / 1e3, x)
      }
    }
    // the follow cut: 铁头刘 walks, so his middle-frame position differs from the close-up's 掌柜
    assert.notDeepEqual(liu.position, scene.shots[3].visible[0].position)
  })

  test('lines: kind, speaker, verbatim text, tone, addressee, voice-over, edit times', () => {
    const lines = scene.shots.flatMap((s) => s.lines)
    const ask = lines.find((l) => suffix(l.id) === 'ask')!
    assert.deepEqual(
      { kind: ask.kind, speaker: ask.speaker, text: ask.text, tone: ask.tone, addressee: ask.addressee, voiceOver: ask.voiceOver },
      { kind: 'dialogue', speaker: { id: 'tietou_liu', name: '铁头刘' }, text: '掌柜的，酒呢？', tone: '愤怒', addressee: { id: 'zhanggui', name: '掌柜' }, voiceOver: false },
    )
    assert.deepEqual([ask.start, ask.end], [{ frame: 276, seconds: 11.5 }, { frame: 295, seconds: 12.292 }])
    const off = lines.find((l) => suffix(l.id) === 'voice_off')!
    assert.deepEqual([off.voiceOver, off.speaker.name, off.text, off.tone, off.addressee], [true, '掌柜', '来了来了！', null, null])
    const enter = lines.find((l) => suffix(l.id) === 'enter')!
    assert.deepEqual([enter.kind, enter.text], ['action', '推门进店'])
    assert.equal(scene.shots.find((s) => s.lines.includes(ask))!.index, 3)
  })

  test('characters, scene references and environment images (relative files)', () => {
    assert.deepEqual(scene.characters, [
      {
        id: 'tietou_liu', name: '铁头刘', marker: { color: '#1F5FE0', name: 'blue' },
        reference: { id: 'ref_aaaaaaaaaaaa', file: 'refs/ref_aaaaaaaaaaaa.png', description: 'a stocky bald man in a grey robe' },
      },
      {
        id: 'zhanggui', name: '掌柜', marker: { color: '#D92B2B', name: 'red' },
        reference: { id: 'ref_bbbbbbbbbbbb', file: 'refs/ref_bbbbbbbbbbbb.png', description: 'an old innkeeper with a thin grey beard' },
      },
    ])
    assert.deepEqual(scene.sceneReferences, [{ id: 'ref_cccccccccccc', file: 'refs/ref_cccccccccccc.jpg', description: 'a dim wooden tavern interior' }])
    const p = plan()
    assert.deepEqual(scene.environmentImages.map((e) => e.id), p.plates.items.map((x) => x.id))
    assert.equal(scene.environmentImages.length, 6)
    assert.deepEqual(scene.environmentImages[0], {
      id: 'plate_cam_follow_f0', cameraNodeId: 'cam_follow', cameraName: '跟拍', frame: 0, file: 'plates/plate_cam_follow_f0.png',
      cutIds: ['phase31_camera__c_c1'],
    })
  })

  test('nothing model-specific: no <Picture, no prompt, no segment fields', () => {
    const text = JSON.stringify(scene)
    assert.ok(!text.includes('Picture'))
    assert.ok(!text.includes('prompt'))
    assert.ok(!text.includes('segment'))
  })
})

describe('buildSceneData across profiles', () => {
  test('generic and h3 give the same scene data; only environmentImages follow the plate rule', () => {
    for (const fixture of [EXPORT, SET]) {
      assert.deepEqual(plan({ profile: 'h3' }, fixture).scene, plan({}, fixture).scene, fixture)
    }
    const anchor = plan({ profile: 'h3', group: 'scene', plates: 'anchor', max: '362f' }).scene
    assert.deepEqual(withoutImages(anchor), withoutImages(plan().scene))
    assert.deepEqual(anchor.environmentImages.map((e) => e.id), ['plate_cam_master_f144'])
    assert.equal(plan({ plates: 'none' }).scene.environmentImages.length, 0)
  })

  test('the export fixture has no setting; plain JSON; deterministic', () => {
    const a = plan({}, EXPORT).scene
    assert.equal(a.setting, null)
    assert.deepEqual(JSON.parse(JSON.stringify(a)), a)
    assert.deepEqual(plan({}, EXPORT).scene, a)
  })

  test('identity colour marker (D-09): defaults in node order on both fixtures; a pinned colour changes only its marker', () => {
    for (const fixture of [EXPORT, SET]) {
      const doc = load(fixture)
      const order = doc.content.nodes.filter((n) => n.type === 'character').map((n) => n.id)
      assert.deepEqual(order, ['tietou_liu', 'zhanggui'], fixture)
      assert.deepEqual(plan({}, fixture).scene.characters.map((c) => [c.id, c.marker]), [
        ['tietou_liu', { color: '#1F5FE0', name: 'blue' }],
        ['zhanggui', { color: '#D92B2B', name: 'red' }],
      ], fixture)
    }
    const doc = load(EXPORT)
    const zhang = doc.content.nodes.find((n) => n.id === 'zhanggui') as unknown as { director: Record<string, unknown> }
    zhang.director.color = { hex: '#1E9E46', name: 'green' }
    const pinned = buildExportPlan(doc, null, {})
    assert.ok(pinned.ok)
    const before = plan({}, EXPORT).scene
    assert.deepEqual(pinned.scene.characters.map((c) => c.marker), [{ color: '#1F5FE0', name: 'blue' }, { color: '#1E9E46', name: 'green' }])
    const strip = (s: ExportPlan['scene']) => ({ ...s, characters: s.characters.map(({ marker: _m, ...c }) => c) })
    assert.deepEqual(strip(pinned.scene), strip(before), 'only the marker changed')
  })

  test('buildSceneData called directly equals plan.scene', () => {
    const doc = load(SET)
    const list = compileShotList(doc, null)
    assert.ok(list.ok)
    const p = plan()
    const direct = buildSceneData(doc, list.shots, referenceBindings(doc), p.plates.items, {
      fps: 24, setting: TAVERN, sequence: { id: list.sequenceId, name: list.sequenceName },
    })
    assert.deepEqual(direct, p.scene)
  })
})

const CASES: { name: string; fixture: string; options: ExportOptions }[] = [
  { name: 'export generic', fixture: EXPORT, options: {} },
  { name: 'export h3', fixture: EXPORT, options: { profile: 'h3' } },
  { name: 'set generic', fixture: SET, options: {} },
  { name: 'set h3 scene anchor', fixture: SET, options: { profile: 'h3', group: 'scene', plates: 'anchor', max: '362f' } },
]

test('scene-data golden: builder src builds the shared director-scene-data.golden.json', () => {
  const actual = { cases: CASES.map((c) => ({ ...c, scene: plan(c.options, c.fixture).scene })) }
  if (process.env.UPDATE_DIRECTOR_GOLDEN === '1') writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`, 'utf8')
  assert.ok(existsSync(GOLDEN), `golden missing: ${GOLDEN} (run with UPDATE_DIRECTOR_GOLDEN=1)`)
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'))
  assert.deepEqual(golden.cases.map((c: { name: string }) => c.name), CASES.map((c) => c.name))
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), golden)
})
