import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as THREE from 'three'
import { test } from 'vitest'
import type { DirectorDocument } from '../../contract/types'
import { DirectorDoc } from '../../document/DirectorDoc'
import { applyDirectorEdits } from '../../evaluate/director/edits'
import { stableStringify } from '../../evaluate/director/sceneScript'
import { History } from '../../document/History'
import type { DirectorEngine } from '../../engine/DirectorEngine'
import { moveWaypoint } from '../../evaluate/director/studio/pathEdits'
import type { HostAdapter } from '../../host/types'
import { EditorStore } from '../../stores/EditorStore'
import { DirectorWorkspace } from '../directorWorkspace'
import { StudioSession } from '../StudioSession'

// Topview Director (D-03, PATH-04/05): the workspace draws waypoint paths on the engine scene (reached through the
// duck-typed pathGuideHostOf) while the Director is active, visible in Free view only, and add-path mode appends
// waypoints through the shared edit core.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)
const LIU = 'phase31_camera__p_liu_walk'

function engineStub(scene: THREE.Scene | null): DirectorEngine {
  const state = { currentFrame: 0 }
  const engine: Record<string, unknown> = {
    get currentFrame() { return state.currentFrame },
    poseBank: { get: () => ({ bonesLoaded: true }) },
    pause() {},
    play() {},
    seek(frame: number) { state.currentFrame = frame },
    on() { return () => {} },
    setOrbitEnabled() {},
    beginProgramPreview() {},
    endProgramPreview() {},
    previewProgramFrame() {},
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
  }
  if (scene) engine.scene = scene
  return engine as unknown as DirectorEngine
}

function setup(scene: THREE.Scene | null = new THREE.Scene()) {
  const model = new DirectorDoc()
  model.replace(JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument)
  const editor = new EditorStore('director-paths')
  editor.autoKeyframe = false
  const adapter = { saveDocumentState: async () => {} } as unknown as HostAdapter<DirectorDocument>
  const session = new StudioSession(engineStub(scene), model, editor, new History(), adapter)
  return { session, model, ws: new DirectorWorkspace(session) }
}

const guideRoot = (scene: THREE.Scene) => scene.getObjectByName('__director_path_guide__') ?? null
const pathLine = (scene: THREE.Scene, clipId = LIU) =>
  scene.getObjectByName(`__director_path__:${clipId}`) as THREE.Line | undefined
const live = (s: StudioSession) => s.docModel.toContract() as DirectorDocument
const pathOf = (doc: DirectorDocument, nodeId: string) =>
  (doc.content.timeline.animation.waypointPathClips ?? []).find((c) => c.target.nodeId === nodeId)

test('guide: installed while active, visible in Free view only, removed on leave', () => {
  const scene = new THREE.Scene()
  const { ws } = setup(scene)
  assert.equal(guideRoot(scene), null, 'nothing before the Director is active')
  ws.enter()
  const root = guideRoot(scene)
  assert.ok(root, 'installed on the engine scene')
  assert.equal(root.visible, false, 'Cut view (default) hides it')
  const line = pathLine(scene)!
  assert.equal(`#${(line.material as THREE.LineBasicMaterial).color.getHexString().toUpperCase()}`, '#1F5FE0')
  ws.setView('free')
  assert.equal(root.visible, true)
  ws.setView('cut')
  assert.equal(root.visible, false)
  ws.leave('scene')
  assert.equal(guideRoot(scene), null, 'leave disposes the guide')
  ws.dispose()
})

test('guide: a path edit through apply updates the line points; undo restores them', () => {
  const scene = new THREE.Scene()
  const { ws, session } = setup(scene)
  ws.enter()
  ws.setView('free')
  const before = Array.from(pathLine(scene)!.geometry.getAttribute('position').array)
  const clip = pathOf(live(session), 'tietou_liu')!
  assert.equal(ws.apply('Move waypoint', [moveWaypoint(clip, 'door', -1, -3)]), null)
  const after = Array.from(pathLine(scene)!.geometry.getAttribute('position').array)
  assert.notDeepEqual(after, before)
  const pts: number[][] = []
  for (let i = 0; i < after.length; i += 3) pts.push(after.slice(i, i + 3))
  assert.ok(pts.some((p) => Math.abs(p[0] + 1) < 1e-6 && Math.abs(p[2] + 3) < 1e-6), 'passes the moved waypoint')
  session.history.undo()
  assert.deepEqual(Array.from(pathLine(scene)!.geometry.getAttribute('position').array), before)
  ws.dispose()
  assert.equal(guideRoot(scene), null)
})

