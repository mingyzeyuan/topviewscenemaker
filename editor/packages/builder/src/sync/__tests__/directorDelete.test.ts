import { test } from 'vitest'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DirectorDocument, WaypointFacing } from '../../contract/types'
import { EditorStore } from '../../stores/EditorStore'
import { StudioSession } from '../../sync/StudioSession'
import { DirectorDoc } from '../../document/DirectorDoc'
import { History } from '../../document/History'
import type { DirectorEngine } from '../../engine/DirectorEngine'
import type { HostAdapter } from '../../host/types'

// Topview Director (SCRP-05): deleting a character in Studio takes its script segments and waypoint path
// with it, clears addressee / facing references, undoes in one step, and Studio saves keep director clips intact.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(HERE, '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-scene.json')

function loadFixture(): DirectorDocument {
  assert.ok(existsSync(FIXTURE), `fixture missing: ${FIXTURE}`)
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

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

/** Fixture loaded into a clean session; `saved` records every document the stub adapter receives. */
async function studio() {
  const model = new DirectorDoc()
  model.replace(loadFixture())
  const editor = new EditorStore('director-delete')
  editor.autoKeyframe = false
  const history = new History()
  const saved: DirectorDocument[] = []
  const adapter = {
    saveDocumentState: async (_id: string, doc: DirectorDocument) => {
      saved.push(JSON.parse(JSON.stringify(doc)) as DirectorDocument)
    },
  } as unknown as HostAdapter<DirectorDocument>
  const session = new StudioSession(engineStub(), model, editor, history, adapter)
  assert.equal(await session.save(), null)
  assert.equal(session.dirty, false)
  saved.length = 0
  return { model, history, session, saved }
}

const live = (model: DirectorDoc): DirectorDocument => model.toContract()!
const anim = (doc: DirectorDocument) => doc.content.timeline.animation
const scriptIds = (doc: DirectorDocument): string[] => (anim(doc).scriptClips ?? []).map((c) => c.id)

function nodeRefs(doc: DirectorDocument): string[] {
  const refs: string[] = []
  const facing = (f: WaypointFacing | undefined) => {
    if (f?.kind === 'node') refs.push(f.nodeId)
  }
  for (const c of anim(doc).scriptClips ?? []) {
    refs.push(c.target.nodeId)
    if (c.addressee) refs.push(c.addressee)
  }
  for (const p of anim(doc).waypointPathClips ?? []) {
    refs.push(p.target.nodeId)
    facing(p.startFacing)
    for (const w of p.waypoints) facing(w.facing)
  }
  return refs
}

test('deleteNode(char_zhang) drops its segments and clears addressee + facing references', async () => {
  const { model, session } = await studio()
  session.deleteNode('char_zhang')
  const doc = live(model)
  assert.equal(doc.content.nodes.some((n) => n.id === 'char_zhang'), false)
  assert.deepEqual(scriptIds(doc), ['script_liu_walk', 'script_liu_line'])
  const line = anim(doc).scriptClips!.find((c) => c.id === 'script_liu_line')!
  assert.equal('addressee' in line, false)
  const wpath = anim(doc).waypointPathClips!.find((c) => c.id === 'wpath_liu')
  assert.ok(wpath)
  assert.equal('facing' in wpath.waypoints[1], false)
  assert.equal('facing' in wpath.waypoints[2], false)
  assert.equal(session.dirty, true)
})

test('one undo restores the character, its segments, addressees and facings', async () => {
  const { model, history, session } = await studio()
  const loaded = JSON.parse(JSON.stringify(live(model))) as DirectorDocument
  const depth = history.undoStack.length
  session.deleteNode('char_zhang')
  assert.equal(history.undoStack.length, depth + 1)
  session.undo()
  assert.deepEqual(JSON.parse(JSON.stringify(live(model))), loaded)
  assert.deepEqual(anim(live(model)).scriptClips, anim(loadFixture()).scriptClips)
  assert.deepEqual(anim(live(model)).waypointPathClips, anim(loadFixture()).waypointPathClips)
})

test('save after the delete carries no reference to the deleted character', async () => {
  const { session, saved } = await studio()
  session.deleteNode('char_zhang')
  assert.equal(await session.save(), null)
  assert.equal(saved.length, 1)
  const refs = nodeRefs(saved[0])
  assert.ok(refs.length > 0)
  assert.equal(refs.includes('char_zhang'), false)
})

test('deleteNode(char_liu) drops its waypoint path and the other addressee', async () => {
  const { model, session } = await studio()
  session.deleteNode('char_liu')
  const doc = live(model)
  assert.deepEqual(anim(doc).waypointPathClips, [])
  assert.deepEqual(scriptIds(doc), ['script_zhang_wipe', 'script_zhang_line'])
  const line = anim(doc).scriptClips!.find((c) => c.id === 'script_zhang_line')!
  assert.equal('addressee' in line, false)
})

test('unrelated edit then save keeps scriptClips and waypointPathClips identical to the fixture', async () => {
  const { session, saved } = await studio()
  assert.equal(session.renameNode('camera_1', '机位一'), null)
  assert.equal(await session.save(), null)
  assert.equal(saved.length, 1)
  const fixture = loadFixture()
  assert.equal(saved[0].content.nodes.find((n) => n.id === 'camera_1')?.name, '机位一')
  assert.deepEqual(anim(saved[0]).scriptClips, anim(fixture).scriptClips)
  assert.deepEqual(anim(saved[0]).waypointPathClips, anim(fixture).waypointPathClips)
})

// 05-12 (D-08): the character inspector's Delete button runs session.deleteNode; on a director project with camera
// moves the cascade also takes the character's path, its script clips and the move clip / move subject bound to it.
const EXPORT_FIXTURE = join(HERE, '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json')

test('deleteNode(character) on the export scene: path, script clips and move subject go; one undo restores all', async () => {
  const model = new DirectorDoc()
  model.replace(JSON.parse(readFileSync(EXPORT_FIXTURE, 'utf8')) as DirectorDocument)
  const editor = new EditorStore('director-delete-moves')
  editor.autoKeyframe = false
  const history = new History()
  const adapter = { saveDocumentState: async () => {} } as unknown as HostAdapter<DirectorDocument>
  const session = new StudioSession(engineStub(), model, editor, history, adapter)
  const loaded = JSON.parse(JSON.stringify(live(model))) as DirectorDocument
  const followCut = 'phase31_camera__c_c1'
  const follow = () => live(model).content.editorial!.sequences[0].clips.find((c) => c.id === followCut) as
    { director?: { shot?: { move?: string }; move?: { subject?: string } } }
  assert.equal(follow().director?.move?.subject, 'tietou_liu')
  const depth = history.undoStack.length

  session.deleteNode('tietou_liu')
  const doc = live(model)
  assert.equal(doc.content.nodes.some((n) => n.id === 'tietou_liu'), false)
  assert.deepEqual(anim(doc).waypointPathClips ?? [], [])
  assert.equal((anim(doc).scriptClips ?? []).some((c) => c.target.nodeId === 'tietou_liu'), false)
  assert.equal(follow().director?.move?.subject, undefined, 'the move subject is cleared')
  assert.equal(follow().director?.shot?.move, 'follow', 'the shot note stays')
  assert.equal((anim(doc).cameraMotionClips ?? []).some((c) => c.id === `${followCut}__move`), false)
  assert.equal(history.undoStack.length, depth + 1)

  session.undo()
  assert.deepEqual(JSON.parse(JSON.stringify(live(model))), loaded)
})
