// Topview Director: export plan (EXP-04, H3-01, H3-02, D-01..D-04, D-10). buildExportPlan on the export fixture
// (04-02): segments with kept/rendered/pad frames and the pad camera hold, sizes, references, prompts, warnings,
// refusals, profile overrides, the video job for 04-04's renderer, and the cross-runtime golden.
// 04-25 (D-23): the default profile is generic (neutral); the model tests below ask for h3 through the helpers, and
// 'neutral default' covers the plain plan.
// Cross-runtime golden: this test (builder src) and editor/packages/director-cli/test/director-export.test.mjs
// (built dist) compare against the same file. Regenerate with UPDATE_DIRECTOR_GOLDEN=1 after an intended change.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { DirectorDocument, DraftNode } from '../../../../contract/types'
import type { DirectorVideoJob } from '../../../../headless/directorVideo'
import { formatPromptRange } from '../../../frameRange'
import { buildExportPlan } from '../exportPlan'
import type { ExportOptions, ExportPlan, ExportVideoJob } from '../exportPlan'
import { compileSequencePrompt, nodeNamesOf } from '../prompt'
import { numberBundleReferences, referenceBindings } from '../references'
import { compileShotList } from '../shotList'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(
  HERE, '..', '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures',
)
const FIXTURE = join(FIXTURES, 'director-export-scene.json')
const GOLDEN = join(FIXTURES, 'director-export.golden.json')
const load = (): DirectorDocument => JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
// 04-16: the export fixture plus the 04-15 tavern set and content.director.setting (D-14, D-16)
const SET_FIXTURE = join(FIXTURES, 'director-export-set-scene.json')
const SET_GOLDEN = join(FIXTURES, 'director-export-set.golden.json')
const loadSet = (): DirectorDocument => JSON.parse(readFileSync(SET_FIXTURE, 'utf8')) as DirectorDocument
const TAVERN = 'a dim wooden village tavern at night, lit by oil lamps'

type Refusal = { ok: false; code: string; message: string; details: Record<string, unknown> }

/** The h3 model profile unless the options name one (non-object options pass through for the refusal tests). */
const h3 = (opts: unknown): unknown =>
  opts && typeof opts === 'object' && !Array.isArray(opts) ? { profile: 'h3', ...opts } : opts

/** Typed as a model plan (segments and prompt present); generic plans are checked field by field. */
type ModelPlan = ExportPlan & { segments: NonNullable<ExportPlan['segments']>; prompt: NonNullable<ExportPlan['prompt']> }

function plan(opts?: ExportOptions, doc: DirectorDocument = load()): ModelPlan {
  const r = buildExportPlan(doc, null, h3(opts ?? {}) as ExportOptions)
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
  return r as ModelPlan
}

function refuse(opts: unknown, doc: DirectorDocument = load()): Refusal {
  const r = buildExportPlan(doc, null, h3(opts) as ExportOptions)
  assert.equal(r.ok, false, `expected a refusal for ${JSON.stringify(opts)}`)
  return r as Refusal
}

const suffixes = (ids: string[]) => ids.map((id) => id.replace(/^phase31_camera__c_/, ''))
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

function withFps(fps: number): DirectorDocument {
  const doc = load()
  doc.content.timeline.fps = fps
  return doc
}

function nodeOf(doc: DirectorDocument, id: string): DraftNode {
  const n = doc.content.nodes.find((x) => x.id === id)
  assert.ok(n, id)
  return n
}

// The re-declared job types (layer rule: evaluate/ does not import headless/) stay assignable both ways.
const toRenderer = (job: ExportVideoJob): DirectorVideoJob => job
const fromRenderer = (job: DirectorVideoJob): ExportVideoJob => job

