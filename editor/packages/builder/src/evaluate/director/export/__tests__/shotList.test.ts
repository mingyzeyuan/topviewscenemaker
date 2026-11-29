// Topview Director: shot list for export (EXP-02). Wave 0 tests on the export fixture built from the Phase 3.1 demo
// (04-02). The scene script namespaces ids (phase31_camera__c_c1, phase31_camera__l_ask, ...): tests match cuts and
// script clips by suffix and characters by name, never by the short demo ids.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { DirectorDocument, DraftNode } from '../../../../contract/types'
import { sampleScene } from '../../lint/samples'
import { VISIBLE_SHARE_MIN } from '../../lint/shotChecks'
import { compileShotList } from '../shotList'
import type { Shot, ShotListResult, ShotScriptItem } from '../shotList'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)

const load = (): DirectorDocument => JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument

function ok(r: ShotListResult) {
  if (!r.ok) throw new Error(`expected a shot list, got ${r.code}: ${r.message}`)
  return r
}

const suffixed = (id: string, short: string): boolean => id === short || id.endsWith(`_${short}`)

function idOf(doc: DirectorDocument, name: string): string {
  const node = doc.content.nodes.find((n) => n.name === name)
  assert.ok(node, `node ${name}`)
  return node.id
}

function item(shot: Shot, short: string): ShotScriptItem | undefined {
  return shot.script.find((s) => suffixed(s.id, short))
}

function shotWith(shots: Shot[], short: string): Shot {
  const hits = shots.filter((s) => item(s, short))
  assert.equal(hits.length, 1, `script ${short} lands in exactly one shot`)
  return hits[0]
}

function cuts(doc: DirectorDocument) {
  const seq = doc.content.editorial!.sequences.find((s) => s.id === doc.content.editorial!.activeSequenceId)!
  return seq.clips
}

const DOC = load()
const LIU = idOf(DOC, '铁头刘')
const ZHANG = idOf(DOC, '掌柜')
const RESULT = ok(compileShotList(DOC, null))
const SHOTS = RESULT.shots

