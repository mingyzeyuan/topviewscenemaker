import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument } from '../../../contract/types'
import { lintDirectorScene } from '../lint/lintScene'
import { scenePanelData } from '../studio/scenePanel'

// Topview Director (D-07, PANL-01): the scene panel summary. Name, setting, the cast in node order with identity
// colours and reference bindings, and the 动线 / 机位 / 剧本 tabs; every item jumps to its own start.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures')
const load = (name = 'director-export-set-scene.json'): DirectorDocument =>
  JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as DirectorDocument

test('export-set fixture: setting text; no custom name gives null (the panel shows the draft id)', () => {
  const data = scenePanelData(load(), null)
  assert.equal(data.name, null)
  assert.equal(data.setting, 'a dim wooden village tavern at night, lit by oil lamps')
  assert.equal(scenePanelData(load('director-export-scene.json'), null).setting, null)
})

test('a custom draft name is used, trimmed; blank counts as none', () => {
  const doc = load()
  doc.extra = { customDraftName: '  Tavern  ' }
  assert.equal(scenePanelData(doc, null).name, 'Tavern')
  doc.extra = { customDraftName: '   ' }
  assert.equal(scenePanelData(doc, null).name, null)
})

test('cast: characters in node order, default identity colours, reference bindings', () => {
  const { cast } = scenePanelData(load(), null)
  assert.deepEqual(cast, [
    {
      nodeId: 'tietou_liu',
      name: '铁头刘',
      color: '#1F5FE0',
      colorSource: 'default',
      reference: { file: 'ref_aaaaaaaaaaaa.png', description: 'a stocky bald man in a grey robe' },
    },
    {
      nodeId: 'zhanggui',
      name: '掌柜',
      color: '#D92B2B',
      colorSource: 'default',
      reference: { file: 'ref_bbbbbbbbbbbb.png', description: 'an old innkeeper with a thin grey beard' },
    },
  ])
})

test('a set colour shows as set; a character without a binding has reference null', () => {
  const doc = load()
  const zhang = doc.content.nodes.find((n) => n.id === 'zhanggui') as unknown as { director: Record<string, unknown> }
  zhang.director = { color: { hex: '#1E9E46', name: 'green' } }
  const [, second] = scenePanelData(doc, null).cast
  assert.equal(second.color, '#1E9E46')
  assert.equal(second.colorSource, 'set')
  assert.equal(second.reference, null)
})

test('paths: one row per waypoint path with its character, range, waypoint and issue counts; jump selects the node', () => {
  const doc = load()
  const { paths } = scenePanelData(doc, null)
  const issues = lintDirectorScene(doc, null).issues.filter((i) => i.clipId === 'phase31_camera__p_liu_walk').length
  assert.deepEqual(paths, [{
    clipId: 'phase31_camera__p_liu_walk',
    nodeId: 'tietou_liu',
    name: '铁头刘',
    start: 0,
    end: 276,
    waypoints: 2,
    issues,
    jump: { select: { kind: 'node', nodeId: 'tietou_liu' }, frame: 0 },
  }])
})

test('cameras: in node order with the cuts of the active sequence that use them; unused cameras have no cuts', () => {
  const { cameras } = scenePanelData(load(), null)
  assert.deepEqual(cameras.map((c) => [c.nodeId, c.name, c.cuts.map((cut) => cut.cutId)]), [
    ['cam-main', '主相机', []],
    ['cam_master', '全景', ['phase31_camera__c_c2']],
    ['cam_cu_zhang', '掌柜特写', ['phase31_camera__c_c4']],
    ['cam_follow', '跟拍', ['phase31_camera__c_c1']],
    ['cam_ots', '过肩', ['phase31_camera__c_c3']],
  ])
  const master = cameras[1]
  assert.deepEqual(master.cuts[0], {
    cutId: 'phase31_camera__c_c2', start: 144, end: 275, jump: { select: { kind: 'cut', id: 'phase31_camera__c_c2' }, frame: 144 },
  })
  assert.deepEqual(master.jump, { select: { kind: 'node', nodeId: 'cam_master' }, frame: 144 })
  assert.deepEqual(cameras[0].jump, { select: { kind: 'node', nodeId: 'cam-main' }, frame: 0 })
})

test('script: lines in time order with speaker names; jump selects the line at its start', () => {
  const doc = load()
  doc.content.timeline.animation.scriptClips = [...(doc.content.timeline.animation.scriptClips ?? [])].reverse()
  const { script } = scenePanelData(doc, null)
  assert.deepEqual(script.map((l) => [l.id, l.start]), [
    ['phase31_camera__l_enter', 149],
    ['phase31_camera__l_voice_off', 192],
    ['phase31_camera__l_cross', 252],
    ['phase31_camera__l_ask', 276],
    ['phase31_camera__l_answer', 300],
  ])
  assert.deepEqual(script[1], {
    id: 'phase31_camera__l_voice_off',
    kind: 'dialogue',
    nodeId: 'zhanggui',
    speaker: '掌柜',
    text: '来了来了！',
    start: 192,
    end: 215,
    jump: { select: { kind: 'line', id: 'phase31_camera__l_voice_off' }, frame: 192 },
  })
})

test('every jump frame equals the start of its item', () => {
  const data = scenePanelData(load(), null)
  for (const p of data.paths) assert.equal(p.jump.frame, p.start)
  for (const c of data.cameras) for (const cut of c.cuts) assert.equal(cut.jump.frame, cut.start)
  for (const l of data.script) assert.equal(l.jump.frame, l.start)
})
