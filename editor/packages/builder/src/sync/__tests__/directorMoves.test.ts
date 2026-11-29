import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, vi } from 'vitest'
import type { CameraMotionClip, DirectorDocument } from '../../contract/types'
import { DirectorDoc } from '../../document/DirectorDoc'
import { DocSnapshotCommand, snapshotDocState } from '../../document/DocSnapshotCommand'
import { History } from '../../document/History'
import type { DirectorEngine } from '../../engine/DirectorEngine'
import type { DirectorShow } from '../../host/directorHost'
import { stableStringify } from '../../evaluate/director/sceneScript'
import type { HostAdapter } from '../../host/types'
import { EditorStore } from '../../stores/EditorStore'
import { DirectorWorkspace } from '../directorWorkspace'
import { StudioSession } from '../StudioSession'

// Topview Director (05-12, D-08, Pitfall 2): cut inspector edits in a Studio session follow the CLI's move rules.
// A shot note leaves the compiled move alone unless its range changes; a move kind change writes or removes
// `<cut>__move`; a clip trimmed in the Scene timeline is kept until Recompile forces it; server tombstones from
// `director show` keep a Studio-deleted clip deleted after a save; the move status mirrors `director show`.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)

const C1 = 'phase31_camera__c_c1'
const C2 = 'phase31_camera__c_c2'
const C4 = 'phase31_camera__c_c4'
const MOVE_C1 = `${C1}__move`
const MOVE_C2 = `${C2}__move`
const MOVE_C4 = `${C4}__move`

const exportFixture = (): DirectorDocument => JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument

function engineStub(): DirectorEngine {
  const state = { currentFrame: 0 }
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

/** A project host: every DirectorHost method, `directorShow` answering `show()`. */
function projectAdapter(show: () => DirectorShow | Promise<DirectorShow>) {
  const directorShow = vi.fn(async () => show())
  const reject = async () => { throw new Error('not used') }
  const adapter = {
    saveDocumentState: async () => {},
    directorExportPreview: reject,
    directorExportStart: reject,
    directorExportStatus: reject,
    directorExportCancel: reject,
    directorFileUrl: () => '',
    directorOpenFolder: reject,
    directorBindReference: reject,
    directorShow,
  }
  return { adapter: adapter as unknown as HostAdapter<DirectorDocument>, directorShow }
}

function setup(adapter: HostAdapter<DirectorDocument> = { saveDocumentState: async () => {} } as unknown as HostAdapter<DirectorDocument>) {
  const model = new DirectorDoc()
  model.replace(exportFixture())
  const editor = new EditorStore('director-moves')
  editor.autoKeyframe = false
  const history = new History()
  const session = new StudioSession(engineStub(), model, editor, history, adapter)
  const ws = new DirectorWorkspace(session)
  return { session, ws, history, editor }
}

const live = (s: StudioSession): DirectorDocument => s.docModel.toContract() as DirectorDocument
const json = (v: unknown): string => JSON.stringify(v)
const moveClips = (d: DirectorDocument): CameraMotionClip[] => d.content.timeline.animation.cameraMotionClips ?? []
const clip = (d: DirectorDocument, id: string) => moveClips(d).find((c) => c.id === id)
const cut = (d: DirectorDocument, id: string) =>
  d.content.editorial!.sequences.find((s) => s.id === d.content.editorial!.activeSequenceId)!.clips.find((c) => c.id === id) as
    { director?: { shot?: Record<string, unknown>; move?: Record<string, unknown> }; sourceFrameEnd: number }

/** Change a clip the way Scene mode does: one DocSnapshotCommand outside the workspace. */
function editInScene(session: StudioSession, change: (clips: CameraMotionClip[]) => CameraMotionClip[]): void {
  const before = snapshotDocState(session.docModel)!
  const doc = structuredClone(before.doc)
  const anim = doc.content.timeline.animation
  anim.cameraMotionClips = change(anim.cameraMotionClips ?? [])
  session.history.execute(new DocSnapshotCommand('scene edit', session.docModel, before, { ...before, doc }))
}

test('shot note on a moving cut: an intent edit keeps the camera motion; a range change recompiles it', () => {
  const { session, ws } = setup()
  const motion = () => stableStringify(clip(live(session), MOVE_C1)!.motion)
  const before = motion()
  assert.equal(ws.apply('intent', [{ op: 'cut', id: C1, shot: { intent: 'follow him out' } }]), null)
  assert.equal(cut(live(session), C1).director!.shot!.intent, 'follow him out')
  // the move's `inputs` hash covers the whole shot note (as in the CLI), so the clip is rewritten, same motion
  assert.equal(motion(), before, 'the camera motion is unchanged')
  assert.equal(ws.cutMoveStatus(C1).status, 'compiled')
  assert.equal(ws.apply('boundary', [{ op: 'cut', id: C2, start: '121f' }]), null)
  const moved = clip(live(session), MOVE_C1)!
  assert.equal(moved.frameEnd, 120, 'the clip follows the new cut range')
  assert.notEqual(motion(), before)
  assert.equal(ws.cutMoveStatus(C1).status, 'compiled')
})

test('move kind: static -> push-in writes <cut>__move; push-in -> static removes it (each one undo step)', () => {
  const { session, ws, history } = setup()
  assert.equal(clip(live(session), MOVE_C2), undefined)
  const depth = history.undoStack.length
  assert.equal(ws.apply('kind', [{ op: 'move', cut: C2, move: 'push-in', subject: 'tietou_liu' }]), null)
  assert.equal(history.undoStack.length, depth + 1)
  assert.equal(cut(live(session), C2).director!.shot!.move, 'push-in')
  assert.equal(cut(live(session), C2).director!.move!.subject, 'tietou_liu')
  assert.ok(clip(live(session), MOVE_C2), 'push-in compiles a move clip')
  assert.equal(ws.cutMoveStatus(C2).status, 'compiled')
  assert.equal(ws.apply('kind', [{ op: 'cut', id: C2, shot: { move: 'static' } }]), null)
  assert.equal(clip(live(session), MOVE_C2), undefined, 'static removes it')
  assert.equal(cut(live(session), C2).director!.move, undefined, 'a new kind clears the old parameters')
  assert.equal(ws.cutMoveStatus(C2).status, 'none')
})

test('move field: a param edit replaces the spec (the inspector sends the full spec) and recompiles', () => {
  const { session, ws } = setup()
  const before = json(clip(live(session), MOVE_C1))
  assert.equal(ws.apply('distance', [{ op: 'move', cut: C1, distance: 3, side: 'behind', subject: 'tietou_liu' }]), null)
  assert.deepEqual(cut(live(session), C1).director!.move, { distance: 3, side: 'behind', subject: 'tietou_liu' })
  assert.notEqual(json(clip(live(session), MOVE_C1)), before)
  const bad = ws.apply('lag', [{ op: 'move', cut: C1, subject: 'tietou_liu', lag: -1 }])
  assert.equal(bad?.code, 'DIRECTOR_EDIT_INVALID')
})

test('clip trimmed in the Scene timeline: kept and reported (edited); Recompile with the stored spec rewrites it', () => {
  const { session, ws } = setup()
  editInScene(session, (clips) => clips.map((c) => (c.id === MOVE_C4 ? { ...c, frameEnd: 340 } : c)))
  assert.equal(ws.cutMoveStatus(C4).status, 'edited')
  assert.equal(ws.apply('intent', [{ op: 'cut', id: C4, shot: { intent: 'slow push' } }]), null)
  assert.equal(clip(live(session), MOVE_C4)!.frameEnd, 340, 'the Scene trim is kept')
  assert.deepEqual(ws.lastSkipped, [{ kind: 'move', id: MOVE_C4, reason: 'edited-outside-script' }])
  const spec = cut(live(session), C4).director!.move
  assert.equal(ws.apply('recompile', [{ op: 'move', cut: C4, ...spec }]), null)
  assert.equal(clip(live(session), MOVE_C4)!.frameEnd, 359, 'Recompile forces the cut')
  assert.deepEqual(cut(live(session), C4).director!.move, spec, 'the stored spec survives the recompile')
  assert.deepEqual(ws.lastSkipped, [])
  assert.equal(ws.cutMoveStatus(C4).status, 'compiled')
})

test('D-17 trimMove: one undo step, the clip kept as edited, the hold follows the new end; undo restores it', () => {
  const { session, ws, history } = setup()
  // the fixture is not move-synced: one sync first so c1 has its D-18 hold
  assert.equal(ws.apply('sync', [{ op: 'move-sync' }]), null)
  const HOLD_C1 = `${C1}__hold`
  assert.deepEqual([clip(live(session), HOLD_C1)!.frameStart, clip(live(session), HOLD_C1)!.frameEnd], [144, 359])
  const before = json(live(session))
  const depth = history.undoStack.length
  assert.equal(ws.trimMove(MOVE_C1, 'end', 100), null)
  assert.equal(history.undoStack.length, depth + 1)
  assert.deepEqual([clip(live(session), MOVE_C1)!.frameStart, clip(live(session), MOVE_C1)!.frameEnd], [0, 100])
  assert.equal(clip(live(session), HOLD_C1)!.frameStart, 101)
  assert.equal(ws.cutMoveStatus(C1).status, 'edited')
  assert.deepEqual(ws.lastSkipped, [{ kind: 'move', id: MOVE_C1, reason: 'edited-outside-script' }])
  assert.equal(ws.trimMove(MOVE_C1, 'end', 100)?.code, 'DIRECTOR_TARGET_NOT_FOUND', 'unchanged: no step')
  assert.equal(ws.trimMove(HOLD_C1, 'end', 200)?.code, 'DIRECTOR_TARGET_NOT_FOUND', 'a hold is not trimmable')
  assert.equal(history.undoStack.length, depth + 1)
  session.undo()
  assert.equal(json(live(session)), before)
})

test('locked camera: the move status says camera-locked', () => {
  const { session, ws } = setup()
  const before = snapshotDocState(session.docModel)!
  const next = structuredClone(before.doc)
  next.content.nodes.find((n) => n.id === 'cam_cu_zhang')!.locked = true
  session.history.execute(new DocSnapshotCommand('lock', session.docModel, before, { ...before, doc: next }))
  assert.equal(ws.cutMoveStatus(C4).status, 'camera-locked')
  assert.equal(ws.cutMoveStatus(C1).status, 'compiled')
})

test('compile warning: a follow move without a subject reports the warning for that cut', () => {
  const { session, ws } = setup()
  assert.equal(ws.apply('kind', [{ op: 'cut', id: C2, shot: { move: 'follow' } }]), null)
  assert.equal(clip(live(session), MOVE_C2), undefined)
  const s = ws.cutMoveStatus(C2)
  assert.equal(s.status, 'missing')
  assert.ok(s.warning && s.warning.length > 0, 'the compile message is shown')
})

test('server tombstones: a Studio-deleted move clip stays deleted after save + refreshServerState; cli tombstones do not block', async () => {
  const deleted: DirectorShow['deleted'] = []
  const { adapter, directorShow } = projectAdapter(() => ({ deleted }))
  const { session, ws } = setup(adapter)
  editInScene(session, (clips) => clips.filter((c) => c.id !== MOVE_C1))
  // the save adopts the delete; the store now holds the tombstone
  deleted.push({ id: MOVE_C1, by: 'studio' })
  await ws.refreshServerState()
  assert.ok(directorShow.mock.calls.length >= 1)
  assert.deepEqual(ws.serverDeleted, [{ id: MOVE_C1, by: 'studio' }])
  assert.equal(ws.apply('note', [{ op: 'cut', id: C1, shot: { size: 'full' } }]), null)
  assert.equal(clip(live(session), MOVE_C1), undefined, 'not recreated')
  assert.equal(ws.cutMoveStatus(C1).status, 'deleted-in-studio')
  assert.deepEqual(ws.lastSkipped, [{ kind: 'move', id: MOVE_C1, reason: 'deleted-in-studio' }])

  const other = projectAdapter(() => ({ deleted: [{ id: MOVE_C4, by: 'cli' }] }))
  const s2 = setup(other.adapter)
  editInScene(s2.session, (clips) => clips.filter((c) => c.id !== MOVE_C4))
  s2.ws.rebaseline()
  await s2.ws.refreshServerState()
  assert.equal(s2.ws.apply('note', [{ op: 'cut', id: C4, shot: { size: 'medium' } }]), null)
  assert.ok(clip(live(s2.session), MOVE_C4), 'a CLI tombstone does not block (same as move-sync)')
})

test('refreshServerState: no host (draft) or a failing host does nothing; never applied during a drag', async () => {
  const draft = setup()
  await draft.ws.refreshServerState()
  assert.deepEqual(draft.ws.serverDeleted, [])

  const failing = projectAdapter(() => { throw new Error('offline') })
  const f = setup(failing.adapter)
  await f.ws.refreshServerState()
  assert.deepEqual(f.ws.serverDeleted, [])

  const host = projectAdapter(() => ({ deleted: [{ id: MOVE_C1, by: 'studio' }] }))
  const d = setup(host.adapter)
  assert.equal(d.ws.beginDrag(), true)
  await d.ws.refreshServerState()
  assert.deepEqual(d.ws.serverDeleted, [], 'not during an interaction')
  d.ws.endDrag()
  await d.ws.refreshServerState()
  assert.deepEqual(d.ws.serverDeleted, [{ id: MOVE_C1, by: 'studio' }])
})

test('refreshServerState triggers: on ready and after each successful save', async () => {
  const { adapter, directorShow } = projectAdapter(() => ({ deleted: [] }))
  const { session, editor, ws } = setup(adapter)
  assert.equal(directorShow.mock.calls.length, 0)
  editor.setReady(true)
  await Promise.resolve()
  assert.equal(directorShow.mock.calls.length, 1)
  assert.equal(ws.apply('note', [{ op: 'cut', id: C2, shot: { intent: 'wait' } }]), null)
  assert.equal(session.dirty, true)
  assert.equal(await session.save(), null)
  await Promise.resolve()
  assert.equal(directorShow.mock.calls.length, 2)
})
