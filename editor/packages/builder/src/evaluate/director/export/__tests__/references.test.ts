// Topview Director: reference bindings and per-segment <Picture N> numbering (EXP-03, D-10). Wave 0 tests on the
// export fixture (04-02): scene ref_cccccccccccc, 铁头刘 ref_aaaaaaaaaaaa, 掌柜 ref_bbbbbbbbbbbb. Segments come from
// planSegments on the fixture cuts (H3: [c1] [c2] [c3 + c4]).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { DirectorDocument, DraftNode } from '../../../../contract/types'
import { planPlates } from '../plates'
import { GENERIC_PROFILE, H3_PROFILE } from '../profiles'
import { numberBundleReferences, referenceBindings, segmentPictures } from '../references'
import type { ReferenceBinding, SegmentPicturesResult } from '../references'
import { planSegments } from '../segments'
import { compileShotList } from '../shotList'
import type { Shot } from '../shotList'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)

const load = (): DirectorDocument => JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
const SCENE = 'ref_cccccccccccc'
const LIU_REF = 'ref_aaaaaaaaaaaa'
const ZHANG_REF = 'ref_bbbbbbbbbbbb'
const LIU = 'tietou_liu'
const ZHANG = 'zhanggui'

function shotsOf(doc: DirectorDocument): Shot[] {
  const r = compileShotList(doc, null)
  if (!r.ok) throw new Error(r.message)
  return r.shots
}

const DOC = load()
const SHOTS = shotsOf(DOC)
const BINDINGS = referenceBindings(DOC)

/** The H3 segments of the fixture as shot lists. */
function segmentShots(shots: Shot[]): Shot[][] {
  const plan = planSegments(shots.map((s) => ({ cutId: s.cutId, frames: s.frames })), H3_PROFILE, { fps: 24 })
  if (!plan.ok) throw new Error(plan.message)
  return plan.segments.map((seg) => seg.cutIds.map((id) => shots.find((s) => s.cutId === id)!))
}

function pictures(r: SegmentPicturesResult) {
  if (!r.ok) throw new Error(`expected pictures, got ${r.code}: ${r.message}`)
  return r
}

const nodeOf = (doc: DirectorDocument, id: string) =>
  doc.content.nodes.find((n) => n.id === id) as DraftNode & { director?: Record<string, unknown> }

describe('reference bindings', () => {
  test('scene references first (stored order), then nodes in node order; file and description copied', () => {
    assert.deepEqual(BINDINGS, [
      { id: SCENE, file: 'ref_cccccccccccc.jpg', description: 'a dim wooden tavern interior', bind: { type: 'scene', nodeId: null } },
      { id: LIU_REF, file: 'ref_aaaaaaaaaaaa.png', description: 'a stocky bald man in a grey robe', bind: { type: 'character', nodeId: LIU } },
      { id: ZHANG_REF, file: 'ref_bbbbbbbbbbbb.png', description: 'an old innkeeper with a thin grey beard', bind: { type: 'character', nodeId: ZHANG } },
    ])
  })

  test('malformed bindings are ignored without throwing; props bind as prop', () => {
    const doc = load()
    ;(doc.content as unknown as { director: { references: unknown[] } }).director.references.push(
      { id: 'ref_nofile' }, null, 'x', { file: 'a.png' },
    )
    delete (nodeOf(doc, ZHANG).director!.reference as Record<string, unknown>).file
    doc.content.nodes.unshift({
      id: 'jar', type: 'prop', name: '酒坛',
      director: { reference: { id: 'ref_dddddddddddd', file: 'ref_dddddddddddd.png', description: 'a clay wine jar' } },
    } as unknown as DraftNode)
    const b = referenceBindings(doc)
    assert.deepEqual(b.map((x) => [x.id, x.bind.type, x.bind.nodeId]), [
      [SCENE, 'scene', null],
      ['ref_dddddddddddd', 'prop', 'jar'],
      [LIU_REF, 'character', LIU],
    ])
    const noDirector = load()
    delete (noDirector.content as unknown as { director?: unknown }).director
    assert.deepEqual(referenceBindings(noDirector).map((x) => x.id), [LIU_REF, ZHANG_REF])
  })
})