describe('shot list on the export fixture', () => {
  test('four shots, one per cut, with source and edit ranges', () => {
    assert.equal(RESULT.fps, 24)
    assert.equal(RESULT.sequenceId, 'phase31_camera')
    assert.equal(RESULT.sequenceName, '铁头刘讨酒（机位与运镜）')
    assert.equal(RESULT.frames, 360)
    assert.deepEqual(SHOTS.map((s) => s.index), [1, 2, 3, 4])
    assert.deepEqual(SHOTS.map((s) => s.frames), [144, 132, 24, 60])
    assert.ok(['c1', 'c2', 'c3', 'c4'].every((c, i) => suffixed(SHOTS[i].cutId, c)), 'cut order')
    assert.deepEqual(SHOTS.map((s) => s.cameraNodeId), ['cam_follow', 'cam_master', 'cam_ots', 'cam_cu_zhang'])
    assert.deepEqual(SHOTS.map((s) => s.cameraName), ['跟拍', '全景', '过肩', '掌柜特写'])
    assert.deepEqual(SHOTS[0].source, { frameStart: 0, frameEnd: 143 })
    assert.deepEqual(SHOTS[0].edit, { frameStart: 0, frameEnd: 143, range: '[0:00-0:06]' })
    assert.deepEqual(SHOTS[2].source, { frameStart: 276, frameEnd: 299 })
    assert.deepEqual(SHOTS[2].edit, { frameStart: 276, frameEnd: 299, range: '[0:11.5-0:12.5]' })
    assert.equal(SHOTS[3].edit.range, '[0:12.5-0:15]')
  })

  test('shot notes are copied from the cut and the move names its kind and subject', () => {
    assert.deepEqual(SHOTS[0].shot, {
      size: 'medium', move: 'follow', angle: 'eye-level', intent: 'follow 铁头刘 from behind to the door',
    })
    assert.deepEqual(SHOTS[1].shot, {
      size: 'wide', move: 'static', angle: 'eye-level', intent: '铁头刘 waits at the door, then crosses to the counter',
    })
    assert.deepEqual(SHOTS[0].move, { kind: 'follow', subjectId: LIU })
    assert.equal(SHOTS[1].move, null)
    assert.equal(SHOTS[2].move, null)
    // the push-in names no subject; it falls back to the camera's framing subject like `director show`
    // ... and carries the push-in target size from cut.director.move.to (the prompt says "to an extreme close-up")
    assert.deepEqual(SHOTS[3].move, { kind: 'push-in', subjectId: ZHANG, to: 'extreme-close' })
  })

  test('visible characters: follow cut sees 铁头刘 walking, close-up sees 掌柜', () => {
    const liu = SHOTS[0].visible.find((v) => v.nodeId === LIU)
    assert.ok(liu, 'follow cut sees 铁头刘')
    assert.equal(liu.kind, 'character')
    assert.equal(liu.moving, true)
    const zhang = SHOTS[3].visible.find((v) => v.nodeId === ZHANG)
    assert.ok(zhang, 'close-up sees 掌柜')
    assert.equal(zhang.moving, false)
    // cam_cu_zhang frames 掌柜 by intent (close, front-left): the framing solver puts the head on the right third
    // line (NDC x ~0.333 through the push-in), just past SIDE_NDC 0.33, so the shot list says 'right'
    assert.equal(zhang.side, 'right')
    // The whole fixture. The close-up (c4) has 铁头刘 out of frame. The OTS cut (c3): see the framing test below.
    assert.deepEqual(
      SHOTS.map((s) => s.visible.map((v) => v.nodeId)),
      [[LIU], [LIU, ZHANG], [LIU, ZHANG], [ZHANG]],
    )
    for (const shot of SHOTS) {
      for (const v of shot.visible) {
        assert.ok(v.share >= 0 && v.share <= 1, `${shot.cutId} ${v.nodeId} share ${v.share}`)
        if (v.kind === 'character') assert.ok(v.share >= VISIBLE_SHARE_MIN, `${shot.cutId} ${v.nodeId} counted`)
        assert.ok(v.firstFrame >= shot.source.frameStart && v.firstFrame <= shot.source.frameEnd, 'firstFrame in cut')
        assert.ok(['left', 'center', 'right'].includes(v.side))
      }
      const chars = shot.visible.filter((v) => v.kind === 'character')
      const order = DOC.content.nodes.map((n) => n.id)
      const sorted = [...chars].sort(
        (a, b) => a.firstFrame - b.firstFrame || order.indexOf(a.nodeId) - order.indexOf(b.nodeId),
      )
      assert.deepEqual(chars, sorted, `${shot.cutId}: characters by firstFrame then node order`)
    }
  })

  test('OTS framing: the framed subject is visible through the over character, who is listed as foreground', () => {
    // cam_ots frames 掌柜 (framing.request.subjects) over 铁头刘's right shoulder (framing.request.over). Under the
    // plain speaker-visible rule the ray to 掌柜 passes through 铁头刘's lint cylinder (radius 0.25 m, 1.6 m), so
    // 掌柜 would be 'blocked' on all 24 frames. In the export the over character never blocks the camera's framing
    // subjects; it is listed as a foreground character. Lint keeps the plain rule (director-lint golden unchanged).
    const ots = SHOTS[2]
    assert.equal(ots.cameraNodeId, 'cam_ots')
    assert.deepEqual(ots.visible, [
      { nodeId: LIU, kind: 'character', share: 1, side: 'left', moving: false, firstFrame: 276, position: ots.visible[0]?.position, foreground: true },
      { nodeId: ZHANG, kind: 'character', share: 1, side: ots.visible[1]?.side, moving: false, firstFrame: 276, position: ots.visible[1]?.position },
    ])
    for (const shot of SHOTS) {
      if (shot !== ots) assert.ok(shot.visible.every((v) => v.foreground === undefined), `${shot.cutId}: no foreground`)
    }
  })

  test('position (04-25): ground x/z at the middle frame, rounded to 1 mm; props at their origin', () => {
    const mid = (s: Shot) => Math.floor((s.source.frameStart + s.source.frameEnd) / 2)
    const samples = sampleScene(DOC, null, mid(SHOTS[0]), mid(SHOTS[0]))
    const pose = samples.pose(LIU, mid(SHOTS[0]))!
    const liu = SHOTS[0].visible[0]
    assert.deepEqual(liu.position, { x: Math.round(pose.x * 1e3) / 1e3 || 0, z: Math.round(pose.z * 1e3) / 1e3 || 0 })
    for (const shot of SHOTS) {
      for (const v of shot.visible) {
        for (const x of [v.position.x, v.position.z]) assert.ok(Number.isFinite(x) && Math.round(x * 1e3) / 1e3 === x)
      }
    }
    // 掌柜 stands behind the counter: the same spot in the master, the OTS and the close-up
    const zhang = SHOTS.slice(1).map((s) => s.visible.find((v) => v.nodeId === ZHANG)!.position)
    assert.deepEqual(zhang[1], zhang[2])
  })

  test('without a framing record the OTS cut falls back to the plain rule', () => {
    const doc = load()
    const cam = doc.content.nodes.find((n) => n.id === 'cam_ots') as DraftNode & { director?: Record<string, unknown> }
    delete cam.director!.framing
    const ots = ok(compileShotList(doc, null)).shots[2]
    assert.deepEqual(ots.visible.map((v) => [v.nodeId, v.foreground ?? false]), [[LIU, false]])
  })

  test('script items land in the shot where they start, in edit time', () => {
    const voice = shotWith(SHOTS, 'voice_off')
    assert.equal(voice.index, 2)
    assert.equal(item(voice, 'voice_off')!.offscreen, true)
    assert.equal(item(voice, 'voice_off')!.kind, 'dialogue')
    assert.equal(item(voice, 'voice_off')!.nodeId, ZHANG)

    const ask = shotWith(SHOTS, 'ask')
    assert.equal(ask.index, 3)
    const a = item(ask, 'ask')!
    assert.equal(a.tone, '愤怒')
    assert.equal(a.addressee, ZHANG)
    assert.equal(a.offscreen, false)
    assert.equal(a.text, '掌柜的，酒呢？')
    assert.deepEqual(a.source, { frameStart: 276, frameEnd: 294 })
    assert.deepEqual(a.edit, { frameStart: 276, frameEnd: 294, range: '[0:11.5-0:12.3]' })

    assert.equal(shotWith(SHOTS, 'enter').index, 2)
    assert.equal(shotWith(SHOTS, 'answer').index, 4)
    const enter = item(SHOTS[1], 'enter')!
    assert.equal(enter.tone, null)
    assert.equal(enter.addressee, null)
    for (const shot of SHOTS) {
      const keys = shot.script.map((s) => [s.source.frameStart, s.id] as const)
      const sorted = [...keys].sort((x, y) => x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0))
      assert.deepEqual(keys, sorted, `${shot.cutId}: script by frameStart then id`)
    }
  })

  test('a line crossing a cut stays whole in the shot where it starts and is flagged', () => {
    const shot = shotWith(SHOTS, 'cross')
    assert.equal(shot.index, 2)
    const c = item(shot, 'cross')!
    assert.equal(c.kind, 'action')
    assert.equal(c.nodeId, LIU)
    assert.equal(c.continuesIntoNext, true)
    assert.equal(c.continuesFromPrevious, false)
    assert.deepEqual(c.edit, { frameStart: 252, frameEnd: 287, range: '[0:10.5-0:12]' })
    const w = RESULT.warnings.filter((x) => x.code === 'LINE_CROSSES_CUT')
    assert.equal(w.length, 1)
    assert.ok(suffixed(w[0].clipId, 'cross'))
    assert.ok(w[0].cutId && suffixed(w[0].cutId, 'c2'))
    for (const s of SHOTS) for (const i of s.script) if (!suffixed(i.id, 'cross')) assert.equal(i.continuesIntoNext, false)
  })

  test('deterministic: two runs are equal', () => {
    assert.deepEqual(ok(compileShotList(load(), null)), RESULT)
  })
})

