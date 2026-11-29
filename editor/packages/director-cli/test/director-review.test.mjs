// Topview Director: per-cut review plan (CHK-02, D-13). Pure; no Chromium.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { buildReviewPlan } from '../directorReview.mjs'

const fixtureRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../agent/topview_3d_cli/contracts/director-v1/fixtures',
)

function scene(clips) {
  const document = JSON.parse(readFileSync(join(fixtureRoot, 'director-scene.json'), 'utf8'))
  if (clips) {
    document.content.editorial = {
      version: 1,
      activeSequenceId: 'director_cuts',
      sequences: [{ id: 'director_cuts', clips }],
    }
  }
  return document
}

function cut(id, start, end, extra = {}) {
  return { id, cameraNodeId: 'camera_1', sourceFrameStart: start, sourceFrameEnd: end, ...extra }
}

const TWO_CUTS = [
  cut('cut_1', 0, 119),
  cut('cut_2', 120, 239, { director: { shot: { size: 'close', move: 'static' } } }),
]

test('review plan: first, middle and last frame of every cut', () => {
  const plan = buildReviewPlan(scene(TWO_CUTS))
  assert.equal(plan.fps, 24)
  assert.equal(plan.sequenceId, 'director_cuts')
  assert.deepEqual(plan.cuts.map((c) => c.cutId), ['cut_1', 'cut_2'])
  assert.deepEqual(plan.cuts[0].frames.map((f) => f.frame), [0, 59, 119])
  assert.deepEqual(plan.cuts[1].frames.map((f) => f.frame), [120, 179, 239])
  assert.equal(plan.cuts[1].frames[0].seconds, 5)
  assert.equal(plan.cuts[1].cameraNodeId, 'camera_1')
  assert.equal(plan.cuts[1].frameStart, 120)
  assert.equal(plan.cuts[1].frameEnd, 239)
})

test('review plan: labels carry cut id, camera name and time; titles carry range and shot note', () => {
  const plan = buildReviewPlan(scene(TWO_CUTS))
  const label = plan.cuts[1].frames[0].label
  assert.equal(label, 'cut_2 · 主相机 · 0:05 (120f)')
  assert.match(label, /cut_2/)
  assert.match(label, /主相机/)
  assert.match(label, /0:05/)
  assert.match(label, /\(120f\)/)
  assert.equal(plan.cuts[0].frames[1].label, 'cut_1 · 主相机 · 0:02.5 (59f)')
  assert.equal(plan.cuts[1].prompt, '[0:05-0:10]')
  assert.equal(plan.cuts[1].title, 'cut_2 · 主相机 · [0:05-0:10] · close, static')
  assert.deepEqual(plan.cuts[1].shot, { size: 'close', move: 'static' })
  assert.equal(plan.cuts[0].title, 'cut_1 · 主相机 · [0:00-0:05]')
  assert.equal(plan.cuts[0].shot, null)
})

test('review plan: short cuts are deduplicated to one or two tiles', () => {
  const plan = buildReviewPlan(scene([cut('a', 0, 9), cut('b', 10, 11), cut('c', 12, 12), cut('d', 13, 239)]))
  assert.deepEqual(plan.cuts[1].frames.map((f) => f.frame), [10, 11])
  assert.deepEqual(plan.cuts[2].frames.map((f) => f.frame), [12])
})

test('review plan: cutIds filters the cuts and rejects unknown ids', () => {
  const plan = buildReviewPlan(scene(TWO_CUTS), { cutIds: ['cut_2'] })
  assert.deepEqual(plan.cuts.map((c) => c.cutId), ['cut_2'])
  assert.throws(() => buildReviewPlan(scene(TWO_CUTS), { cutIds: ['nope'] }), /^Error: DIRECTOR_CUT_NOT_FOUND:nope$/)
})

test('review plan: no editorial or an empty active sequence throws DIRECTOR_NO_CUTS', () => {
  assert.throws(() => buildReviewPlan(scene()), /^Error: DIRECTOR_NO_CUTS$/)
  assert.throws(() => buildReviewPlan(scene([])), /^Error: DIRECTOR_NO_CUTS$/)
})

test('review plan: a camera without a name falls back to its node id', () => {
  const document = scene(TWO_CUTS)
  const camera = document.content.nodes.find((n) => n.id === 'camera_1')
  delete camera.name
  const plan = buildReviewPlan(document)
  assert.equal(plan.cuts[0].cameraName, 'camera_1')
  assert.equal(plan.cuts[0].frames[0].label, 'cut_1 · camera_1 · 0:00 (0f)')
})
