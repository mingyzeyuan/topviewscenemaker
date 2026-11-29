import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, ScriptClip } from '../../../contract/types'
import { linesAt } from '../studio/speech'

// Topview Director (D-05, SCRP-04): the dialogue line(s) spoken at a frame. Speakers on screen get a bubble,
// voice-over lines (`director.offscreen`) a subtitle; action lines never show; closed ranges include both ends.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)
const ASK = 'phase31_camera__l_ask' // tietou_liu dialogue [276, 294]
const VOICE = 'phase31_camera__l_voice_off' // zhanggui dialogue [192, 215], voice-over

const load = (): DirectorDocument => JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument

test('a frame inside `ask` gives one bubble for 铁头刘 in his identity colour, text verbatim', () => {
  const doc = load()
  const { bubbles, subtitles } = linesAt(doc, 285)
  assert.deepEqual(subtitles, [])
  assert.deepEqual(bubbles, [{
    id: ASK,
    nodeId: 'tietou_liu',
    name: '铁头刘',
    text: '掌柜的，酒呢？',
    color: '#1F5FE0',
    offscreen: false,
  }])
})

test('a frame inside the voice-over gives one subtitle; a frame without dialogue gives nothing', () => {
  const doc = load()
  const at = linesAt(doc, 200)
  assert.deepEqual(at.bubbles, [])
  assert.equal(at.subtitles.length, 1)
  assert.equal(at.subtitles[0].id, VOICE)
  assert.equal(at.subtitles[0].nodeId, 'zhanggui')
  assert.equal(at.subtitles[0].offscreen, true)
  assert.equal(at.subtitles[0].color, '#D92B2B')
  assert.deepEqual(linesAt(doc, 100), { bubbles: [], subtitles: [] })
  // 160 is inside the action line `enter` only
  assert.deepEqual(linesAt(doc, 160), { bubbles: [], subtitles: [] })
})

test('boundary frames are included', () => {
  const doc = load()
  assert.equal(linesAt(doc, 276).bubbles[0]?.id, ASK)
  assert.equal(linesAt(doc, 294).bubbles[0]?.id, ASK)
  assert.deepEqual(linesAt(doc, 275).bubbles, [])
  assert.deepEqual(linesAt(doc, 295).bubbles, [])
})

test('overlapping dialogue of two characters gives two bubbles in start order', () => {
  const doc = load()
  const extra: ScriptClip = {
    id: 'aa_interrupt',
    target: { type: 'character', nodeId: 'zhanggui' },
    kind: 'dialogue',
    text: '来了！',
    frameStart: 280,
    frameEnd: 290,
  }
  doc.content.timeline.animation.scriptClips = [extra, ...(doc.content.timeline.animation.scriptClips ?? [])]
  assert.deepEqual(linesAt(doc, 285).bubbles.map((b) => b.id), [ASK, 'aa_interrupt'])
  assert.deepEqual(linesAt(doc, 285).bubbles.map((b) => b.name), ['铁头刘', '掌柜'])
})
