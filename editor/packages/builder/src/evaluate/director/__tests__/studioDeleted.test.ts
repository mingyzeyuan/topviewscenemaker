import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument } from '../../../contract/types'
import { localDeletedRefs, mergeDeletedRefs, trackedIds } from '../studio/deleted'

// Topview Director (Pitfall 2): Studio-side tombstones. Ids the Director tracks, local deletes since the baseline
// (minus the Director's own removals) and the merge with the server tombstones (studio wins).

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

const MOVE = 'phase31_camera__c_c1__move'

test('trackedIds: nodes, waypoint path and script clips, <cut>__move clips; no other camera motion clips', () => {
  const doc = fixture()
  doc.content.timeline.animation.cameraMotionClips!.push({
    ...structuredClone(doc.content.timeline.animation.cameraMotionClips![0]),
    id: 'upstream_cam_clip',
  })
  const ids = trackedIds(doc)
  for (const id of ['cam-main', 'tietou_liu', 'zhanggui', 'door', 'cam_ots']) assert.ok(ids.has(id), id)
  assert.ok(ids.has('phase31_camera__p_liu_walk'))
  assert.ok(ids.has('phase31_camera__l_enter') && ids.has('phase31_camera__l_answer'))
  assert.ok(ids.has(MOVE) && ids.has('phase31_camera__c_c4__move'))
  assert.equal(ids.has('upstream_cam_clip'), false)
  assert.equal(ids.has('phase31_camera__c_c1'), false, 'cuts are not entities')
  assert.equal(trackedIds({} as DirectorDocument).size, 0)
})

test('localDeletedRefs: ids gone since the baseline, minus the Director\'s own removals, sorted', () => {
  const doc = fixture()
  const baseline = trackedIds(doc)
  assert.deepEqual(localDeletedRefs(baseline, doc, new Set()), [])
  const anim = doc.content.timeline.animation
  anim.cameraMotionClips = anim.cameraMotionClips!.filter((c) => c.id !== MOVE)
  anim.scriptClips = anim.scriptClips!.filter((c) => c.id !== 'phase31_camera__l_ask')
  assert.deepEqual(localDeletedRefs(baseline, doc, new Set()), [
    { id: 'phase31_camera__c_c1__move', by: 'studio' },
    { id: 'phase31_camera__l_ask', by: 'studio' },
  ])
  assert.deepEqual(localDeletedRefs(baseline, doc, new Set([MOVE])), [{ id: 'phase31_camera__l_ask', by: 'studio' }])
})

test('mergeDeletedRefs: one entry per id, studio wins over cli, sorted by id', () => {
  const merged = mergeDeletedRefs(
    [{ id: 'b', by: 'cli' }, { id: 'a', by: 'cli' }, { id: 'c', by: 'studio' }],
    [{ id: 'b', by: 'studio' }, { id: 'd', by: 'studio' }],
  )
  assert.deepEqual(merged, [
    { id: 'a', by: 'cli' },
    { id: 'b', by: 'studio' },
    { id: 'c', by: 'studio' },
    { id: 'd', by: 'studio' },
  ])
  assert.deepEqual(mergeDeletedRefs([], []), [])
})