describe('shot list edge cases', () => {
  test('a line after the last cut is dropped and reported', () => {
    const doc = load()
    doc.content.timeline.frameEnd = 420
    const clip = doc.content.timeline.animation.scriptClips!.find((c) => suffixed(c.id, 'enter'))!
    clip.frameStart = 380
    clip.frameEnd = 400
    const r = ok(compileShotList(doc, null))
    assert.ok(r.shots.every((s) => !item(s, 'enter')), 'enter dropped')
    const w = r.warnings.filter((x) => x.code === 'SCRIPT_OUTSIDE_CUTS')
    assert.equal(w.length, 1)
    assert.equal(w[0].clipId, clip.id)
    assert.equal(r.shots.reduce((n, s) => n + s.script.length, 0), 4)
  })

  test('no editorial or an empty active sequence refuses with DIRECTOR_NO_CUTS', () => {
    const none = load()
    delete (none.content as { editorial?: unknown }).editorial
    const a = compileShotList(none, null)
    assert.equal(a.ok, false)
    assert.equal(!a.ok && a.code, 'DIRECTOR_NO_CUTS')
    const empty = load()
    cuts(empty).length = 0
    const b = compileShotList(empty, null)
    assert.equal(!b.ok && b.code, 'DIRECTOR_NO_CUTS')
  })

  test('a cut pointing at a missing camera refuses with DIRECTOR_STRUCTURE_INVALID', () => {
    const doc = load()
    cuts(doc)[1].cameraNodeId = 'no_such_camera'
    const r = compileShotList(doc, null)
    assert.equal(r.ok, false)
    if (r.ok) return
    assert.equal(r.code, 'DIRECTOR_STRUCTURE_INVALID')
    const issues = r.details.issues as { code: string }[]
    assert.ok(issues.some((i) => i.code === 'CUT_CAMERA_MISSING'), JSON.stringify(issues))
  })

  test('a cut list starting at frame 48 starts edit time at 0', () => {
    const doc = load()
    cuts(doc)[0].sourceFrameStart = 48
    const r = ok(compileShotList(doc, null))
    assert.equal(r.frames, 312)
    assert.deepEqual(r.shots[0].source, { frameStart: 48, frameEnd: 143 })
    assert.deepEqual(r.shots[0].edit, { frameStart: 0, frameEnd: 95, range: '[0:00-0:04]' })
    assert.deepEqual(r.shots[1].edit, { frameStart: 96, frameEnd: 227, range: '[0:04-0:09.5]' })
    const ask = item(r.shots[2], 'ask')!
    assert.deepEqual(ask.edit, { frameStart: 228, frameEnd: 246, range: '[0:09.5-0:10.3]' })
  })

  test('bound props in frame at the middle frame follow the characters; unbound props never count', () => {
    const doc = load()
    const prop = (id: string, bound: boolean): DraftNode => ({
      id,
      type: 'prop',
      name: id,
      visible: true,
      locked: false,
      // at 掌柜's head: inside the close-up frame
      transform: { position: { x: 2.5, y: 1.5, z: -1.5 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      metadata: { modelUrl: '3d-builder/public/props/box.glb' },
      prop: { category: 'set' },
      ...(bound ? { director: { reference: { id: 'ref_dddddddddddd', file: 'ref_dddddddddddd.png', description: 'a jar' } } } : {}),
    }) as unknown as DraftNode
    doc.content.nodes.push(prop('jar_bound', true), prop('jar_plain', false))
    const r = ok(compileShotList(doc, null))
    const close = r.shots[3]
    const jar = close.visible.find((v) => v.nodeId === 'jar_bound')
    assert.ok(jar, 'bound prop in the close-up')
    assert.equal(jar.kind, 'prop')
    assert.equal(jar.share, 1)
    assert.equal(jar.moving, false)
    assert.equal(jar.firstFrame, close.source.frameStart)
    assert.deepEqual(jar.position, { x: 2.5, z: -1.5 })
    assert.equal(close.visible[close.visible.length - 1].kind, 'prop', 'props after characters')
    assert.ok(r.shots.every((s) => s.visible.every((v) => v.nodeId !== 'jar_plain')), 'unbound prop never listed')
  })
})
