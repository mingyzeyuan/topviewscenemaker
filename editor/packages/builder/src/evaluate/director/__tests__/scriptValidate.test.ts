import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, ScriptClip } from '../../../contract/types'
import { validateScriptClips } from '../script'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json')

function loadFixture(): DirectorDocument {
  assert.ok(existsSync(FIXTURE), `fixture missing: ${FIXTURE}`)
  return structuredClone(JSON.parse(readFileSync(FIXTURE, 'utf8'))) as DirectorDocument
}

function clipsOf(doc: DirectorDocument): ScriptClip[] {
  const clips = doc.content.timeline.animation.scriptClips
  assert.ok(clips)
  return clips
}

function withClip(extra: Partial<ScriptClip> & { id: string }): DirectorDocument {
  const doc = loadFixture()
  clipsOf(doc).push({
    target: { type: 'character', nodeId: 'char_liu' },
    kind: 'action',
    text: '动作',
    frameStart: 0,
    frameEnd: 10,
    ...extra,
  })
  return doc
}

function codes(doc: DirectorDocument): string[] {
  return validateScriptClips(doc).map((i) => i.code)
}

test('fixture has no script issues', () => {
  assert.deepEqual(validateScriptClips(loadFixture()), [])
})

test('same-lane dialogue overlap is one error on the later clip', () => {
  const doc = withClip({ id: 'late_line', kind: 'dialogue', frameStart: 100, frameEnd: 120 })
  const issues = validateScriptClips(doc)
  assert.equal(issues.length, 1)
  assert.deepEqual(issues[0], {
    code: 'SCRIPT_LANE_OVERLAP',
    severity: 'error',
    clipId: 'late_line',
    otherClipId: 'script_liu_line',
    nodeId: 'char_liu',
  })
})

test('closed ranges: adjacent action segments do not overlap, a shared frame does', () => {
  assert.deepEqual(codes(withClip({ id: 'next_action', frameStart: 157, frameEnd: 200 })), [])
  const issues = validateScriptClips(withClip({ id: 'shared_action', frameStart: 156, frameEnd: 200 }))
  assert.equal(issues.length, 1)
  assert.equal(issues[0].code, 'SCRIPT_LANE_OVERLAP')
  assert.equal(issues[0].clipId, 'shared_action')
  assert.equal(issues[0].otherClipId, 'script_liu_walk')
})

test('action and dialogue lanes may overlap (D-09)', () => {
  const doc = loadFixture()
  const walk = clipsOf(doc).find((c) => c.id === 'script_liu_walk')
  const line = clipsOf(doc).find((c) => c.id === 'script_liu_line')
  assert.ok(walk && line)
  assert.deepEqual([walk.frameStart, walk.frameEnd, line.frameStart, line.frameEnd], [12, 156, 84, 107])
  assert.deepEqual(validateScriptClips(doc), [])
})

test('three overlapping clips in one lane report every pair once', () => {
  const doc = loadFixture()
  clipsOf(doc).push(
    { id: 'a1', target: { type: 'character', nodeId: 'char_liu' }, kind: 'dialogue', text: 'x', frameStart: 200, frameEnd: 210 },
    { id: 'a2', target: { type: 'character', nodeId: 'char_liu' }, kind: 'dialogue', text: 'y', frameStart: 205, frameEnd: 215 },
    { id: 'a3', target: { type: 'character', nodeId: 'char_liu' }, kind: 'dialogue', text: 'z', frameStart: 208, frameEnd: 220 },
  )
  const pairs = validateScriptClips(doc).map((i) => `${i.clipId}>${i.otherClipId}`)
  assert.deepEqual(pairs, ['a2>a1', 'a3>a1', 'a3>a2'])
})

test('invalid ranges are errors', () => {
  const reversed = validateScriptClips(withClip({ id: 'rev', frameStart: 20, frameEnd: 10 }))
  assert.deepEqual(reversed.map((i) => [i.code, i.severity, i.clipId]), [['SCRIPT_RANGE_INVALID', 'error', 'rev']])
  assert.deepEqual(codes(withClip({ id: 'frac', frameStart: 1.5, frameEnd: 10 })), ['SCRIPT_RANGE_INVALID'])
})

test('missing target and non-character target are errors', () => {
  const ghost = validateScriptClips(withClip({ id: 'g', target: { type: 'character', nodeId: 'ghost' } }))
  assert.deepEqual(ghost.map((i) => [i.code, i.severity, i.nodeId]), [['SCRIPT_TARGET_MISSING', 'error', 'ghost']])
  const cam = validateScriptClips(withClip({ id: 'c', target: { type: 'camera', nodeId: 'camera_1' } }))
  assert.deepEqual(cam.map((i) => [i.code, i.severity, i.nodeId]), [['SCRIPT_TARGET_NOT_CHARACTER', 'error', 'camera_1']])
})

test('addressee problems are warnings', () => {
  const missing = validateScriptClips(withClip({ id: 'd', kind: 'dialogue', addressee: 'ghost' }))
  assert.deepEqual(missing.map((i) => [i.code, i.severity, i.nodeId]), [['SCRIPT_ADDRESSEE_MISSING', 'warning', 'ghost']])
  const onAction = validateScriptClips(withClip({ id: 'a', kind: 'action', addressee: 'char_zhang' }))
  assert.deepEqual(onAction.map((i) => [i.code, i.severity]), [['SCRIPT_ADDRESSEE_ON_ACTION', 'warning']])
})

test('empty or whitespace text is a warning', () => {
  assert.deepEqual(validateScriptClips(withClip({ id: 'e', text: '' })).map((i) => [i.code, i.severity]), [['SCRIPT_TEXT_EMPTY', 'warning']])
  assert.deepEqual(codes(withClip({ id: 'w', text: '  \n ' })), ['SCRIPT_TEXT_EMPTY'])
})

test('document without scriptClips gives no issues', () => {
  const doc = loadFixture()
  delete doc.content.timeline.animation.scriptClips
  assert.deepEqual(validateScriptClips(doc), [])
})

test('per-clip issues come in clip order before lane overlaps', () => {
  const doc = loadFixture()
  clipsOf(doc).push(
    { id: 'o1', target: { type: 'character', nodeId: 'char_zhang' }, kind: 'action', text: 'x', frameStart: 10, frameEnd: 20 },
    { id: 'o2', target: { type: 'character', nodeId: 'ghost' }, kind: 'action', text: '', frameStart: 0, frameEnd: 1 },
  )
  assert.deepEqual(codes(doc), ['SCRIPT_TARGET_MISSING', 'SCRIPT_TEXT_EMPTY', 'SCRIPT_LANE_OVERLAP'])
})
