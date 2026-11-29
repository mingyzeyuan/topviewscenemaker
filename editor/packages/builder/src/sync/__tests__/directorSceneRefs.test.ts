import { test } from 'vitest'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DirectorDocument } from '../../contract/types'
import { EditorStore } from '../../stores/EditorStore'
import { StudioSession } from '../../sync/StudioSession'
import { DirectorDoc } from '../../document/DirectorDoc'
import { History } from '../../document/History'
import type { DirectorEngine } from '../../engine/DirectorEngine'
import type { HostAdapter } from '../../host/types'

// Topview Director (EXP-03, D-09): reference bindings survive Studio. A document carrying node.director.reference
// and content.director.references, loaded into a StudioSession, edited elsewhere (a prop moved, a node renamed)
// and saved, keeps both byte-equal. The scene setting text (EXP-06, D-16: content.director.setting) rides in the same
// record and survives the same way.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)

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
    applyLiveCameraPose() {},
    applyLiveCameraFov() {},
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

async function studio(doc: DirectorDocument = loadFixture()) {
  const model = new DirectorDoc()
  model.replace(doc)
  const editor = new EditorStore('director-scene-refs')
  editor.autoKeyframe = false
  const history = new History()
  const saved: DirectorDocument[] = []
  const adapter = {
    saveDocumentState: async (_id: string, doc: DirectorDocument) => {
      saved.push(JSON.parse(JSON.stringify(doc)) as DirectorDocument)
    },
  } as unknown as HostAdapter<DirectorDocument>
  const session = new StudioSession(engineStub(), model, editor, history, adapter)
  return { model, session, saved }
}

const nodeRef = (doc: DirectorDocument, id: string): string =>
  JSON.stringify((doc.content.nodes.find((n) => n.id === id) as { director?: { reference?: unknown } }).director?.reference)
const sceneDirector = (doc: DirectorDocument): string => JSON.stringify((doc.content as { director?: unknown }).director)

test('fixture carries the bindings this test guards', () => {
  const doc = loadFixture()
  assert.notEqual(nodeRef(doc, 'tietou_liu'), undefined)
  assert.notEqual(nodeRef(doc, 'zhanggui'), undefined)
  assert.match(sceneDirector(doc), /ref_cccccccccccc/)
})

test('moving a prop and saving keeps node.director.reference and content.director byte-equal', async () => {
  const { model, session, saved } = await studio()
  const before = model.toContract()!.content.nodes.find((n) => n.id === 'counter')!.transform.position
  session.beginInteraction()
  session.commitNodeTransforms(0, [{ nodeId: 'counter', position: [before.x + 0.5, before.y, before.z + 0.25] }])
  session.endInteraction('移动柜台')
  assert.equal(await session.save(), null)
  const out = saved.at(-1)!
  assert.ok(out, 'Studio saved a document')
  const moved = out.content.nodes.find((n) => n.id === 'counter')!.transform.position
  assert.equal(moved.x, before.x + 0.5, 'the prop really moved')
  const fixture = loadFixture()
  assert.equal(nodeRef(out, 'tietou_liu'), nodeRef(fixture, 'tietou_liu'))
  assert.equal(nodeRef(out, 'zhanggui'), nodeRef(fixture, 'zhanggui'))
  assert.equal(sceneDirector(out), sceneDirector(fixture))
})

test('renaming a bound character keeps its binding; content.director survives the save', async () => {
  const { session, saved } = await studio()
  assert.equal(session.renameNode('zhanggui', '老掌柜'), null)
  assert.equal(await session.save(), null)
  const out = saved.at(-1)!
  const fixture = loadFixture()
  assert.equal(out.content.nodes.find((n) => n.id === 'zhanggui')!.name, '老掌柜')
  assert.equal(nodeRef(out, 'zhanggui'), nodeRef(fixture, 'zhanggui'))
  assert.equal(sceneDirector(out), sceneDirector(fixture))
})

test('content.director with a setting and references survives a Studio save byte-equal', async () => {
  const doc = loadFixture()
  const record = (doc.content as { director?: Record<string, unknown> }).director!
  record.setting = { text: 'a dim wooden village tavern at night, lit by oil lamps', seed: 7 }
  const { session, saved } = await studio(structuredClone(doc))
  assert.equal(session.renameNode('zhanggui', '老掌柜'), null)
  assert.equal(await session.save(), null)
  const out = saved.at(-1)!
  assert.match(sceneDirector(out), /"setting":\{"text":"a dim wooden village tavern/)
  assert.equal(sceneDirector(out), sceneDirector(doc))
})
