import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, ScriptClip } from '../../contract/types'
import { DirectorDoc } from '../../document/DirectorDoc'
import { History } from '../../document/History'
import type { DirectorEngine } from '../../engine/DirectorEngine'
import { addLine, laneClips, removeLine, updateLine } from '../../evaluate/director/studio/lineEdits'
import type { HostAdapter } from '../../host/types'
import { EditorStore } from '../../stores/EditorStore'
import { DirectorWorkspace } from '../directorWorkspace'
import { StudioSession } from '../StudioSession'

// Topview Director (D-04, SCRP-03): every Studio line change is one undo step through the workspace (typing with the
// same merge key is one step), undo restores the document exactly, voice-over toggles both ways, and an
// overlapping edit is refused without an undo entry.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)
const VOICE = 'phase31_camera__l_voice_off'

function engineStub(): DirectorEngine {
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
  return engine as unknown as DirectorEngine
}

function setup() {
  const model = new DirectorDoc()
  model.replace(JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument)
  const editor = new EditorStore('director-lines')
  editor.autoKeyframe = false
  const adapter = { saveDocumentState: async () => {} } as unknown as HostAdapter<DirectorDocument>
  const session = new StudioSession(engineStub(), model, editor, new History(), adapter)
  return { session, ws: new DirectorWorkspace(session) }
}

const live = (s: StudioSession) => s.docModel.toContract() as DirectorDocument
const snap = (s: StudioSession) => JSON.stringify(live(s).content)
const clipOf = (doc: DirectorDocument, id: string) =>
  (doc.content.timeline.animation.scriptClips ?? []).find((c) => c.id === id) as
    (ScriptClip & { director?: { offscreen?: boolean } }) | undefined

test('add, edit (merged typing), voice-over off and on, delete: one undo step each, undo restores exactly', () => {
  const { session, ws } = setup()
  const states = [snap(session)]

  const add = addLine(live(session), 'zhanggui', 'action', 10, 40, 'wipes the counter')!
  assert.equal(ws.apply('Add line', [add]), null)
  const added = laneClips(live(session), 'zhanggui', 'action')
  assert.equal(added.length, 1)
  const id = added[0].id
  assert.equal(added[0].frameStart, 10)
  assert.equal(added[0].frameEnd, 40)
  states.push(snap(session))

  const key = `director-line-text:${id}`
  assert.equal(ws.apply('Edit line', [updateLine(clipOf(live(session), id)!, { text: 'wipes the' })], { mergeKey: key }), null)
  assert.equal(ws.apply('Edit line', [updateLine(clipOf(live(session), id)!, { text: 'wipes the bar' })], { mergeKey: key }), null)
  assert.equal(clipOf(live(session), id)!.text, 'wipes the bar')
  assert.equal(session.history.undoStack.length, 2, 'typing with one merge key is one undo step')
  states.push(snap(session))

  assert.equal(ws.apply('Edit line', [updateLine(clipOf(live(session), VOICE)!, { offscreen: false })]), null)
  assert.equal(clipOf(live(session), VOICE)!.director?.offscreen, undefined)
  states.push(snap(session))
  assert.equal(ws.apply('Edit line', [updateLine(clipOf(live(session), VOICE)!, { offscreen: true })]), null)
  assert.equal(clipOf(live(session), VOICE)!.director?.offscreen, true)
  states.push(snap(session))

  assert.equal(ws.apply('Delete line', [removeLine(id)]), null)
  assert.equal(clipOf(live(session), id), undefined)
  states.push(snap(session))
  assert.equal(session.history.undoStack.length, 5)

  for (let i = states.length - 2; i >= 0; i--) {
    session.history.undo()
    assert.equal(snap(session), states[i], `undo back to state ${i}`)
  }
  assert.equal(session.history.canUndo, false)
})

test('an overlapping line edit built by hand is refused with no document change and no undo entry', () => {
  const { session, ws } = setup()
  const before = snap(session)
  const overlap = { op: 'line', character: { node: 'tietou_liu' }, kind: 'action', text: 'x', start: '150f', end: '160f' }
  const failure = ws.apply('Add line', [overlap])
  assert.equal(failure?.code, 'DIRECTOR_STRUCTURE_INVALID')
  assert.equal(snap(session), before)
  assert.equal(session.history.undoStack.length, 0)
})