test('guide: the selected waypoint highlights its character; no scene host = no guide and no error', () => {
  const scene = new THREE.Scene()
  const { ws } = setup(scene)
  ws.enter()
  const line = pathLine(scene)!
  const plain = line.renderOrder
  ws.select({ kind: 'waypoint', clipId: LIU, waypointId: 'door' })
  assert.equal(ws.pathFocusNodeId, 'tietou_liu')
  assert.ok(pathLine(scene)!.renderOrder > plain)
  ws.dispose()

  const headless = setup(null)
  headless.ws.enter()
  headless.ws.setView('free')
  assert.equal(headless.ws.pathViews.length, 1)
  headless.ws.dispose()
})

test('add mode: startAddPath + addPathPoint create and extend a path at walking speed; finishAddPath clears it', () => {
  const scene = new THREE.Scene()
  const { ws, session } = setup(scene)
  ws.enter()
  assert.equal(ws.addPathPoint(1, 1)?.code, 'no-path-mode')
  ws.startAddPath('zhanggui')
  assert.deepEqual(ws.pathMode, { kind: 'add', character: 'zhanggui' })
  assert.equal(ws.view, 'free', 'add mode works in Free view')
  assert.equal(ws.pathFocusNodeId, 'zhanggui')
  assert.equal(ws.addPathPoint(2.5, 0), null)
  assert.equal(ws.addPathPoint(1, 0, 'Add waypoint'), null)
  const made = pathOf(live(session), 'zhanggui')!
  assert.equal(made.id, 'wpath_zhanggui')
  assert.deepEqual(made.waypoints.map((w) => [w.id, w.x, w.z, w.frame]), [
    ['w1', 2.5, 0, 26],
    ['w2', 1, 0, 26 + 26],
  ])
  assert.ok(pathLine(scene, 'wpath_zhanggui'), 'the new path is drawn')
  assert.equal(session.history.undoStack.length, 2, 'one undo step per point')
  ws.finishAddPath()
  assert.equal(ws.pathMode, null)
  ws.startAddPath('zhanggui')
  ws.leave('scene')
  assert.equal(ws.pathMode, null, 'leaving the Director ends add mode')
  ws.dispose()
})

const MOVE_C1 = 'phase31_camera__c_c1__move'
const moveOf = (doc: DirectorDocument, id = MOVE_C1) =>
  doc.content.timeline.animation.cameraMotionClips.find((c) => c.id === id)
const liuAt = (doc: DirectorDocument) => doc.content.nodes.find((n) => n.id === 'tietou_liu')!.transform

test('placeCharacter (D-13): one undo step moves the placed position, the follow move recompiles; undo / redo', () => {
  const { ws, session } = setup()
  ws.enter()
  const start = live(session)
  const startJson = stableStringify(start)
  // reference: the same move sync without the position change (the fixture's move clips carry an older hash)
  const synced = applyDirectorEdits(start, session.docModel.fcurves?.encode() ?? null, [], { deleted: ws.deletedRefs() })
  assert.equal(synced.ok, true)
  const syncedMove = stableStringify(moveOf((synced as { document: DirectorDocument }).document)!.motion)

  assert.equal(ws.placeCharacter('tietou_liu', 1.25, 2.5, 'Move path start'), null)
  assert.equal(session.history.undoStack.length, 1, 'one undo step')
  const after = live(session)
  assert.deepEqual(liuAt(after).position, { x: 1.25, y: liuAt(start).position.y, z: 2.5 })
  assert.deepEqual(liuAt(after).rotation, liuAt(start).rotation)
  assert.notEqual(stableStringify(moveOf(after)!.motion), syncedMove, 'the follow move on tietou_liu recompiled')
  assert.equal(ws.lastFailure, null)

  session.history.undo()
  assert.equal(stableStringify(live(session)), startJson, 'undo restores the position and the move clip')
  session.history.redo()
  assert.deepEqual(liuAt(live(session)).position, { x: 1.25, y: liuAt(start).position.y, z: 2.5 })
  ws.dispose()
})

test('applyStaged / placeCharacter refusals: write-locked, unknown node, not a character -> failure, no undo entry', () => {
  const { ws, session } = setup()
  const before = stableStringify(live(session))
  session.hostReadOnly = true
  assert.equal(ws.placeCharacter('tietou_liu', 0, 0)?.code, 'write-locked')
  session.hostReadOnly = false
  assert.equal(ws.placeCharacter('nobody', 0, 0)?.code, 'DIRECTOR_TARGET_NOT_FOUND')
  assert.equal(ws.placeCharacter('cam_master', 0, 0)?.code, 'DIRECTOR_TARGET_NOT_FOUND')
  assert.equal(ws.lastFailure?.code, 'DIRECTOR_TARGET_NOT_FOUND')
  assert.equal(ws.applyStaged('noop', () => null)?.code, 'DIRECTOR_TARGET_NOT_FOUND')
  assert.equal(stableStringify(live(session)), before)
  assert.equal(session.history.undoStack.length, 0)
  ws.dispose()
})
