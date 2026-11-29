import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import { makeEmptyDraft } from '../../contract/emptyDraft'
import type { DirectorDocument } from '../../contract/types'
import { DirectorDoc } from '../../document/DirectorDoc'
import { DocSnapshotCommand, snapshotDocState } from '../../document/DocSnapshotCommand'
import { History } from '../../document/History'
import type { DirectorEngine } from '../../engine/DirectorEngine'
import type { HostAdapter } from '../../host/types'
import { EditorStore } from '../../stores/EditorStore'
import { unlockedNodeIds } from '../../stores/nodeSelection'
import { DirectorWorkspace, isDirectorDocument } from '../directorWorkspace'
import { StudioSession } from '../StudioSession'

// Topview Director (D-01, SHOT-03, Pitfall 2): the Director workspace session layer. One apply = one undo step,
// a refused edit or a write-locked session changes nothing, the flag sits beside upstream Scene/Film, director
// projects open in the Director once per load, and Studio deletes are passed to the edit core as tombstones.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)

const C1 = 'phase31_camera__c_c1'
const C2 = 'phase31_camera__c_c2'
const C4 = 'phase31_camera__c_c4'
const MOVE_C1 = `${C1}__move`
const MOVE_C4 = `${C4}__move`

function exportFixture(): DirectorDocument {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

function engineStub(): DirectorEngine {
  const state = { currentFrame: 12 }
  return {
    get currentFrame() { return state.currentFrame },
    set currentFrame(frame: number) { state.currentFrame = frame },
    poseBank: { get: () => ({ bonesLoaded: true }) },
    pause() {},
    play() {},
    seek(frame: number) { state.currentFrame = frame },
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
  } as unknown as DirectorEngine
}

function setup(doc: DirectorDocument = exportFixture(), opts: { ready?: boolean } = {}) {
  const model = new DirectorDoc()
  model.replace(doc)
  const editor = new EditorStore('director-ws')
  editor.autoKeyframe = false
  if (opts.ready) editor.setReady(true)
  const history = new History()
  const adapter = { saveDocumentState: async () => {} } as unknown as HostAdapter<DirectorDocument>
  const session = new StudioSession(engineStub(), model, editor, history, adapter)
  return { model, editor, history, session }
}

const live = (s: StudioSession): DirectorDocument => s.docModel.toContract() as DirectorDocument
const json = (v: unknown): string => JSON.stringify(v)
const cuts = (d: DirectorDocument) => d.content.editorial!.sequences.find((s) => s.id === d.content.editorial!.activeSequenceId)!.clips
const moveIds = (d: DirectorDocument) => (d.content.timeline.animation.cameraMotionClips ?? []).map((c) => c.id)

/** Delete a clip the way Scene mode does: one DocSnapshotCommand outside the workspace. */
function deleteInScene(session: StudioSession, clipId: string): void {
  const before = snapshotDocState(session.docModel)!
  const doc = structuredClone(before.doc)
  const anim = doc.content.timeline.animation
  anim.cameraMotionClips = (anim.cameraMotionClips ?? []).filter((c) => c.id !== clipId)
  session.history.execute(new DocSnapshotCommand('delete clip', session.docModel, before, { ...before, doc }))
}

test('isDirectorDocument: director data yes, an empty draft no', () => {
  assert.equal(isDirectorDocument(exportFixture()), true)
  assert.equal(isDirectorDocument(null), false)
  const empty = makeEmptyDraft('empty', 30, 120)
  assert.equal(isDirectorDocument(empty), false)
  const cutsOnly = makeEmptyDraft('cuts', 30, 120)
  cutsOnly.content.editorial = { version: 1, activeSequenceId: 'director_cuts', sequences: [{ id: 'director_cuts', clips: [] }] }
  assert.equal(isDirectorDocument(cutsOnly), true)
  const tagged = makeEmptyDraft('node', 30, 120)
  const zhang = structuredClone(exportFixture().content.nodes.find((n) => n.id === 'zhanggui')!)
  delete (zhang as { director?: unknown }).director
  tagged.content.nodes.push(zhang)
  assert.equal(isDirectorDocument(tagged), false, 'a plain character is not director data')
  ;(zhang as { director?: unknown }).director = { color: { hex: '#1F5FE0', name: 'blue' } }
  assert.equal(isDirectorDocument(tagged), true)
  const setting = makeEmptyDraft('setting', 30, 120)
  ;(setting.content as { director?: unknown }).director = { setting: { text: 'a tavern' } }
  assert.equal(isDirectorDocument(setting), true)
})

test('apply: one cut edit = one undo step; undo restores the cut list exactly, redo re-applies', () => {
  const { session, history } = setup()
  const ws = new DirectorWorkspace(session)
  const before = json(cuts(live(session)))
  assert.equal(ws.apply('re-assign cut', [{ op: 'cut', id: C2, camera: 'cam_ots' }]), null)
  assert.equal(cuts(live(session)).find((c) => c.id === C2)!.cameraNodeId, 'cam_ots')
  assert.equal(history.canUndo, true)
  assert.equal(history.undoStack.length, 1)
  assert.equal(ws.lastFailure, null)
  const after = json(cuts(live(session)))
  history.undo()
  assert.equal(json(cuts(live(session))), before)
  history.redo()
  assert.equal(json(cuts(live(session))), after)
})

test('apply: two applies = two steps; the same mergeKey inside the merge window = one step', () => {
  const { session, history } = setup()
  const ws = new DirectorWorkspace(session)
  assert.equal(ws.apply('note', [{ op: 'cut', id: C2, shot: { intent: 'a' } }]), null)
  assert.equal(ws.apply('note', [{ op: 'cut', id: C2, shot: { intent: 'ab' } }]), null)
  assert.equal(history.undoStack.length, 2)

  const other = setup()
  const ws2 = new DirectorWorkspace(other.session)
  const original = json(live(other.session))
  assert.equal(ws2.apply('intent', [{ op: 'cut', id: C2, shot: { intent: 'a' } }], { mergeKey: `director-cut-intent:${C2}` }), null)
  assert.equal(ws2.apply('intent', [{ op: 'cut', id: C2, shot: { intent: 'ab' } }], { mergeKey: `director-cut-intent:${C2}` }), null)
  assert.equal(other.history.undoStack.length, 1)
  other.history.undo()
  assert.equal(json(live(other.session)), original)
})

test('apply: a refused edit returns the edit core failure, changes nothing and adds no undo entry', () => {
  const { session, history } = setup()
  const ws = new DirectorWorkspace(session)
  const before = json(live(session))
  const f1 = ws.apply('bad camera', [{ op: 'cut', id: C2, camera: 'no_such_camera' }])
  assert.equal(f1?.code, 'DIRECTOR_TARGET_NOT_FOUND')
  assert.deepEqual(ws.lastFailure, f1)
  const f2 = ws.apply('bad op', [{ op: 'nope' }])
  assert.equal(f2?.code, 'DIRECTOR_EDIT_INVALID')
  assert.equal(json(live(session)), before)
  assert.equal(history.undoStack.length, 0)
  assert.equal(ws.apply('ok', [{ op: 'cut', id: C2, shot: { intent: 'x' } }]), null)
  assert.equal(ws.lastFailure, null, 'a successful apply clears the failure')
})

test('write lock: apply refuses with write-locked, beginDrag returns false, nothing changes', () => {
  const { session, history } = setup()
  const ws = new DirectorWorkspace(session)
  session.hostReadOnly = true
  const before = json(live(session))
  const f = ws.apply('re-assign', [{ op: 'cut', id: C2, camera: 'cam_ots' }])
  assert.equal(f?.code, 'write-locked')
  assert.equal(ws.lastFailure?.code, 'write-locked')
  assert.equal(json(live(session)), before)
  assert.equal(history.undoStack.length, 0)
  assert.equal(ws.beginDrag(), false)
  assert.equal(session.interactionActive, false)
})

test('drag guards: beginDrag/endDrag toggle the interaction; apply during a drag is a programming error', () => {
  const { session } = setup()
  const ws = new DirectorWorkspace(session)
  assert.equal(ws.beginDrag(), true)
  assert.equal(session.interactionActive, true)
  assert.throws(() => ws.apply('mid-drag', [{ op: 'cut', id: C2, shot: { intent: 'x' } }]), /endDrag/)
  ws.endDrag()
  assert.equal(session.interactionActive, false)
  assert.equal(ws.apply('drop', [{ op: 'cut', id: C2, shot: { intent: 'x' } }]), null)
  assert.equal(session.history.undoStack.length, 1)
  const none = setup(makeEmptyDraft('x', 30, 120))
  none.session.docModel.replace(null)
  assert.equal(new DirectorWorkspace(none.session).beginDrag(), false)
})

test('enter/leave: the Director flag sits beside upstream workspaceMode', () => {
  const { session, editor } = setup(makeEmptyDraft('modes', 30, 120))
  const ws = new DirectorWorkspace(session)
  session.setWorkspaceMode('film')
  assert.equal(editor.workspaceMode, 'film')
  ws.enter()
  assert.equal(editor.workspaceMode, 'scene')
  assert.equal(ws.active, true)
  ws.leave('film')
  assert.equal(ws.active, false)
  assert.equal(editor.workspaceMode, 'film')
  ws.enter()
  ws.leave('scene')
  assert.equal(ws.active, false)
  assert.equal(editor.workspaceMode, 'scene')
})

test('default for director projects: on ready, or at creation when already ready; empty drafts stay in Scene', async () => {
  const a = setup()
  const wa = new DirectorWorkspace(a.session)
  assert.equal(wa.active, false)
  a.editor.setReady(true)
  assert.equal(wa.active, true)

  const b = setup(exportFixture(), { ready: true })
  const wb = new DirectorWorkspace(b.session)
  assert.equal(wb.active, true)
  wb.leave('scene')
  assert.equal(wb.active, false, 'once per load')

  const c = setup(makeEmptyDraft('empty', 30, 120))
  const wc = new DirectorWorkspace(c.session)
  c.editor.setReady(true)
  assert.equal(wc.active, false)
  // an agent reload with a director document does not flip ready, so the flag stays as it is
  assert.equal(await c.session.save(), null)
  assert.equal(await c.session.applyHostDocument(exportFixture(), null, 'agent'), true)
  assert.equal(wc.active, false)
  assert.equal(c.editor.ready, true)
  wa.dispose()
  wb.dispose()
  wc.dispose()
})

test('Pitfall 2: a move clip deleted in Scene mode is not recreated by a Director edit of another cut', () => {
  const { session, editor } = setup(exportFixture(), { ready: true })
  const ws = new DirectorWorkspace(session)
  assert.ok(moveIds(live(session)).includes(MOVE_C1))
  deleteInScene(session, MOVE_C1)
  assert.deepEqual(ws.deletedRefs(), [{ id: MOVE_C1, by: 'studio' }])
  assert.equal(ws.apply('note', [{ op: 'cut', id: C2, shot: { intent: 'waits at the door' } }]), null)
  assert.equal(moveIds(live(session)).includes(MOVE_C1), false, 'still deleted')
  assert.ok(editor.ready)

  // the Director's own removal (push-in -> static) is not a Studio delete; the move kind change back recreates it
  assert.equal(ws.apply('static', [{ op: 'cut', id: C4, shot: { move: 'static' } }]), null)
  assert.equal(moveIds(live(session)).includes(MOVE_C4), false)
  assert.equal(ws.deletedRefs().some((r) => r.id === MOVE_C4), false)
  assert.equal(ws.apply('push-in', [{ op: 'cut', id: C4, shot: { move: 'push-in' } }]), null)
  assert.ok(moveIds(live(session)).includes(MOVE_C4))
  // a clip the Director created after the baseline and the user then deleted counts as a Studio delete too
  deleteInScene(session, MOVE_C4)
  assert.ok(ws.deletedRefs().some((r) => r.id === MOVE_C4 && r.by === 'studio'))
})

test('server tombstones merge with local deletes (studio wins); rebaseline forgets local deletes', () => {
  const { session } = setup(exportFixture(), { ready: true })
  const ws = new DirectorWorkspace(session)
  ws.setServerDeleted([{ id: 'old_clip', by: 'cli' }, { id: MOVE_C1, by: 'cli' }])
  deleteInScene(session, MOVE_C1)
  assert.deepEqual(ws.deletedRefs(), [{ id: 'old_clip', by: 'cli' }, { id: MOVE_C1, by: 'studio' }])
  ws.rebaseline()
  assert.deepEqual(ws.deletedRefs(), [{ id: 'old_clip', by: 'cli' }, { id: MOVE_C1, by: 'cli' }])
})

test('view state: select, view, lines, seek clamps the playhead and moves the scene frame', () => {
  const { session } = setup()
  const ws = new DirectorWorkspace(session)
  assert.equal(ws.view, 'cut')
  assert.equal(ws.linesVisible, true)
  assert.equal(ws.selection, null)
  ws.select({ kind: 'cut', id: C2 })
  assert.deepEqual(ws.selection, { kind: 'cut', id: C2 })
  ws.setView('free')
  ws.setLinesVisible(false)
  assert.equal(ws.view, 'free')
  assert.equal(ws.linesVisible, false)
  ws.seek(100)
  assert.equal(ws.playhead, 100)
  assert.equal(session.engine.currentFrame, 100)
  ws.seek(10_000)
  assert.equal(ws.playhead, 359)
  ws.seek(-5)
  assert.equal(ws.playhead, 0)
})

test('select: a cut or a waypoint opens the right panel (D-14, D-15); a line or null leaves it as it is', () => {
  const { session, editor } = setup()
  const ws = new DirectorWorkspace(session)
  editor.inspectorOpen = false
  ws.select({ kind: 'cut', id: C2 })
  assert.equal(editor.inspectorOpen, true)
  editor.inspectorOpen = false
  ws.select({ kind: 'waypoint', clipId: 'path_a', waypointId: 'w1' })
  assert.equal(editor.inspectorOpen, true)
  editor.inspectorOpen = false
  ws.select({ kind: 'line', id: 'l1' })
  assert.equal(editor.inspectorOpen, false)
  ws.select(null)
  assert.equal(editor.inspectorOpen, false)
  editor.inspectorOpen = true
  ws.select({ kind: 'line', id: 'l1' })
  ws.select(null)
  assert.equal(editor.inspectorOpen, true)
})

test('unlockedNodeIds (Phase 5.1 D-02): ids under a locked group are dropped from the marquee and gizmo ids', () => {
  const nodes = [
    { id: 'g', locked: true },
    { id: 'a', locked: false, parentId: 'g' },
    { id: 'b', locked: false },
  ]
  assert.deepEqual(unlockedNodeIds(nodes, ['a', 'b']), ['b'])
})