describe('bundle numbering', () => {
  test('scene first, then first visible frame across all shots, then node order', () => {
    const refs = numberBundleReferences(BINDINGS, SHOTS)
    assert.deepEqual(refs.map((r) => [r.n, r.id]), [[1, SCENE], [2, LIU_REF], [3, ZHANG_REF]])
    assert.equal(refs[1].description, 'a stocky bald man in a grey robe')
  })

  test('bindings never visible are kept last, in binding order', () => {
    const doc = load()
    doc.content.nodes.unshift({
      id: 'jar', type: 'prop', name: '酒坛',
      director: { reference: { id: 'ref_dddddddddddd', file: 'ref_dddddddddddd.png', description: 'a clay wine jar' } },
    } as unknown as DraftNode)
    const b = referenceBindings(doc)
    assert.equal(b[1].id, 'ref_dddddddddddd', 'jar comes first in node order')
    // the shots of the original fixture never see the jar
    const refs = numberBundleReferences(b, SHOTS)
    assert.deepEqual(refs.map((r) => r.id), [SCENE, LIU_REF, ZHANG_REF, 'ref_dddddddddddd'])
    assert.deepEqual(refs.map((r) => r.n), [1, 2, 3, 4])
  })

  test('first visible frame beats node order', () => {
    // swap node order: 掌柜 before 铁头刘; 铁头刘 is still seen first (frame 0 vs 144)
    const doc = load()
    const i = doc.content.nodes.findIndex((n) => n.id === LIU)
    const [liu] = doc.content.nodes.splice(i, 1)
    doc.content.nodes.push(liu)
    const b = referenceBindings(doc)
    assert.deepEqual(b.map((x) => x.id), [SCENE, ZHANG_REF, LIU_REF])
    assert.deepEqual(numberBundleReferences(b, SHOTS).map((r) => r.id), [SCENE, LIU_REF, ZHANG_REF])
  })
})