describe('buildExportPlan: segments and video job', () => {
  test('fixture, default options: three H3 segments with kept, rendered and pad frames', () => {
    const p = plan()
    assert.equal(p.ok, true)
    assert.equal(p.version, 1)
    assert.equal(p.fps, 24)
    assert.equal(p.aspectRatio, '16:9')
    assert.equal(p.language, 'en')
    assert.deepEqual(p.sequence, { id: 'phase31_camera', name: '铁头刘讨酒（机位与运镜）', frames: 360, seconds: 15 })
    assert.equal(p.profile.id, 'h3')
    assert.equal(p.profile.maxFrames, 243)
    assert.equal(p.profile.profileLimitFrames, 719)
    assert.deepEqual(p.profile.overridden, [])
    assert.deepEqual([p.profile.width, p.profile.height], [896, 512])
    assert.deepEqual(p.sizes, { whitebox: { width: 910, height: 512 }, segment: { width: 896, height: 512 } })

    assert.deepEqual(p.segments.map((s) => suffixes(s.cutIds)), [['c1'], ['c2'], ['c3', 'c4']])
    assert.deepEqual(p.segments.map((s) => s.dir), ['segments/01', 'segments/02', 'segments/03'])
    assert.deepEqual(p.segments.map((s) => s.keptFrames), [144, 132, 84])
    assert.deepEqual(p.segments.map((s) => s.renderedFrames), [158, 141, 90])
    assert.deepEqual(p.segments.map((s) => s.padFrames), [14, 9, 6])
    assert.deepEqual(p.segments.map((s) => s.padPastSceneEnd), [0, 0, 6])
    assert.ok(p.segments.every((s) => s.padCamera === 'hold'))
    const s3 = p.segments[2]
    assert.deepEqual(s3.source, { frameStart: 276, frameEnd: 359 })
    assert.deepEqual(s3.edit, { frameStart: 276, frameEnd: 359, range: formatPromptRange({ frameStart: 276, frameEnd: 359 }, 24) })
    const pad = p.warnings.filter((w) => w.code === 'SEGMENT_PAD_PAST_SCENE_END')
    assert.deepEqual(pad, [{ code: 'SEGMENT_PAD_PAST_SCENE_END', segmentIndex: 3, frames: 6, sceneFrameEnd: 359 }])
    assert.ok(!p.warnings.some((w) => w.code === 'SEGMENT_SHORT'))

    const bundle = p.videoJob.clips[0]
    assert.equal(bundle.file, 'whitebox.mp4')
    assert.deepEqual([bundle.width, bundle.height, bundle.fps], [910, 512, 24])
    assert.equal(bundle.bitrate, Math.round((8_000_000 * 910 * 512) / (1366 * 768)))
    assert.equal(bundle.keyFrameIntervalSeconds, 1)
    assert.equal(bundle.frames.length, 360)
    assert.deepEqual(bundle.frames.map((f) => f.frame), range(0, 359))
    assert.ok(bundle.frames.every((f) => f.holdCameraAt === undefined))
    assert.deepEqual([...new Set(bundle.frames.map((f) => f.cameraNodeId))], ['cam_follow', 'cam_master', 'cam_ots', 'cam_cu_zhang'])
  })

  test('segment clips: source frames through each cut camera, then pad frames holding the last camera', () => {
    const p = plan()
    const clips = p.videoJob.clips
    assert.deepEqual(clips.map((c) => c.file), ['whitebox.mp4', 'segments/01/whitebox.mp4', 'segments/02/whitebox.mp4', 'segments/03/whitebox.mp4'])
    const s1 = clips[1]
    assert.deepEqual([s1.width, s1.height, s1.fps], [896, 512, 24])
    assert.equal(s1.bitrate, Math.round((8_000_000 * 896 * 512) / (1366 * 768)))
    assert.equal(s1.frames.length, 158)
    assert.deepEqual(s1.frames.slice(0, 144), range(0, 143).map((frame) => ({ frame, cameraNodeId: 'cam_follow' })))
    assert.deepEqual(s1.frames.slice(144), range(144, 157).map((frame) => ({ frame, cameraNodeId: 'cam_follow', holdCameraAt: 143 })))
    assert.deepEqual(s1.tiles.map((t) => [t.index, t.file]), [[0, 'segments/01/f0.png'], [143, 'segments/01/f143.png'], [157, 'segments/01/f157.png']])

    const s3 = clips[3]
    assert.equal(s3.frames.length, 90)
    assert.deepEqual(s3.frames.slice(0, 24), range(276, 299).map((frame) => ({ frame, cameraNodeId: 'cam_ots' })))
    assert.deepEqual(s3.frames.slice(24, 84), range(300, 359).map((frame) => ({ frame, cameraNodeId: 'cam_cu_zhang' })))
    assert.deepEqual(s3.frames.slice(84), range(360, 365).map((frame) => ({ frame, cameraNodeId: 'cam_cu_zhang', holdCameraAt: 359 })))
  })

  test('tiles and sheets: per cut first/middle/last in the bundle, per segment f0/K-1/R-1', () => {
    const p = plan()
    const job = p.videoJob
    const bundle = job.clips[0]
    assert.deepEqual(bundle.tiles.slice(0, 3).map((t) => [t.index, t.file]), [
      [0, 'sheets/cut-phase31_camera__c_c1-f0.png'],
      [71, 'sheets/cut-phase31_camera__c_c1-f71.png'],
      [143, 'sheets/cut-phase31_camera__c_c1-f143.png'],
    ])
    assert.equal(bundle.tiles.length, 12)
    const cutSheets = job.sheets.filter((s) => s.file.startsWith('sheets/'))
    assert.deepEqual(cutSheets.map((s) => s.file), ['c1', 'c2', 'c3', 'c4'].map((c) => `sheets/cut-phase31_camera__c_${c}.png`))
    assert.ok(cutSheets[0].title.includes('phase31_camera__c_c1') && cutSheets[0].title.includes('跟拍') && cutSheets[0].title.includes('[0:00-0:06]'))
    assert.deepEqual(job.sheets.filter((s) => s.file.startsWith('segments/')).map((s) => s.file), ['01', '02', '03'].map((n) => `segments/${n}/sheet.png`))

    // validated job rules (04-04): unique safe relative paths, sheet tiles name tile files of the same job
    const files = [...job.clips.map((c) => c.file), ...job.clips.flatMap((c) => c.tiles.map((t) => t.file)), ...job.sheets.map((s) => s.file)]
    assert.equal(new Set(files.map((f) => f.toLowerCase())).size, files.length)
    for (const f of files) assert.match(f, /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/){0,8}[A-Za-z0-9_-][A-Za-z0-9._-]*$/, f)
    const tileFiles = new Set(job.clips.flatMap((c) => c.tiles.map((t) => t.file)))
    for (const s of job.sheets) for (const t of s.tiles) assert.ok(tileFiles.has(t), t)
    for (const c of job.clips) {
      assert.ok(Number.isInteger(c.fps) && c.width % 2 === 0 && c.height % 2 === 0 && c.width <= 4096 && c.height <= 4096)
      for (const t of c.tiles) assert.ok(t.index >= 0 && t.index < c.frames.length)
    }
    assert.deepEqual(fromRenderer(toRenderer(job)), job)
  })
})

