import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, ScriptClip } from '../../../contract/types'
import { applyDirectorEdits } from '../edits'
import { addLine, freeGap, laneClips, moveLine, removeLine, trimLine, updateLine } from '../studio/lineEdits'

// Topview Director (D-04, SCRP-02/03): Studio line gestures are `line` / `line-remove` edits clamped to the free gap
// of their lane (closed ranges never overlap, so the core's overlap refusal stays a safety net), and a rewrite keeps
// tone, addressee and voice-over unless the patch changes them (an omitted `offscreen` would turn voice-over off).

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)
const ENTER = 'phase31_camera__l_enter' // tietou_liu action [149, 186]
const CROSS = 'phase31_camera__l_cross' // tietou_liu action [252, 287]
const ASK = 'phase31_camera__l_ask' // tietou_liu dialogue [276, 294], to zhanggui, tone 愤怒
const VOICE = 'phase31_camera__l_voice_off' // zhanggui dialogue [192, 215], voice-over

const load = (): DirectorDocument => JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
const clipOf = (doc: DirectorDocument, id: string): ScriptClip =>
  (doc.content.timeline.animation.scriptClips ?? []).find((c) => c.id === id)!

function applyOk(doc: DirectorDocument, edit: unknown): DirectorDocument {
  const r = applyDirectorEdits(doc, null, [edit])
  assert.equal(r.ok, true, r.ok ? '' : `${r.code}: ${r.message}`)
  return (r as { document: DirectorDocument }).document
}

test('laneClips: one lane per character and kind, sorted by start', () => {
  const doc = load()
  assert.deepEqual(laneClips(doc, 'tietou_liu', 'action').map((c) => c.id), [ENTER, CROSS])
  assert.deepEqual(laneClips(doc, 'tietou_liu', 'dialogue').map((c) => c.id), [ASK])
  assert.deepEqual(laneClips(doc, 'zhanggui', 'action'), [])
})

test('freeGap: the gap around a free frame, null inside a clip or outside the timeline', () => {
  const doc = load()
  assert.deepEqual(freeGap(doc, 'tietou_liu', 'action', 200), { start: 187, end: 251 })
  assert.deepEqual(freeGap(doc, 'tietou_liu', 'action', 10), { start: 0, end: 148 })
  assert.deepEqual(freeGap(doc, 'tietou_liu', 'action', 300), { start: 288, end: 359 })
  assert.equal(freeGap(doc, 'tietou_liu', 'action', 160), null)
  assert.equal(freeGap(doc, 'tietou_liu', 'action', 186), null)
  assert.equal(freeGap(doc, 'tietou_liu', 'action', 400), null)
  assert.deepEqual(freeGap(doc, 'tietou_liu', 'action', 160, ENTER), { start: 0, end: 251 })
  assert.deepEqual(freeGap(doc, 'zhanggui', 'action', 5), { start: 0, end: 359 })
})

test('addLine: clamped to the gap of the first frame, ordered, null without room or text', () => {
  const doc = load()
  const add = addLine(doc, 'tietou_liu', 'action', 200, 260, 'sits down')!
  assert.deepEqual(add, { op: 'line', character: { node: 'tietou_liu' }, kind: 'action', text: 'sits down', start: '200f', end: '251f' })
  const back = addLine(doc, 'tietou_liu', 'action', 240, 190, 'sits down')!
  assert.equal(back.start, '190f')
  assert.equal(back.end, '240f')
  assert.equal(addLine(doc, 'tietou_liu', 'action', 160, 170, 'x'), null)
  assert.equal(addLine(doc, 'tietou_liu', 'action', 200, 210, '   '), null)
  const added = applyOk(doc, add)
  assert.equal(laneClips(added, 'tietou_liu', 'action').length, 3)
  assert.equal(addLine(doc, 'zhanggui', 'dialogue', 216, 216, 'Hm?')!.end, '216f')
})

test('moveLine keeps the duration inside its gap; trimLine keeps >= 1 frame and never crosses a neighbour', () => {
  const doc = load()
  const cross = clipOf(doc, CROSS)
  const left = moveLine(doc, cross, -100)
  assert.equal(left.start, '187f')
  assert.equal(left.end, '222f')
  const right = moveLine(doc, cross, 200)
  assert.equal(right.start, '324f')
  assert.equal(right.end, '359f')
  applyOk(doc, left)
  applyOk(doc, right)
  const enter = clipOf(doc, ENTER)
  assert.equal(trimLine(doc, enter, 'end', 400).end, '251f')
  assert.equal(trimLine(doc, enter, 'start', 200).start, '186f')
  assert.equal(trimLine(doc, enter, 'start', -5).start, '0f')
  assert.equal(trimLine(doc, enter, 'end', 100).end, '149f')
  const one = applyOk(doc, trimLine(doc, enter, 'start', 200))
  assert.equal(clipOf(one, ENTER).frameStart, 186)
  assert.equal(clipOf(one, ENTER).frameEnd, 186)
})

test('updateLine on a voice-over dialogue with only text keeps the voice-over; tone and addressee survive', () => {
  const doc = load()
  const voice = updateLine(clipOf(doc, VOICE), { text: 'Coming!' })
  assert.equal(voice.offscreen, true)
  const out = applyOk(doc, voice)
  assert.equal((clipOf(out, VOICE) as ScriptClip & { director?: { offscreen?: boolean } }).director?.offscreen, true)
  assert.equal(clipOf(out, VOICE).text, 'Coming!')

  const ask = updateLine(clipOf(doc, ASK), { text: 'Where is the wine?' })
  assert.equal(ask.tone, '愤怒')
  assert.deepEqual(ask.to, { node: 'zhanggui' })
  assert.equal(ask.offscreen, false)
  const asked = clipOf(applyOk(doc, ask), ASK)
  assert.equal(asked.tone, '愤怒')
  assert.equal(asked.addressee, 'zhanggui')
  assert.equal(asked.frameStart, 276)

  const cleared = clipOf(applyOk(doc, updateLine(clipOf(doc, ASK), { tone: null, to: null })), ASK)
  assert.equal(cleared.tone, undefined)
  assert.equal(cleared.addressee, undefined)
  const off = clipOf(applyOk(doc, updateLine(clipOf(doc, VOICE), { offscreen: false })), VOICE)
  assert.equal((off as ScriptClip & { director?: { offscreen?: boolean } }).director?.offscreen, undefined)
})

test('updateLine on an action never sends to / offscreen; removeLine', () => {
  const doc = load()
  const edit = updateLine(clipOf(doc, ENTER), { text: 'kicks the door open', start: 150, end: 180 })
  assert.equal('to' in edit, false)
  assert.equal('offscreen' in edit, false)
  assert.equal(edit.id, ENTER)
  const out = clipOf(applyOk(doc, edit), ENTER)
  assert.equal(out.frameStart, 150)
  assert.equal(out.frameEnd, 180)
  assert.deepEqual(removeLine(ENTER), { op: 'line-remove', id: ENTER })
  assert.equal(clipOf(applyOk(doc, removeLine(ENTER)), ENTER), undefined)
})
