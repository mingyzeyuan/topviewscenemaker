import { test } from 'vitest'
import assert from 'node:assert/strict'
import { makeEmptyDraft } from '../../contract/emptyDraft'
import type { DirectorDocument, DraftNode } from '../../contract/types'
import { EditorStore } from '../../stores/EditorStore'
import { StudioSession } from '../../sync/StudioSession'
import { DirectorDoc } from '../../document/DirectorDoc'
import { History } from '../../document/History'
import { FCurveSet } from '../../evaluate/curves/FCurveSet'
import type { DirectorEngine } from '../../engine/DirectorEngine'
import type { HostAdapter } from '../../host/types'

// Topview Director (D-15): an agent change read from disk becomes one undo step.

const charNode = (id: string): DraftNode => ({
  id,
  type: 'character',
  name: id,
  visible: true,
  locked: false,
  transform: {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
  },
  character: {
    placeholder: false,
    gender: 'unknown',
    motionId: null,
    appearance: { color: '#7fb2e0' },
    label: { showLabel: true, scale: 1, yOffset: 0 },
    animation: { mode: 'pose', posePresetId: 'tpose', controlValues: {} },
  },
})

function engineStub(): DirectorEngine {
  const engineState = { currentFrame: 0 }
  return {
    get currentFrame() { return engineState.currentFrame },
    set currentFrame(frame: number) { engineState.currentFrame = frame },
    poseBank: { get: () => ({ bonesLoaded: true }) },
    syncPathNodes() {},
    syncGizmo() {},
    syncPathSelection() {},
    syncCameraMotionGuide() {},
    removeNode() {},
    setFcurves() {},
    setEvalContext() {},
    applyLiveNodeTransform() {},
    seek(frame: number) {
      engineState.currentFrame = frame
    },
    setStagedTransform() {},
    clearStagedTransforms() {},
    hasStagedTransform() { return false },
    getNodeSnapshot() { return null },
    setPoseEditingId() {},
    invalidate() {},
  } as unknown as DirectorEngine
}

/** Doc A (one character c1), saved through a stub adapter so the session starts clean. */
async function fixture() {
  const model = new DirectorDoc()
  const doc = makeEmptyDraft('host-reload', 30, 300)
  doc.content.nodes.push(charNode('c1'))
  model.replace(doc)
  const editor = new EditorStore('host-reload')
  editor.autoKeyframe = false
  const history = new History()
  const adapter = { saveDocumentState: async () => {} } as unknown as HostAdapter<DirectorDocument>
  const session = new StudioSession(engineStub(), model, editor, history, adapter)
  assert.equal(await session.save(), null)
  assert.equal(session.dirty, false)
  return { model, editor, history, session }
}

/** What the agent wrote to disk: the current document plus character c2. */
function withC2(model: DirectorDoc): DirectorDocument {
  const next = JSON.parse(JSON.stringify(model.toContract())) as DirectorDocument
  next.content.nodes.push(charNode('c2'))
  return next
}

const nodeIds = (model: DirectorDoc): string[] => model.toContract()!.content.nodes.map((n) => n.id)

test('T1 clean session: applyHostDocument applies the agent change as exactly one undo step', async () => {
  const { model, history, session } = await fixture()
  const depth = history.undoStack.length
  const ok = await session.applyHostDocument(withC2(model), null, 'agent')
  assert.equal(ok, true)
  assert.deepEqual(nodeIds(model), ['c1', 'c2'])
  assert.equal(history.undoStack.length, depth + 1)
  assert.equal(session.dirty, false)
})

test('T2 earlier undo history is kept: undo twice returns to the doc before the Studio edit', async () => {
  const { model, history, session } = await fixture()
  const original = JSON.stringify(model.toContract()!.content)
  assert.equal(session.renameNode('c1', 'hero'), null)
  assert.equal(history.undoStack.length, 1)
  assert.equal(await session.save(), null)
  assert.equal(session.dirty, false)

  assert.equal(await session.applyHostDocument(withC2(model), null, 'agent'), true)
  assert.equal(history.undoStack.length, 2)

  session.undo()
  assert.deepEqual(nodeIds(model), ['c1'])
  assert.equal(model.toContract()!.content.nodes[0].name, 'hero')
  session.undo()
  assert.equal(JSON.stringify(model.toContract()!.content), original)
})

test('T3 undoing the agent step reverts it and leaves the session dirty for autosave', async () => {
  const { model, session } = await fixture()
  assert.equal(await session.applyHostDocument(withC2(model), null, 'agent'), true)
  session.undo()
  assert.deepEqual(nodeIds(model), ['c1'])
  assert.equal(session.dirty, true)
})

test('T4 refuses while Studio has unsaved edits: returns false and changes nothing', async () => {
  const { model, history, session } = await fixture()
  const next = withC2(model)
  assert.equal(session.renameNode('c1', 'hero'), null)
  assert.equal(session.dirty, true)
  const before = JSON.stringify(model.toContract())
  const depth = history.undoStack.length

  assert.equal(await session.applyHostDocument(next, null, 'agent'), false)
  assert.equal(JSON.stringify(model.toContract()), before)
  assert.equal(history.undoStack.length, depth)
})

test('T5 refuses while hydrating and while a keyframe is pending', async () => {
  const { model, editor, history, session } = await fixture()
  const before = JSON.stringify(model.toContract())
  const depth = history.undoStack.length

  session.hydrating = true
  assert.equal(await session.applyHostDocument(withC2(model), null, 'agent'), false)
  session.hydrating = false

  editor.mergePendingKeyframe({ nodeId: 'c1', frame: 0, position: [1, 0, 0] })
  assert.equal(editor.pendingKeyframes.length, 1)
  assert.equal(await session.applyHostDocument(withC2(model), null, 'agent'), false)

  assert.equal(JSON.stringify(model.toContract()), before)
  assert.equal(history.undoStack.length, depth)
})

test('T6 fcurves: null keeps the current curves, a compact object replaces them', async () => {
  const { model, history, session } = await fixture()
  const current = FCurveSet.empty()
  current.upsertKey('c1', 'transform.position', 0, 0, 1)
  model.setFcurves(current)
  assert.equal(await session.save(), null)
  const encodedBefore = JSON.stringify(model.fcurves!.encode())

  assert.equal(await session.applyHostDocument(withC2(model), null, 'agent'), true)
  assert.equal(JSON.stringify(model.fcurves!.encode()), encodedBefore)

  const agentCurves = FCurveSet.empty()
  agentCurves.upsertKey('c2', 'transform.position', 0, 0, 5)
  const next = JSON.parse(JSON.stringify(model.toContract())) as DirectorDocument
  assert.equal(await session.applyHostDocument(next, agentCurves.encode(), 'agent'), true)
  assert.equal(model.fcurves!.hasTrack('c2', 'transform.position'), true)
  assert.equal(model.fcurves!.hasTrack('c1', 'transform.position'), false)
  assert.equal(history.undoStack.length, 2)
  assert.equal(session.dirty, false)
})
