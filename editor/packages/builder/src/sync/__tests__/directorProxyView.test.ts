import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { observable, runInAction } from 'mobx'
import * as THREE from 'three'
import { test } from 'vitest'
import type { DirectorDocument } from '../../contract/types'
import { PROXY_GROUP_NAME } from '../../headless/proxyFigures'
import { DirectorProxyView } from '../directorProxyView'

// Topview Director 05.1-03 (D-06): the capsule view controller on a fake session. Captures (captureFrame,
// recordRange, recordSequence) always see the real characters; overlapping captures keep the capsules away until the
// last one ends; setOn(false) puts the engine methods back.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)
const IDS = ['tietou_liu', 'zhanggui'] as const

interface Deferred { promise: Promise<string>; resolve(v: string): void }
function deferred(): Deferred {
  let resolve!: (v: string) => void
  const promise = new Promise<string>((r) => { resolve = r })
  return { promise, resolve }
}

interface CaptureCall { name: string; self: unknown; args: unknown[]; proxies: number; visibleMeshes: number }

function hasProxy(scene: THREE.Scene): number {
  let n = 0
  scene.traverse((o) => { if (o.name === PROXY_GROUP_NAME) n += 1 })
  return n
}

function visibleRealMeshes(scene: THREE.Scene): number {
  let n = 0
  scene.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && o.visible && o.parent?.name !== PROXY_GROUP_NAME) n += 1
  })
  return n
}

function fakeSession() {
  const scene = new THREE.Scene()
  for (const id of IDS) {
    const root = new THREE.Group()
    root.name = id
    root.userData.isRiggedCharacter = true
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))
    scene.add(root)
  }
  const listeners = new Map<string, Set<(p: unknown) => void>>()
  const calls: CaptureCall[] = []
  const pending: Partial<Record<string, Deferred>> = {}
  let invalidations = 0
  const engine = {
    scene,
    invalidate() { invalidations += 1 },
    on(event: string, fn: (p: unknown) => void) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(fn)
      return () => { listeners.get(event)?.delete(fn) }
    },
    emit(event: string, payload: unknown) { for (const fn of listeners.get(event) ?? []) fn(payload) },
    listenerCount: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
    captureFrame: undefined as unknown as (...args: unknown[]) => Promise<string>,
    recordRange: undefined as unknown as (...args: unknown[]) => Promise<string>,
    recordSequence: undefined as unknown as (...args: unknown[]) => Promise<string>,
  }
  for (const name of ['captureFrame', 'recordRange', 'recordSequence'] as const) {
    engine[name] = async function (this: unknown, ...args: unknown[]) {
      calls.push({ name, self: this, args, proxies: hasProxy(scene), visibleMeshes: visibleRealMeshes(scene) })
      engine.emit('frame', 1) // the engine seeks while it records
      const d = pending[name]
      return d ? d.promise : `${name}-done`
    }
  }
  const doc = JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
  const docModel = observable({ snapshot: doc as DirectorDocument | null, revision: 0 }, { snapshot: observable.ref })
  return { session: { engine, docModel }, engine, scene, calls, pending, invalidations: () => invalidations }
}

test('captures run with the real characters, this and args passed through; the capsules come back after', async () => {
  const f = fakeSession()
  const originals = { captureFrame: f.engine.captureFrame, recordRange: f.engine.recordRange, recordSequence: f.engine.recordSequence }
  const view = new DirectorProxyView(f.session)
  assert.equal(view.on, false)
  view.setOn(true)
  assert.equal(hasProxy(f.scene), 2)
  assert.equal(visibleRealMeshes(f.scene), 0)

  assert.equal(await f.engine.captureFrame({ still: true }), 'captureFrame-done')
  assert.equal(await f.engine.recordRange({ from: 0, to: 10 }, 'x'), 'recordRange-done')
  assert.equal(await f.engine.recordSequence({ seq: 'a' }), 'recordSequence-done')
  assert.deepEqual(f.calls.map((c) => c.name), ['captureFrame', 'recordRange', 'recordSequence'])
  for (const call of f.calls) {
    assert.equal(call.self, f.engine, call.name)
    assert.equal(call.proxies, 0, call.name)
    assert.equal(call.visibleMeshes, 4, call.name)
  }
  assert.deepEqual(f.calls[1].args, [{ from: 0, to: 10 }, 'x'])
  assert.equal(hasProxy(f.scene), 2)
  assert.equal(visibleRealMeshes(f.scene), 0)

  view.setOn(false)
  assert.equal(f.engine.captureFrame, originals.captureFrame)
  assert.equal(f.engine.recordRange, originals.recordRange)
  assert.equal(f.engine.recordSequence, originals.recordSequence)
  assert.equal(hasProxy(f.scene), 0)
  assert.equal(visibleRealMeshes(f.scene), 4)
  assert.equal(f.engine.listenerCount(), 0)
})

test('overlap: the capsules stay away until the last capture ends', async () => {
  const f = fakeSession()
  const view = new DirectorProxyView(f.session)
  view.setOn(true)
  const range = deferred()
  f.pending.recordRange = range
  const recording = f.engine.recordRange({ from: 0 })
  await Promise.resolve()
  assert.equal(hasProxy(f.scene), 0)
  await f.engine.captureFrame({})
  assert.equal(hasProxy(f.scene), 0, 'captureFrame ended first: still no capsule')
  f.engine.emit('frame', 2)
  assert.equal(hasProxy(f.scene), 0, 'a frame during the recording does not bring them back')
  range.resolve('ok')
  assert.equal(await recording, 'ok')
  assert.equal(hasProxy(f.scene), 2)
  view.setOn(false)
})

test('a frame with nothing changed does not invalidate; a rebuilt root gets its capsule back', () => {
  const f = fakeSession()
  const view = new DirectorProxyView(f.session)
  view.setOn(true)
  const before = f.invalidations()
  assert.ok(before > 0)
  f.engine.emit('frame', 3)
  f.engine.emit('loading', 'x')
  assert.equal(f.invalidations(), before)

  // the engine rebuilds zhanggui's root (template reload)
  f.scene.remove(f.scene.getObjectByName('zhanggui')!)
  const root = new THREE.Group()
  root.name = 'zhanggui'
  root.userData.isRiggedCharacter = true
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))
  f.scene.add(root)
  f.engine.emit('loading', 'zhanggui')
  assert.equal(root.children.filter((c) => c.name === PROXY_GROUP_NAME).length, 1)
  assert.equal(f.invalidations(), before + 1)

  // a re-colour through the document revision rebuilds that capsule
  const proxy = root.children.find((c) => c.name === PROXY_GROUP_NAME)
  const doc = structuredClone(f.session.docModel.snapshot!)
  const node = doc.content.nodes.find((n) => n.id === 'zhanggui') as unknown as { director: Record<string, unknown> }
  node.director = { ...node.director, color: { hex: '#1E9E46', name: 'green' } }
  runInAction(() => {
    f.session.docModel.snapshot = doc
    f.session.docModel.revision += 1
  })
  assert.notEqual(root.children.find((c) => c.name === PROXY_GROUP_NAME), proxy)
  view.setOn(false)
})