describe('segment pictures (D-10)', () => {
  const SEGMENTS = segmentShots(SHOTS)

  test('the fixture plans three segments: [c1] [c2] [c3 + c4]', () => {
    assert.deepEqual(SEGMENTS.map((s) => s.map((sh) => sh.index)), [[1], [2], [3, 4]])
  })

  test('segment 1 (follow cut): scene <Picture 1>, 铁头刘 <Picture 2>; 掌柜 is not in frame', () => {
    const r = pictures(segmentPictures(1, SEGMENTS[0], BINDINGS, H3_PROFILE))
    assert.deepEqual(r.pictures, [
      { n: 1, picture: '<Picture 1>', refId: SCENE, bind: { type: 'scene', nodeId: null } },
      { n: 2, picture: '<Picture 2>', refId: LIU_REF, bind: { type: 'character', nodeId: LIU } },
    ])
    assert.deepEqual(r.warnings, [])
  })

  test('segment 2 (wide): both characters, seen from the same frame -> node order', () => {
    const r = pictures(segmentPictures(2, SEGMENTS[1], BINDINGS, H3_PROFILE))
    assert.deepEqual(r.pictures.map((p) => [p.n, p.refId]), [[1, SCENE], [2, LIU_REF], [3, ZHANG_REF]])
  })

  test('segment 3 (OTS + close-up): numbering restarts at 1, refs in first-visible order', () => {
    const r = pictures(segmentPictures(3, SEGMENTS[2], BINDINGS, H3_PROFILE))
    assert.deepEqual(r.pictures.map((p) => [p.picture, p.refId]), [
      ['<Picture 1>', SCENE], ['<Picture 2>', LIU_REF], ['<Picture 3>', ZHANG_REF],
    ])
    // only the close-up: 掌柜 alone after the scene
    const close = pictures(segmentPictures(3, [SEGMENTS[2][1]], BINDINGS, H3_PROFILE))
    assert.deepEqual(close.pictures.map((p) => [p.n, p.refId]), [[1, SCENE], [2, ZHANG_REF]])
  })

  test('the profile refSyntax builds the label', () => {
    const r = pictures(segmentPictures(1, SEGMENTS[0], BINDINGS, { ...H3_PROFILE, refSyntax: '[image {n}]' }))
    assert.deepEqual(r.pictures.map((p) => p.picture), ['[image 1]', '[image 2]'])
  })

  test('more than maxRefs refuses with EXPORT_REFS_OVER_LIMIT naming the segment', () => {
    const doc = load()
    const shot: Shot = structuredClone(SEGMENTS[0][0])
    for (let i = 0; i < 9; i++) {
      const id = `liu_clone_${i}`
      const clone = structuredClone(nodeOf(doc, LIU))
      clone.id = id
      clone.director!.reference = { id: `ref_clone${i}`, file: `ref_clone${i}.png`, description: `clone ${i}` }
      doc.content.nodes.push(clone)
      shot.visible.push({ ...shot.visible[0], nodeId: id, firstFrame: 10 + i })
    }
    const bindings = referenceBindings(doc)
    assert.equal(bindings.filter((b) => b.bind.type === 'character').length, 11)
    // 10 bound visible characters + the scene = 11 pictures > 9
    const r = segmentPictures(4, [shot], bindings, H3_PROFILE)
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.code, 'EXPORT_REFS_OVER_LIMIT')
    assert.match(r.message, /segment 4/)
    assert.equal(r.details.segmentIndex, 4)
    assert.equal(r.details.needed, 11)
    assert.equal(r.details.maxRefs, 9)
    assert.deepEqual(r.details.refIds, [SCENE, LIU_REF, ...Array.from({ length: 9 }, (_, i) => `ref_clone${i}`)])

    // the generic profile (maxRefs null) never refuses
    const g = pictures(segmentPictures(4, [shot], bindings, GENERIC_PROFILE))
    assert.equal(g.pictures.length, 11)
    assert.equal(g.pictures[10].picture, '<Picture 11>')
  })

  test('a visible character without a binding is warned, not refused', () => {
    const doc = load()
    delete nodeOf(doc, ZHANG).director!.reference
    const bindings: ReferenceBinding[] = referenceBindings(doc)
    const shots = segmentShots(shotsOf(doc))
    const r = pictures(segmentPictures(3, shots[2], bindings, H3_PROFILE))
    assert.deepEqual(r.pictures.map((p) => p.refId), [SCENE, LIU_REF])
    assert.equal(r.warnings.length, 1)
    assert.equal(r.warnings[0].code, 'CHARACTER_REFERENCE_MISSING')
    assert.equal(r.warnings[0].nodeId, ZHANG)
    assert.ok(r.warnings[0].cutId.endsWith('_c3'), 'first cut of the segment where 掌柜 is seen')
    // segment 1 never sees 掌柜: no warning
    assert.deepEqual(pictures(segmentPictures(1, shots[0], bindings, H3_PROFILE)).warnings, [])
  })

  test('deterministic', () => {
    assert.deepEqual(segmentPictures(3, SEGMENTS[2], BINDINGS, H3_PROFILE), segmentPictures(3, SEGMENTS[2], BINDINGS, H3_PROFILE))
    assert.deepEqual(referenceBindings(load()), BINDINGS)
  })
})