describe('buildExportPlan: references and prompts', () => {
  test('references: bundle numbering scene, 铁头刘, 掌柜; segment pictures restart at 1', () => {
    const p = plan()
    assert.deepEqual(p.references.map((r) => [r.n, r.bind.type, r.bind.nodeId]), [[1, 'scene', null], [2, 'character', 'tietou_liu'], [3, 'character', 'zhanggui']])
    for (const s of p.segments) {
      assert.deepEqual(s.pictures.map((x) => x.n), range(1, s.pictures.length))
      assert.equal(s.pictures[0].picture, '<Picture 1>')
    }
    // h3 default plates auto (04-17): scene ref, the segment's plates, then characters
    const ids = (s: ModelPlan['segments'][number]) => s.pictures.map((x) => x.plateId ?? x.refId)
    assert.deepEqual(ids(p.segments[0]), ['ref_cccccccccccc', 'plate_cam_follow_f0', 'plate_cam_follow_f71', 'plate_cam_follow_f143', 'ref_aaaaaaaaaaaa'])
    assert.deepEqual(ids(p.segments[2]), ['ref_cccccccccccc', 'plate_cam_ots_f276', 'plate_cam_cu_zhang_f300', 'ref_aaaaaaaaaaaa', 'ref_bbbbbbbbbbbb'])
    const none = plan({ plates: 'none' })
    assert.deepEqual(none.segments[0].pictures.map((x) => x.refId), ['ref_cccccccccccc', 'ref_aaaaaaaaaaaa'])
    assert.deepEqual(none.segments[2].pictures.map((x) => x.refId), ['ref_cccccccccccc', 'ref_aaaaaaaaaaaa', 'ref_bbbbbbbbbbbb'])
  })

  test('prompts: shots carry the 04-03 per-shot text; segment style ranges by default, h3-shots on request', () => {
    const doc = load()
    const p = plan()
    const list = compileShotList(doc, null)
    assert.ok(list.ok)
    const seq = compileSequencePrompt(list.shots, numberBundleReferences(referenceBindings(doc), list.shots), { lang: 'en', fps: 24, nodes: nodeNamesOf(doc) })
    assert.equal(p.shots.length, 4)
    assert.deepEqual(p.shots.map((s) => s.prompt), seq.perShot)
    assert.deepEqual(p.shots.map(({ prompt: _prompt, ...shot }) => shot), list.shots)
    assert.deepEqual(p.prompt, { text: seq.text, words: seq.words })
    assert.ok(p.segments.every((s) => s.prompt.style === 'ranges'))
    assert.ok(p.segments[0].prompt.text.startsWith('Setting: <Picture 1>'))
    assert.ok(p.segments.every((s) => s.prompt.words > 0))

    const h3 = plan({ promptStyle: 'h3-shots' })
    assert.ok(h3.segments.every((s) => s.prompt.style === 'h3-shots'))
    assert.ok(h3.segments[2].prompt.text.startsWith('subject_definitions:'))
    assert.equal(h3.profile.promptStyle, 'ranges')
  })

  test('warnings: mixed language (not the substituted intents) and a line crossing segments', () => {
    const p = plan()
    const mixed = p.warnings.filter((w) => w.code === 'PROMPT_MIXED_LANGUAGE')
    assert.ok(mixed.length > 0)
    const fields = mixed.flatMap((w) => w.fields as string[])
    assert.ok(fields.includes('phase31_camera__l_enter.text'))
    assert.ok(fields.includes('phase31_camera__l_ask.tone'))
    assert.ok(!fields.some((f) => f.endsWith('.intent')), fields.join(', '))
    assert.ok(mixed.some((w) => w.scope === 'bundle'))
    assert.ok(mixed.some((w) => w.segmentIndex === 3))

    const crossing = p.warnings.filter((w) => w.code === 'LINE_CROSSES_SEGMENT')
    assert.deepEqual(crossing, [{ code: 'LINE_CROSSES_SEGMENT', clipId: 'phase31_camera__l_cross', cutId: 'phase31_camera__c_c2', segmentIndex: 2 }])
    assert.ok(p.warnings.some((w) => w.code === 'LINE_CROSSES_CUT'))

    const zh = plan({ lang: 'zh' })
    assert.equal(zh.language, 'zh')
    assert.ok(!zh.warnings.some((w) => w.code === 'PROMPT_MIXED_LANGUAGE'))
  })

  test('missing character reference is a warning, not a refusal', () => {
    const doc = load()
    delete (nodeOf(doc, 'zhanggui') as { director?: Record<string, unknown> }).director!.reference
    const p = plan({}, doc)
    const missing = p.warnings.filter((w) => w.code === 'CHARACTER_REFERENCE_MISSING')
    assert.ok(missing.length > 0)
    assert.ok(missing.every((w) => w.nodeId === 'zhanggui' && typeof w.segmentIndex === 'number'))
  })
})

