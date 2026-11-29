import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { makeEmptyDraft } from '../../contract/emptyDraft'
import type { DirectorDocument } from '../../contract/types'
import { DirectorDoc } from '../../document/DirectorDoc'
import { History } from '../../document/History'
import type { DirectorEngine } from '../../engine/DirectorEngine'
import type { FilmPlaybackSnapshot } from '../../engine/FilmPlaybackController'
import { buildExportPlan } from '../../evaluate/director/export'
import type { HostAdapter } from '../../host/types'
import { EditorStore } from '../../stores/EditorStore'
import { DirectorWorkspace } from '../directorWorkspace'
import { StudioSession } from '../StudioSession'

// Topview Director (05-11, SHOT-04): live-cut playback in the Director. Playing the cut list shows, at every
// sequence frame, the camera of the export plan shot covering that frame (what plays is what exports); Free view
// plays the same clock through the scene frame; no cuts falls back to scene playback; leaving ends the preview.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)

const exportFixture = (): DirectorDocument => JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument

interface Calls {
  program: [number, string][]
  seeks: number[]
  begin: number
  end: number
  frameListeners: Set<(f: number) => void>
}

function engineStub(calls: Calls): DirectorEngine {
  const state = { currentFrame: 12 }
  return {
    get currentFrame() { return state.currentFrame },
    set currentFrame(frame: number) { state.currentFrame = frame },
    poseBank: { get: () => ({ bonesLoaded: true }) },
    pause() {},
    play() {},
    startAmbient() {},
    stopAmbient() {},
    seek(frame: number) {
      state.currentFrame = frame
      calls.seeks.push(frame)
    },
    on(event: string, fn: (f: number) => void) {
      if (event !== 'frame') return () => {}
      calls.frameListeners.add(fn)
      return () => calls.frameListeners.delete(fn)
    },
    setOrbitEnabled() {},
    beginProgramPreview() { calls.begin += 1 },
    endProgramPreview() { calls.end += 1 },
    previewProgramFrame(sourceFrame: number, cameraId: string) { calls.program.push([sourceFrame, cameraId]) },
    syncPathNodes() {},
    syncGizmo() {},
    syncPathSelection() {},
    syncCameraMotionGuide() {},
    removeNode() {},
    setFcurves() {},
    setEvalContext() {},
    applyLiveNodeTransform() {},
    setPoseEditingId() {},
    setStagedTransform() {},
    clearStagedTransforms() {},
    hasStagedTransform() { return false },
    getNodeSnapshot() { return null },
    invalidate() {},
  } as unknown as DirectorEngine
}

function setup(doc: DirectorDocument = exportFixture()) {
  const calls: Calls = { program: [], seeks: [], begin: 0, end: 0, frameListeners: new Set() }
  const model = new DirectorDoc()
  model.replace(doc)
  const editor = new EditorStore('director-playback')
  editor.autoKeyframe = false
  editor.setReady(true)
  const history = new History()
  const adapter = { saveDocumentState: async () => {} } as unknown as HostAdapter<DirectorDocument>
  const session = new StudioSession(engineStub(calls), model, editor, history, adapter)
  const ws = new DirectorWorkspace(session)
  const reset = () => {
    calls.program.length = 0
    calls.seeks.length = 0
    calls.begin = 0
    calls.end = 0
  }
  return { session, editor, ws, calls, reset }
}

const tick = (sequenceFrame: number, mode: FilmPlaybackSnapshot['mode'] = 'sequence'): FilmPlaybackSnapshot =>
  ({ mode, sequenceFrame, sourcePreviewFrame: 0 })

beforeEach(() => {
  // the controller's clock is driven by hand (handleTick); the real rAF loop must not run in Node
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
})

test('Cut view: every sequence frame shows the camera of the export plan shot covering it (SHOT-04)', () => {
  const doc = exportFixture()
  const plan = buildExportPlan(doc, null, { profile: 'generic' })
  assert.equal(plan.ok, true)
  if (!plan.ok) return
  const expected: string[] = []
  for (const shot of plan.shots) {
    for (let f = shot.edit.frameStart; f <= shot.edit.frameEnd; f++) {
      assert.equal(expected[f], undefined, `frame ${f} is covered by one shot`)
      expected[f] = shot.cameraNodeId
    }
  }
  assert.equal(expected.length, plan.sequence.frames)
  assert.equal(expected.length, 360)

  const { ws, calls, reset } = setup(doc)
  assert.equal(ws.active, true)
  assert.equal(ws.view, 'cut')
  ws.seek(0)
  ws.togglePlay()
  assert.equal(ws.playing, true)
  assert.ok(calls.begin > 0, 'Cut view begins the program preview')
  reset()
  for (let f = 0; f < expected.length; f++) {
    ws.handleTick(tick(f))
    assert.equal(ws.playhead, f, `playhead follows at ${f}`)
  }
  assert.equal(calls.program.length, expected.length)
  for (let f = 0; f < expected.length; f++) {
    assert.deepEqual(calls.program[f], [f, expected[f]], `frame ${f}`)
  }
  assert.equal(calls.seeks.length, 0, 'Cut view does not move the scene clock while playing')
})

