import assert from 'node:assert/strict'
import { test } from 'vitest'
import * as api from '../../index'

test('Phase 2 pure API is exported from @topview/3d-builder/evaluate', () => {
  const fns = [
    'evaluateWaypointPaths',
    'buildWaypointPlan',
    'waypointPlanFor',
    'sampleWaypointPlan',
    'yawOf',
    'lerpYaw',
    'normalizeYaw',
    'facingYawAt',
    'validateScriptClips',
    'validateWaypointPaths',
    'pruneDirectorReferences',
    'frameCount',
    'containsFrame',
    'rangesOverlap',
    'promptSeconds',
    'formatPromptSeconds',
    'formatPromptRange',
  ]
  const exported = api as unknown as Record<string, unknown>
  for (const name of fns) assert.equal(typeof exported[name], 'function', name)
  for (const name of ['WAYPOINT_EASE_SECONDS', 'WAYPOINT_TURN_SECONDS', 'WAYPOINT_SPEED_RATIO_WARN']) {
    assert.equal(typeof exported[name], 'number', name)
  }
  assert.equal(api.formatPromptRange({ frameStart: 0, frameEnd: 119 }, 24), '[0:00-0:05]')
})

test('Phase 4 export API is exported from @topview/3d-builder/evaluate', () => {
  const exported = api as unknown as Record<string, unknown>
  for (const name of ['buildExportPlan', 'planSegments', 'compileShotList', 'validFrames', 'mergeProfile', 'segmentPictures', 'compileSegmentPrompt']) {
    assert.equal(typeof exported[name], 'function', name)
  }
  assert.equal(typeof exported.RENDER_PROFILES, 'object')
})

test('Phase 5 identity colour API is exported from @topview/3d-builder/evaluate', () => {
  const exported = api as unknown as Record<string, unknown>
  for (const name of ['deltaE2000', 'deltaE2000Lab', 'nearestPaletteName', 'parseColorInput', 'characterColors']) {
    assert.equal(typeof exported[name], 'function', name)
  }
  assert.ok(Array.isArray(exported.IDENTITY_PALETTE), 'IDENTITY_PALETTE')
  assert.equal(exported.COLOR_CLOSE_DELTA_E, 15)
})

test('Phase 5 cut inspector API: move field kinds and value limits are exported (05-12)', () => {
  const exported = api as unknown as Record<string, unknown>
  assert.equal(typeof exported.moveValueError, 'function')
  assert.equal(typeof exported.MOVE_FIELD_KINDS, 'object')
  assert.deepEqual(api.MOVE_FIELD_KINDS.zoom, ['push-in', 'pull-out'])
  assert.deepEqual(api.MOVE_FIELD_KINDS.side, ['follow'])
  assert.equal(typeof api.moveValueError('lag', -1), 'string')
  assert.equal(api.moveValueError('lag', 0.5), null)
  assert.equal(api.moveValueError('lens', 35), null)
  assert.equal(typeof api.moveValueError('distance', 50), 'string')
})

test('existing exports are still there (additive change)', () => {
  const exported = api as unknown as Record<string, unknown>
  for (const name of ['evaluateFrame', 'sceneFromDocument', 'FCurveSet', 'formatTimecode', 'validateEditorial']) {
    assert.ok(exported[name], name)
  }
})