describe('buildExportPlan: options, refusals, overrides', () => {
  test('bad options refuse with EXPORT_PROFILE_INVALID', () => {
    for (const opts of [{ profile: 'kling' }, { shortSide: 767 }, { shortSide: 128 }, { shortSide: 2162 }, { shortSide: '768' },
      { lang: 'fr' }, { promptStyle: 'x' }, { max: 'abc' }, { max: true }, 'h3', [1]]) {
      const r = refuse(opts)
      assert.equal(r.code, 'EXPORT_PROFILE_INVALID', JSON.stringify(opts))
      assert.equal(typeof r.message, 'string')
    }
    assert.equal(refuse({ shortSide: 767 }).details.field, 'shortSide')
    assert.equal(refuse({ profile: 'kling' }).details.field, 'profile')
  })

  test('planner, shot-list and reference refusals pass through with their codes', () => {
    const tooLong = refuse({ max: '5s' })
    assert.equal(tooLong.code, 'EXPORT_CUT_TOO_LONG')
    assert.equal(tooLong.details.cutId, 'phase31_camera__c_c1')
    assert.equal(tooLong.details.frames, 144)
    assert.equal(tooLong.details.maxFrames, 107)

    assert.equal(refuse({}, withFps(30)).code, 'EXPORT_FPS_UNSUPPORTED')

    const noCuts = load()
    noCuts.content.editorial!.sequences[0].clips = []
    assert.equal(refuse({}, noCuts).code, 'DIRECTOR_NO_CUTS')

    const refs = refuse({ profileOverride: { maxRefs: 2 }, plates: 'none' })
    assert.equal(refs.code, 'EXPORT_REFS_OVER_LIMIT')
    assert.equal(refs.details.segmentIndex, 2)
    // plates count too: segment 1 (scene ref + 3 plates + 铁头刘) is over 4
    const plated = refuse({ profileOverride: { maxRefs: 4 } })
    assert.equal(plated.code, 'EXPORT_REFS_OVER_LIMIT')
    assert.deepEqual([plated.details.segmentIndex, plated.details.needed], [1, 5])
  })

  test('generic profile at 30 fps: exact cut lengths, no segments, no pad frames', () => {
    const p = plan({ profile: 'generic' }, withFps(30))
    assert.equal(p.fps, 30)
    assert.equal(p.profile.id, 'generic')
    assert.equal(p.profile.maxFrames, null)
    assert.equal(p.segments, null)
    assert.deepEqual([p.sizes.segment.width, p.sizes.segment.height], [1366, 768])
    assert.deepEqual(p.videoJob.clips.map((c) => [c.file, c.fps, c.frames.length]), [['whitebox.mp4', 30, 360]])
    assert.ok(p.videoJob.clips[0].frames.every((f) => f.holdCameraAt === undefined))
  })

  test('profile override changes the effective profile without code changes (D-01)', () => {
    const wide = plan({ profileOverride: { maxFrames: 1433 }, max: '50s' })
    assert.equal(wide.profile.maxFrames, 1195)
    assert.equal(wide.profile.profileLimitFrames, 1433)
    assert.deepEqual(wide.profile.overridden, ['maxFrames'])

    const noMerge = plan({ profileOverride: { minCutFrames: 0 } })
    assert.equal(noMerge.segments.length, 4)
    assert.equal(noMerge.profile.minCutFrames, 0)
    assert.deepEqual(noMerge.profile.overridden, ['minCutFrames'])

    const off = refuse({ profileOverride: { maxFrames: 720 } })
    assert.equal(off.code, 'EXPORT_PROFILE_INVALID')
    assert.equal(off.details.field, 'maxFrames')
    const bogus = refuse({ profileOverride: { bogus: 1 } })
    assert.equal(bogus.code, 'EXPORT_PROFILE_INVALID')
    assert.equal(bogus.details.field, 'bogus')

    // D-22: H3 test clips default to 896x512; a profile override or shortSide 768 restores full size
    const full = plan({ profileOverride: { defaultShortSide: 768 } })
    assert.deepEqual(full.sizes, { whitebox: { width: 1366, height: 768 }, segment: { width: 1376, height: 768 } })
    assert.deepEqual(full.profile.overridden, ['defaultShortSide'])
    const opt = plan({ shortSide: 768 })
    assert.deepEqual(opt.sizes, { whitebox: { width: 1366, height: 768 }, segment: { width: 1376, height: 768 } })
    assert.equal(opt.videoJob.clips[0].bitrate, 8_000_000)
  })

  test("aspect 'auto' renders 21:9 and warns; a camera with its own aspect warns", () => {
    const doc = load()
    doc.content.aspectRatio = 'auto'
    const p = plan({}, doc)
    assert.equal(p.aspectRatio, '21:9')
    assert.deepEqual(p.sizes, { whitebox: { width: 1194, height: 512 }, segment: { width: 1184, height: 512 } })
    assert.ok(p.warnings.some((w) => w.code === 'EXPORT_ASPECT_AUTO'))

    const cam = load()
    ;(nodeOf(cam, 'cam_ots') as { aspectRatio?: string }).aspectRatio = '9:16'
    const c = plan({}, cam)
    assert.deepEqual(c.warnings.filter((w) => w.code === 'EXPORT_CAMERA_ASPECT'), [
      { code: 'EXPORT_CAMERA_ASPECT', cameraNodeId: 'cam_ots', aspectRatio: '9:16', projectAspectRatio: '16:9' },
    ])

    // a short side whose long side passes the encoder limit refuses
    assert.equal(refuse({ shortSide: 2160 }, doc).details.field, 'shortSide')
  })

  test('figures: h3 and generic draw proxies, options.figures wins; proxy warns on seated poses', () => {
    const h3 = plan()
    assert.equal(h3.figures, 'proxy')
    assert.equal(h3.videoJob.figures, 'proxy')
    assert.ok(!h3.warnings.some((w) => w.code === 'PROXY_FIGURE_POSE'))
    const generic = plan({ profile: 'generic' })
    assert.deepEqual([generic.figures, generic.videoJob.figures], ['proxy', 'proxy'])
    const opt = plan({ figures: 'mannequin' })
    assert.deepEqual([opt.figures, opt.videoJob.figures], ['mannequin', 'mannequin'])
    assert.equal(plan({ profile: 'generic', figures: 'mannequin' }).figures, 'mannequin')
    const profiled = plan({ profileOverride: { figures: 'mannequin' } })
    assert.deepEqual([profiled.figures, profiled.profile.overridden], ['mannequin', ['figures']])
    assert.equal(plan({ profileOverride: { figures: 'mannequin' }, figures: 'proxy' }).figures, 'proxy')
    assert.equal(refuse({ figures: 'capsule' }).details.field, 'figures')

    const seated = load()
    const anim = nodeOf(seated, 'zhanggui').character!.animation
    anim.posePresetId = 'a3d_pose_sit-chair-relaxed'
    assert.deepEqual(plan({}, seated).warnings.filter((w) => w.code === 'PROXY_FIGURE_POSE'), [
      { code: 'PROXY_FIGURE_POSE', nodeId: 'zhanggui', poseId: 'a3d_pose_sit-chair-relaxed' },
    ])
    assert.ok(!plan({ figures: 'mannequin' }, seated).warnings.some((w) => w.code === 'PROXY_FIGURE_POSE'))
  })

  test('props (D-08): default textured in the plan and the video job; clay on request; others refused', () => {
    const p = plan()
    assert.deepEqual([p.props, p.videoJob.props], ['textured', 'textured'])
    const clay = plan({ props: 'clay' })
    assert.deepEqual([clay.props, clay.videoJob.props], ['clay', 'clay'])
    assert.equal(refuse({ props: 'chalk' }).details.field, 'props')
  })

  test('setting (D-16): plan.setting {text, words}, once in every segment prompt and prompt.md; null without', () => {
    const p = plan({}, loadSet())
    assert.deepEqual(p.setting, { text: TAVERN, words: 11 })
    // the set fixture keeps a scene reference: setting text and scene picture make one line (04-17)
    const merged = `Setting: ${TAVERN}, as shown in <Picture 1> (a dim wooden tavern interior).\n`
    for (const seg of p.segments) {
      assert.ok(seg.prompt.text.startsWith(merged), seg.prompt.text)
      assert.equal(seg.prompt.text.split(TAVERN).length - 1, 1)
    }
    assert.ok(p.prompt.text.startsWith(merged))
    const zh = plan({ lang: 'zh' }, loadSet())
    for (const seg of zh.segments) assert.ok(seg.prompt.text.startsWith(`场景：${TAVERN}，如<Picture 1>`), seg.prompt.text)
    // h3-shots: with plates the setting text is in the plate lines; without plates [Shot 1] carries it
    const h3 = plan({ promptStyle: 'h3-shots' }, loadSet())
    for (const seg of h3.segments) {
      assert.match(seg.prompt.text, /\n<Picture 2> shows the setting from the shot 1 camera: a dim wooden village tavern/)
      assert.ok(!seg.prompt.text.includes('The scene takes place in'), seg.prompt.text)
    }
    const h3none = plan({ promptStyle: 'h3-shots', plates: 'none' }, loadSet())
    for (const seg of h3none.segments) assert.match(seg.prompt.text, /\n\[Shot 1\] The scene takes place in a dim wooden village tavern/)

    const none = plan()
    assert.equal(none.setting, null)
    assert.ok(!none.prompt.text.includes('Setting: a dim wooden village'))
    const blank = load()
    ;(blank.content as { director?: Record<string, unknown> }).director!.setting = { text: '  ' }
    assert.equal(plan({}, blank).setting, null)
  })

  test('group (D-19): default cuts; scene puts every cut in one segment; invalid -> EXPORT_PROFILE_INVALID', () => {
    assert.equal(plan().group, 'cuts')
    assert.equal(plan().segments.length, 3)
    const scene = plan({ group: 'scene', max: '362f' }, loadSet())
    assert.equal(scene.group, 'scene')
    assert.equal(scene.segments.length, 1)
    const [seg] = scene.segments
    assert.deepEqual(suffixes(seg.cutIds), ['c1', 'c2', 'c3', 'c4'])
    assert.deepEqual([seg.keptFrames, seg.renderedFrames, seg.padFrames], [360, 362, 2])
    assert.deepEqual(seg.edit, { frameStart: 0, frameEnd: 359, range: '[0:00-0:15]' })
    // whitebox: every cut through its own camera, then 2 pad frames held on the last camera
    const clip = scene.videoJob.clips[1]
    assert.equal(clip.frames.length, 362)
    assert.deepEqual(clip.frames[144], { frame: 144, cameraNodeId: 'cam_master' })
    assert.deepEqual(clip.frames.slice(360), [
      { frame: 360, cameraNodeId: 'cam_cu_zhang', holdCameraAt: 359 },
      { frame: 361, cameraNodeId: 'cam_cu_zhang', holdCameraAt: 359 },
    ])
    assert.ok(!scene.warnings.some((w) => w.code === 'LINE_CROSSES_SEGMENT'))
    const long = refuse({ group: 'scene' }, loadSet())
    assert.equal(long.code, 'EXPORT_SCENE_TOO_LONG')
    assert.deepEqual(long.details.maxFrames, 243)
    for (const bad of ['all', 'SCENE', 1]) {
      const r = refuse({ group: bad })
      assert.equal(r.code, 'EXPORT_PROFILE_INVALID', String(bad))
      assert.equal(r.details.field, 'group')
    }
  })

  test('deterministic plain JSON', () => {
    const a = plan()
    assert.deepEqual(JSON.parse(JSON.stringify(a)), a)
    assert.deepEqual(plan(), a)
  })
})