describe('plate pictures (D-15, 04-17): scene refs, then plates (cut order, then frame), then characters/props', () => {
  const loadSet = (): DirectorDocument =>
    JSON.parse(readFileSync(join(dirname(FIXTURE), 'director-export-set-scene.json'), 'utf8')) as DirectorDocument
  const SET = loadSet()
  const SET_SHOTS = shotsOf(SET)
  const SET_SEGMENTS = segmentShots(SET_SHOTS)
  const PLATES = planPlates(SET, null, SET_SHOTS, 'auto')
  const WITH_SCENE = referenceBindings(SET)
  const BARE = WITH_SCENE.filter((b) => b.bind.type !== 'scene')
  const ids = (r: SegmentPicturesResult) => pictures(r).pictures.map((p) => p.plateId ?? p.refId)

  test('segment 1 = 3 follow plates + 铁头刘 (plates first); segment 3 = OTS + push-in plates + both characters', () => {
    const s1 = pictures(segmentPictures(1, SET_SEGMENTS[0], BARE, H3_PROFILE, PLATES))
    assert.deepEqual(s1.pictures, [
      { n: 1, picture: '<Picture 1>', plateId: 'plate_cam_follow_f0', bind: { type: 'plate', cameraNodeId: 'cam_follow', frame: 0 } },
      { n: 2, picture: '<Picture 2>', plateId: 'plate_cam_follow_f71', bind: { type: 'plate', cameraNodeId: 'cam_follow', frame: 71 } },
      { n: 3, picture: '<Picture 3>', plateId: 'plate_cam_follow_f143', bind: { type: 'plate', cameraNodeId: 'cam_follow', frame: 143 } },
      { n: 4, picture: '<Picture 4>', refId: LIU_REF, bind: { type: 'character', nodeId: LIU } },
    ])
    assert.deepEqual(ids(segmentPictures(2, SET_SEGMENTS[1], BARE, H3_PROFILE, PLATES)), ['plate_cam_master_f144', LIU_REF, ZHANG_REF])
    assert.deepEqual(ids(segmentPictures(3, SET_SEGMENTS[2], BARE, H3_PROFILE, PLATES)), [
      'plate_cam_ots_f276', 'plate_cam_cu_zhang_f300', LIU_REF, ZHANG_REF,
    ])
  })

  test('a scene reference goes before the plates; without plates the numbering is unchanged', () => {
    assert.deepEqual(ids(segmentPictures(1, SET_SEGMENTS[0], WITH_SCENE, H3_PROFILE, PLATES)), [
      SCENE, 'plate_cam_follow_f0', 'plate_cam_follow_f71', 'plate_cam_follow_f143', LIU_REF,
    ])
    for (let i = 0; i < 3; i++) {
      const none = planPlates(SET, null, SET_SHOTS, 'none')
      assert.deepEqual(
        segmentPictures(i + 1, SET_SEGMENTS[i], WITH_SCENE, H3_PROFILE, none),
        segmentPictures(i + 1, SET_SEGMENTS[i], WITH_SCENE, H3_PROFILE),
      )
    }
  })

  test('a plate shared by two cuts of one segment is one picture', () => {
    const doc = loadSet()
    const seq = doc.content.editorial!.sequences.find((s) => s.id === doc.content.editorial!.activeSequenceId)!
    seq.clips.find((c) => c.id.endsWith('_c3'))!.cameraNodeId = 'cam_master'
    const shots = shotsOf(doc)
    const plates = planPlates(doc, null, shots, 'auto')
    assert.deepEqual(ids(segmentPictures(9, [shots[1], shots[2]], BARE, H3_PROFILE, plates)), ['plate_cam_master_f144', LIU_REF, ZHANG_REF])
  })

  test('10 pictures (scene refs + 6 plates + characters) refuse with EXPORT_REFS_OVER_LIMIT naming the plates', () => {
    const extra = [...WITH_SCENE.slice(0, 1), { ...WITH_SCENE[0], id: 'ref_scene2', file: 'ref_scene2.png' }, ...BARE]
    // one segment over the whole cut list: 2 scene refs + 6 plates + 2 characters
    assert.equal(pictures(segmentPictures(1, SET_SHOTS, WITH_SCENE, H3_PROFILE, PLATES)).pictures.length, 9)
    const r = segmentPictures(1, SET_SHOTS, extra, H3_PROFILE, PLATES)
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.code, 'EXPORT_REFS_OVER_LIMIT')
    assert.equal(r.details.needed, 10)
    assert.equal(r.details.maxRefs, 9)
    assert.deepEqual(r.details.refIds, [SCENE, 'ref_scene2', LIU_REF, ZHANG_REF])
    assert.deepEqual(r.details.plateIds, PLATES.plates.map((p) => p.id))
    assert.ok(r.message.includes('--plates first or none'), r.message)
    // without plates the same bindings fit
    assert.equal(pictures(segmentPictures(1, SET_SHOTS, extra, H3_PROFILE)).pictures.length, 4)
  })
})