test('Cut view: play starts at the playhead; pause sets the scene frame to the playhead and keeps the shot', () => {
  const { ws, session, calls, reset } = setup()
  ws.seek(200)
  reset()
  ws.togglePlay()
  assert.equal(session.playback.getSnapshot().mode, 'sequence')
  assert.equal(session.playback.getSnapshot().sequenceFrame, 200)
  ws.handleTick(tick(210))
  reset()
  ws.togglePlay()
  assert.equal(ws.playing, false)
  assert.equal(session.playback.getSnapshot().mode, 'idle')
  assert.equal(ws.playhead, 210)
  assert.equal(session.engine.currentFrame, 210)
  assert.deepEqual(calls.program.at(-1), [210, 'cam_master'])
})

test('reaching the end pauses at the last frame', () => {
  const { ws, session } = setup()
  ws.seek(350)
  ws.togglePlay()
  ws.handleTick(tick(358))
  ws.handleTick(tick(359, 'idle'))
  assert.equal(ws.playing, false)
  assert.equal(ws.playhead, 359)
  assert.equal(session.engine.currentFrame, 359)
})

test('Free view: the same clock moves the scene frame, no program preview', () => {
  const { ws, calls, reset } = setup()
  ws.setView('free')
  ws.seek(0)
  reset()
  ws.togglePlay()
  assert.equal(calls.begin, 0)
  assert.equal(calls.program.length, 0)
  reset()
  for (let f = 0; f < 360; f++) ws.handleTick(tick(f))
  assert.equal(calls.program.length, 0)
  assert.deepEqual(calls.seeks, Array.from({ length: 360 }, (_, f) => f))
})

test('C toggles view: switching to Free ends the program preview, back to Cut previews the shot at the playhead', () => {
  const { ws, calls, reset } = setup()
  ws.seek(150)
  reset()
  ws.setView('free')
  assert.equal(calls.end, 1)
  reset()
  ws.setView('cut')
  assert.ok(calls.begin > 0)
  assert.deepEqual(calls.program.at(-1), [150, 'cam_master'])
})

test('seek in Cut view previews the shot under the frame; currentShot names it', () => {
  const { ws, calls, reset } = setup()
  reset()
  ws.seek(310)
  assert.deepEqual(calls.program.at(-1), [310, 'cam_cu_zhang'])
  assert.deepEqual(ws.currentShot, {
    cutId: 'phase31_camera__c_c4',
    cameraId: 'cam_cu_zhang',
    cameraName: '掌柜特写',
    index: 4,
  })
})

test('no cuts: play falls back to scene playback and the playhead follows the engine frame', () => {
  const doc = exportFixture()
  doc.content.editorial = { version: 1, activeSequenceId: 'director_cuts', sequences: [{ id: 'director_cuts', clips: [] }] }
  const { ws, editor, session, calls, reset } = setup(doc)
  assert.equal(ws.active, true)
  reset()
  ws.togglePlay()
  assert.equal(editor.playing, true)
  assert.equal(ws.playing, true)
  assert.equal(session.playback.getSnapshot().mode, 'idle')
  assert.equal(calls.program.length, 0)
  for (const fn of calls.frameListeners) fn(42)
  assert.equal(ws.playhead, 42)
  assert.equal(ws.currentShot, null)
  ws.togglePlay()
  assert.equal(editor.playing, false)
  assert.equal(ws.playing, false)
  assert.equal(calls.frameListeners.size, 0)
})

test('leave() pauses the program clock and ends the program preview', () => {
  const { ws, session, calls, reset } = setup()
  ws.seek(100)
  ws.togglePlay()
  ws.handleTick(tick(120))
  reset()
  ws.leave('scene')
  assert.equal(ws.active, false)
  assert.equal(ws.playing, false)
  assert.equal(session.playback.getSnapshot().mode, 'idle')
  assert.ok(calls.end >= 1)
  assert.equal(session.engine.currentFrame, 120)
  ws.handleTick(tick(130))
  assert.equal(calls.program.length, 0, 'ticks after leaving are ignored')
})