/** Plans with the options exactly as given (no h3 helper): the neutral tests and the goldens. */
function exact(options: ExportOptions, doc: DirectorDocument): ExportPlan {
  const r = buildExportPlan(doc, null, options)
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
  return r
}

describe('buildExportPlan: neutral default (D-23)', () => {
  const neutral = (opts: ExportOptions = {}, doc: DirectorDocument = loadSet()): ExportPlan => exact(opts, doc)

  test('no options: generic, no segments, no prompt, no per-shot prompt, references without numbers', () => {
    const p = neutral()
    assert.deepEqual([p.profile.id, p.profile.neutral, p.profile.refSyntax, p.profile.promptStyle], ['generic', true, null, null])
    assert.equal(p.segments, null)
    assert.equal(p.prompt, null)
    assert.ok(p.shots.every((s) => !('prompt' in s)))
    assert.ok(p.references.length === 3 && p.references.every((r) => !('n' in r)))
    assert.ok(!JSON.stringify(p).includes('<Picture'))
    // D-09: the neutral plan carries the identity colour only as scene.json markers, never as prose
    assert.ok(!JSON.stringify(p).includes('<Video'))
    assert.deepEqual(p.scene.characters.map((c) => c.marker.name), ['blue', 'red'])
    assert.deepEqual([p.figures, p.plates.rule, p.plates.items.length], ['proxy', 'auto', 6])
    assert.deepEqual(p.sizes, { whitebox: { width: 1366, height: 768 }, segment: { width: 1366, height: 768 } })
    assert.ok(!p.warnings.some((w) => w.code === 'EXPORT_OPTIONS_IGNORED'))
  })

  test('video job: the whitebox clip (exact cut lengths, no pad), cut sheets and plate stills only', () => {
    const job = neutral().videoJob
    assert.deepEqual(job.clips.map((c) => [c.file, c.frames.length]), [['whitebox.mp4', 360]])
    assert.ok(job.clips[0].frames.every((f) => f.holdCameraAt === undefined))
    assert.ok(job.sheets.every((s) => s.file.startsWith('sheets/')))
    assert.equal(job.sheets.length, 4)
    assert.deepEqual(job.stills?.[0], {
      file: 'plates/plate_cam_follow_f0.png', frame: 0, cameraNodeId: 'cam_follow', hideCharacters: true, width: 1366, height: 768,
    })
    assert.equal(job.stills?.length, 6)
    assert.equal(neutral({ plates: 'none' }).videoJob.stills, undefined)
    assert.deepEqual(neutral({ plates: 'anchor' }).plates.items.map((x) => x.id), ['plate_cam_master_f144'])
  })

  test('model-only options are ignored with one warning; h3 keeps them; neutral cannot be overridden', () => {
    const p = neutral({ max: '5s', group: 'scene', lang: 'zh', promptStyle: 'h3-shots' })
    assert.equal(p.segments, null)
    assert.deepEqual(p.warnings.filter((w) => w.code === 'EXPORT_OPTIONS_IGNORED'), [
      { code: 'EXPORT_OPTIONS_IGNORED', options: ['max', 'group', 'lang', 'promptStyle'], profile: 'generic' },
    ])
    assert.equal(neutral({ profile: 'h3' }).profile.neutral, false)
    for (const profile of ['generic', 'h3'] as const) {
      const r = buildExportPlan(load(), null, { profile, profileOverride: { neutral: profile === 'h3' } })
      assert.equal(r.ok, false)
      assert.deepEqual([(r as Refusal).code, (r as Refusal).details.field], ['EXPORT_PROFILE_INVALID', 'neutral'])
    }
  })

  test('plan.scene is present for every profile and deterministic', () => {
    assert.deepEqual(neutral().scene, neutral().scene)
    assert.deepEqual(neutral({ profile: 'h3' }).scene, neutral().scene)
    assert.equal(neutral().scene.kind, 'director-scene')
  })
})

