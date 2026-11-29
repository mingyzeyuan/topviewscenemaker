import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import { ExportViewError, exportPreviewView, exportResultView } from '../studio/exportView'

// Topview Director (EXP-05, D-06): the export dialog's view models over real CLI output. The fixtures are
// `director export` JSON captured once from the export fixture project (references bound as in
// test_director_export.make_project): generic and h3 dry runs, and one real generic export at --short-side 256,
// absolute paths replaced by <ROOT>.

const HERE = dirname(fileURLToPath(import.meta.url))
const load = (name: string): unknown => JSON.parse(readFileSync(join(HERE, 'fixtures', name), 'utf8'))
const GENERIC = 'export-dryrun-generic.json'
const H3 = 'export-dryrun-h3.json'
const RESULT = 'export-result-generic.json'

test('generic dry run: neutral profile, no prompt, one shot row per scene.json shot', () => {
  const view = exportPreviewView(load(GENERIC))
  assert.equal(view.profile, 'generic')
  assert.equal(view.prompt, null)
  assert.deepEqual(view.segments, [])
  assert.equal(view.shots.length, 4)
  assert.deepEqual(view.sizes, { whitebox: { width: 1366, height: 768 }, segment: { width: 1366, height: 768 } })
})

test('shot rows carry timecodes, camera name, shot note, visible characters with marker colours, and lines', () => {
  const [first, second] = exportPreviewView(load(GENERIC)).shots
  assert.deepEqual(first, {
    index: 1,
    cutId: 'phase31_camera__c_c1',
    start: '00:00:00:00',
    end: '00:00:06:00',
    camera: '跟拍',
    size: 'medium',
    move: 'follow',
    angle: 'eye-level',
    intent: 'follow 铁头刘 from behind to the door',
    visible: [{ name: '铁头刘', color: '#1F5FE0' }],
    lines: [],
  })
  assert.equal(second.start, '00:00:06:00')
  assert.equal(second.end, '00:00:11:12')
  assert.equal(second.camera, '全景')
  assert.equal(second.move, 'static')
  assert.deepEqual(second.visible, [{ name: '铁头刘', color: '#1F5FE0' }, { name: '掌柜', color: '#D92B2B' }])
  assert.deepEqual(second.lines.slice(0, 2), [
    { speaker: '铁头刘', kind: 'action', text: '推门进店', voiceOver: false },
    { speaker: '掌柜', kind: 'dialogue', text: '来了来了！', voiceOver: true },
  ])
})

test('warnings keep the CLI code and turn the remaining fields into a readable message', () => {
  const { warnings } = exportPreviewView(load(GENERIC))
  assert.deepEqual(warnings, [
    { code: 'LINE_CROSSES_CUT', message: 'clipId: phase31_camera__l_cross, cutId: phase31_camera__c_c2' },
    { code: 'PLATE_SETTING_EMPTY', message: 'plates: 6' },
  ])
})

test('h3 dry run: the prompt text and the per-segment prompts are listed', () => {
  const view = exportPreviewView(load(H3))
  assert.equal(view.profile, 'h3')
  assert.ok(view.prompt?.startsWith('Setting: <Picture 1> (a dim wooden tavern interior).\n'))
  assert.match(view.prompt ?? '', /In <Video 1>, <Picture 2> \(a stocky bald man in a grey robe\) is the blue figure\./)
  assert.ok(view.segments.length >= 1)
  assert.deepEqual(view.segments.map((s) => s.index), view.segments.map((_, i) => i + 1))
  assert.ok(view.segments.every((s) => s.prompt.length > 0))
  assert.equal(view.shots.length, 4)
})

test('a missing scene colour gives a null colour, not a crash', () => {
  const raw = load(GENERIC) as { scene: { characters: unknown[] } }
  raw.scene.characters = []
  const [first] = exportPreviewView(raw).shots
  assert.deepEqual(first.visible, [{ name: '铁头刘', color: null }])
})

test('result: export id, bundle files relative to .topview-3d/ (Windows separators normalised)', () => {
  const view = exportResultView(load(RESULT))
  assert.equal(view.exportId, 'fixture')
  assert.equal(view.whitebox, 'exports/fixture/whitebox.mp4')
  assert.deepEqual(view.whiteboxSize, { width: 456, height: 256, frames: 360 })
  assert.equal(view.scene, 'exports/fixture/scene.json')
  assert.deepEqual(view.sheets, [
    'exports/fixture/sheets/cut-phase31_camera__c_c1.png',
    'exports/fixture/sheets/cut-phase31_camera__c_c2.png',
    'exports/fixture/sheets/cut-phase31_camera__c_c3.png',
    'exports/fixture/sheets/cut-phase31_camera__c_c4.png',
  ])
  assert.equal(view.plates.length, 6)
  assert.equal(view.plates[0], 'exports/fixture/plates/plate_cam_follow_f0.png')
  assert.equal(view.exportDir, '<ROOT>\\.topview-3d\\exports\\fixture')
  assert.equal(view.prompt, null)
  assert.equal(view.promptFile, null)
  assert.deepEqual(view.shots, [])
})

test('result in the exports folder (SET-03): files under exportDir map to exports/<id>/ (case, separators)', () => {
  const view = exportResultView({
    exportId: 'fixture',
    exportDir: 'D:\\Work\\exports\\demo\\fixture\\',
    whitebox: { file: 'd:\\Work\\exports\\demo\\fixture\\whitebox.mp4', width: 2, height: 2, frames: 1 },
    sheets: ['D:/Work/exports/demo/fixture/sheets/a.png'],
    plates: ['D:\\Work\\exports\\demo\\fixture\\plates\\p.png'],
    scene: 'D:\\Work\\exports\\demo\\fixture\\scene.json',
  })
  assert.equal(view.whitebox, 'exports/fixture/whitebox.mp4')
  assert.deepEqual(view.sheets, ['exports/fixture/sheets/a.png'])
  assert.deepEqual(view.plates, ['exports/fixture/plates/p.png'])
  assert.equal(view.scene, 'exports/fixture/scene.json')
})

test('result with the preview of the same run: shots and (h3) prompt text come from the preview', () => {
  const preview = exportPreviewView(load(H3))
  const raw = load(RESULT) as Record<string, unknown>
  raw.profile = 'h3'
  raw.prompt = '/tmp/x/.topview-3d/exports/fixture/prompt.md'
  const view = exportResultView(raw, preview)
  assert.equal(view.shots.length, 4)
  assert.equal(view.prompt, preview.prompt)
  assert.equal(view.promptFile, 'exports/fixture/prompt.md')
  const generic = exportResultView(load(RESULT), exportPreviewView(load(GENERIC)))
  assert.equal(generic.prompt, null)
  assert.equal(generic.shots[0].camera, '跟拍')
})

test('malformed input throws ExportViewError (code EXPORT_VIEW_INVALID) the dialog can show', () => {
  for (const bad of [null, 'x', {}, { ok: true, scene: { shots: 'no' } }]) {
    assert.throws(() => exportPreviewView(bad), (error: unknown) =>
      error instanceof ExportViewError && error.code === 'EXPORT_VIEW_INVALID' && error.message.length > 0)
  }
  assert.throws(() => exportResultView({ ok: true }), ExportViewError)
  assert.throws(() => exportResultView({ ok: true, exportId: 'a', whitebox: { file: 'C:/x/whitebox.mp4' } }), ExportViewError)
})