// 04-25: the h3 cases name their profile (the default is generic now); 'generic' is the neutral default plan
const CASES: { name: string; options: ExportOptions }[] = [
  { name: 'h3 en ranges', options: { profile: 'h3' } },
  { name: 'h3 en h3-shots', options: { profile: 'h3', promptStyle: 'h3-shots' } },
  { name: 'h3 zh ranges', options: { profile: 'h3', lang: 'zh' } },
  { name: 'generic', options: {} },
]

test('export golden: builder src builds the shared director-export.golden.json', () => {
  const actual = {
    fixture: 'director-export-scene.json',
    cases: CASES.map((c) => ({ name: c.name, options: c.options, plan: exact(c.options, load()) })),
  }
  if (process.env.UPDATE_DIRECTOR_GOLDEN === '1') {
    writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`, 'utf8')
  }
  assert.ok(existsSync(GOLDEN), `golden missing: ${GOLDEN} (run with UPDATE_DIRECTOR_GOLDEN=1)`)
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'))
  assert.equal(golden.cases.length, 4)
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), golden)
})

const SET_CASES: { name: string; options: ExportOptions }[] = [
  ...CASES.slice(0, 3),
  // D-19 / D-20: the whole scene in one segment with the anchor plate as the environment picture
  { name: 'h3 en ranges scene anchor', options: { profile: 'h3', group: 'scene', plates: 'anchor', max: '362f' } },
  { name: 'generic', options: {} },
]

test('set golden: builder src builds the shared director-export-set.golden.json (set + setting fixture)', () => {
  const actual = {
    fixture: 'director-export-set-scene.json',
    cases: SET_CASES.map((c) => ({ name: c.name, options: c.options, plan: exact(c.options, loadSet()) })),
  }
  if (process.env.UPDATE_DIRECTOR_GOLDEN === '1') {
    writeFileSync(SET_GOLDEN, `${JSON.stringify(actual, null, 2)}\n`, 'utf8')
  }
  assert.ok(existsSync(SET_GOLDEN), `golden missing: ${SET_GOLDEN} (run with UPDATE_DIRECTOR_GOLDEN=1)`)
  const golden = JSON.parse(readFileSync(SET_GOLDEN, 'utf8'))
  assert.deepEqual(golden.cases.map((c: { name: string }) => c.name), [
    'h3 en ranges', 'h3 en h3-shots', 'h3 zh ranges', 'h3 en ranges scene anchor', 'generic',
  ])
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), golden)
})
