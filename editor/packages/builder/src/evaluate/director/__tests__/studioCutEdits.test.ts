import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { DirectorDocument } from '../../../contract/types'
import { activeCutSequence, type DirectorCut } from '../cuts'
import { applyDirectorEdits, type DirectorEdit } from '../edits'
import {
  addShotAt,
  boundaryMove,
  cutAt,
  insertBetween,
  INSERT_SECONDS,
  MIN_CUT_SECONDS,
  rangeAssign,
  reassignCut,
  removeCut,
  splitAt,
  swapWithNext,
} from '../studio/cutEdits'

// Topview Director (D-02, SHOT-03): switcher gestures are pure `cut` / `cut-remove` edit lists. The shared fixture
// studio-cut-gestures.json holds each gesture's exact edits and the resulting cut list (the pytest side checks the
// CLI commands and a Studio-shaped adopt give the same list).

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures')

interface GestureCase {
  name: string
  gesture: { kind: string; args: Record<string, unknown> }
  edits: DirectorEdit[]
  cuts: { camera: string; start: number; end: number }[]
}

const gestures = JSON.parse(readFileSync(join(FIXTURES, 'studio-cut-gestures.json'), 'utf8')) as {
  version: number
  scene: string
  notes: string
  cases: GestureCase[]
}

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(join(FIXTURES, gestures.scene), 'utf8')) as DirectorDocument
}

function cutsOf(doc: DirectorDocument): DirectorCut[] {
  return (activeCutSequence(doc)?.clips ?? []) as DirectorCut[]
}

function run(doc: DirectorDocument, c: GestureCase): DirectorEdit[] {
  const cuts = cutsOf(doc)
  const a = c.gesture.args as Record<string, never>
  const tl = doc.content.timeline
  switch (c.gesture.kind) {
    case 'rangeAssign':
      return rangeAssign(cuts, a.camera, a.a, a.b, { first: tl.frameStart, last: tl.frameEnd })
    case 'boundaryMove':
      return boundaryMove(cuts, a.leftIndex, a.frame)
    case 'splitAt':
      return splitAt(cuts, a.frame)
    case 'removeCut':
      return removeCut(a.id)
    case 'reassignCut':
      return reassignCut(a.id, a.camera)
    case 'swapWithNext':
      return swapWithNext(cuts, a.index)
    default:
      throw new Error(`unknown gesture ${c.gesture.kind}`)
  }
}

function assertContiguous(doc: DirectorDocument, label: string): void {
  const cuts = cutsOf(doc)
  const tl = doc.content.timeline
  assert.equal(cuts[0].sourceFrameStart, tl.frameStart, `${label}: starts at the first frame`)
  assert.equal(cuts[cuts.length - 1].sourceFrameEnd, tl.frameEnd, `${label}: ends at the last frame`)
  for (let i = 0; i < cuts.length; i++) {
    assert.ok(cuts[i].sourceFrameEnd >= cuts[i].sourceFrameStart, `${label}: cut ${i} has at least one frame`)
    if (i > 0) assert.equal(cuts[i].sourceFrameStart, cuts[i - 1].sourceFrameEnd + 1, `${label}: no gap/overlap at ${i}`)
  }
}

test('fixture names the SHOT-03 reorder reading and covers every gesture kind', () => {
  assert.equal(gestures.version, 1)
  assert.match(gestures.notes, /reorder read as boundary moves \+ re-assign \+ swap/)
  const names = gestures.cases.map((c) => c.name)
  for (const n of ['assign-middle-range', 'assign-across-boundary', 'boundary-right', 'boundary-left', 'split',
    'remove-first', 'remove-middle', 'reassign', 'swap']) {
    assert.ok(names.includes(n), n)
  }
  assertContiguous(fixture(), 'fixture')
})

for (const c of gestures.cases) {
  test(`gesture ${c.name}: helper edits equal the fixture and give the expected contiguous cut list`, () => {
    const doc = fixture()
    const edits = run(doc, c)
    assert.deepEqual(edits, c.edits)
    for (const e of edits) assert.ok(e.op === 'cut' || e.op === 'cut-remove', 'only cut / cut-remove ops')
    const r = applyDirectorEdits(doc, null, edits)
    assert.ok(r.ok, r.ok ? '' : `${r.code}: ${r.message}`)
    if (!r.ok) return
    const got = cutsOf(r.document).map((x) => ({ camera: x.cameraNodeId, start: x.sourceFrameStart, end: x.sourceFrameEnd }))
    assert.deepEqual(got, c.cuts)
    assertContiguous(r.document, c.name)
  })
}

test('cutAt: closed ranges, null off the list', () => {
  const cuts = cutsOf(fixture())
  assert.equal(cutAt(cuts, 0)?.index, 0)
  assert.equal(cutAt(cuts, 143)?.index, 0)
  assert.equal(cutAt(cuts, 144)?.index, 1)
  assert.equal(cutAt(cuts, 359)?.cut.id, 'phase31_camera__c_c4')
  assert.equal(cutAt(cuts, 360), null)
  assert.equal(cutAt(cuts, -1), null)
})

test('boundaryMove: clamps so both cuts keep a frame; on the boundary or without a next cut -> []', () => {
  const cuts = cutsOf(fixture())
  assert.deepEqual(boundaryMove(cuts, 0, 143), [])
  assert.deepEqual(boundaryMove(cuts, 0, 143.4), [])
  assert.deepEqual(boundaryMove(cuts, 3, 200), [])
  assert.deepEqual(boundaryMove(cuts, 0, 9999), [{ op: 'cut', id: 'phase31_camera__c_c1', end: '274f' }])
  assert.deepEqual(boundaryMove(cuts, 0, -50), [{ op: 'cut', id: 'phase31_camera__c_c2', start: '1f' }])
  const doc = fixture()
  const r = applyDirectorEdits(doc, null, boundaryMove(cuts, 0, 9999))
  assert.ok(r.ok)
  if (r.ok) {
    const next = cutsOf(r.document)
    assert.deepEqual([next[1].sourceFrameStart, next[1].sourceFrameEnd], [275, 275])
    assertContiguous(r.document, 'clamped right')
  }
})

test('splitAt: [] at a cut start or off every cut; copies the whole shot note, never the move parameters', () => {
  const cuts = cutsOf(fixture())
  assert.deepEqual(splitAt(cuts, 144), [])
  assert.deepEqual(splitAt(cuts, 0), [])
  assert.deepEqual(splitAt(cuts, 400), [])
  const [edit] = splitAt(cuts, 330) as Extract<DirectorEdit, { op: 'cut' }>[]
  assert.deepEqual(edit.shot, cuts[3].director?.shot)
  assert.notEqual(edit.shot, cuts[3].director?.shot, 'a copy, not the same object')
  assert.equal(edit.move, undefined)
  assert.deepEqual(Object.keys(edit.shot ?? {}).sort(), ['angle', 'intent', 'move', 'size'])
  const bare = cuts.map((c) => ({ ...c, director: undefined }))
  assert.deepEqual(splitAt(bare, 200), [{ op: 'cut', camera: 'cam_master', start: '200f' }])
})

test('swapWithNext: [] on the last cut and for two cuts on the same camera', () => {
  const cuts = cutsOf(fixture())
  assert.deepEqual(swapWithNext(cuts, 3), [])
  const same = cuts.map((c, i) => (i === 2 ? { ...c, cameraNodeId: 'cam_master' } : c))
  assert.deepEqual(swapWithNext(same, 1), [])
})

test('rangeAssign: reversed range normalises, out-of-timeline clamps, an already covering cut on that camera -> []', () => {
  const cuts = cutsOf(fixture())
  const bounds = { first: 0, last: 359 }
  assert.deepEqual(rangeAssign(cuts, 'cam-main', 400, 300, bounds), [{ op: 'cut', camera: 'cam-main', start: '300f', end: '359f' }])
  assert.deepEqual(rangeAssign(cuts, 'cam-main', -20, 10.4, bounds), [{ op: 'cut', camera: 'cam-main', start: '0f', end: '10f' }])
  assert.deepEqual(rangeAssign(cuts, 'cam_master', 144, 275, bounds), [])
  assert.deepEqual(rangeAssign(cuts, 'cam_master', 160, 200, bounds), [])
  assert.equal(rangeAssign(cuts, 'cam_ots', 144, 275, bounds).length, 1, 'another camera on the same range writes')
})

describe('round 1 (D-12)', () => {
  const bounds = { first: 0, last: 359 }
  const ranges = (doc: DirectorDocument) => cutsOf(doc).map((x) => [x.cameraNodeId, x.sourceFrameStart, x.sourceFrameEnd])

  /** The fixture with the active cut list re-ranged (same cuts, same order). */
  function withRanges(spans: [number, number][]): DirectorDocument {
    const doc = fixture()
    const cuts = cutsOf(doc)
    spans.forEach(([s, e], i) => {
      cuts[i].sourceFrameStart = s
      cuts[i].sourceFrameEnd = e
    })
    return doc
  }

  function applyOk(doc: DirectorDocument, edits: DirectorEdit[]): DirectorDocument {
    const r = applyDirectorEdits(doc, null, edits)
    assert.ok(r.ok, r.ok ? '' : `${r.code}: ${r.message}`)
    return (r as Extract<typeof r, { ok: true }>).document
  }

  test('constants: insert up to 2 s, cuts kept at least 0.5 s', () => {
    assert.equal(INSERT_SECONDS, 2)
    assert.equal(MIN_CUT_SECONDS, 0.5)
  })

  test('addShotAt inside a cut on another camera: playhead to that cut end, old cut ends a frame before', () => {
    const doc = fixture()
    const edits = addShotAt(cutsOf(doc), 'cam_ots', 200, bounds)
    assert.deepEqual(edits, [{ op: 'cut', camera: 'cam_ots', start: '200f', end: '275f' }])
    const out = applyOk(doc, edits)
    assert.deepEqual(ranges(out), [
      ['cam_follow', 0, 143], ['cam_master', 144, 199], ['cam_ots', 200, 275], ['cam_ots', 276, 299], ['cam_cu_zhang', 300, 359],
    ])
    assertContiguous(out, 'add shot inside')
  })

  test('addShotAt on a cut start covers that whole cut (same cut count, new camera)', () => {
    const doc = fixture()
    const edits = addShotAt(cutsOf(doc), 'cam_ots', 144.2, bounds)
    assert.deepEqual(edits, [{ op: 'cut', camera: 'cam_ots', start: '144f', end: '275f' }])
    const out = applyOk(doc, edits)
    assert.deepEqual(ranges(out), [['cam_follow', 0, 143], ['cam_ots', 144, 275], ['cam_ots', 276, 299], ['cam_cu_zhang', 300, 359]])
    assertContiguous(out, 'add shot at start')
  })

  test('addShotAt: same camera as the cut under the playhead, or outside the timeline -> []', () => {
    const cuts = cutsOf(fixture())
    assert.deepEqual(addShotAt(cuts, 'cam_master', 200, bounds), [])
    assert.deepEqual(addShotAt(cuts, 'cam_ots', 400, bounds), [])
    assert.deepEqual(addShotAt(cuts, 'cam_ots', -1, bounds), [])
  })

  test('addShotAt on an uncovered span runs to the next cut start - 1; with no cuts to the timeline end', () => {
    const cuts = cutsOf(fixture())
    const gap = cuts.filter((_, i) => i !== 1)
    assert.deepEqual(addShotAt(gap, 'cam_master', 200, bounds), [{ op: 'cut', camera: 'cam_master', start: '200f', end: '275f' }])
    assert.deepEqual(addShotAt(cuts.slice(0, 1), 'cam_ots', 150, bounds), [{ op: 'cut', camera: 'cam_ots', start: '150f', end: '359f' }])
    assert.deepEqual(addShotAt([], 'cam_ots', 10, bounds), [{ op: 'cut', camera: 'cam_ots', start: '10f', end: '359f' }])
  })

  test('insertBetween with a 4 s next cut at 24 fps: 2 s cut at its start, the next cut starts 48 frames later', () => {
    const doc = withRanges([[0, 143], [144, 239], [240, 299], [300, 359]])
    const edits = insertBetween(cutsOf(doc), 0, 'cam_ots', 24)
    assert.deepEqual(edits, [{ op: 'cut', camera: 'cam_ots', start: '144f', end: '191f' }])
    const out = applyOk(doc, edits)
    assert.deepEqual(ranges(out), [
      ['cam_follow', 0, 143], ['cam_ots', 144, 191], ['cam_master', 192, 239], ['cam_ots', 240, 299], ['cam_cu_zhang', 300, 359],
    ])
    assertContiguous(out, 'insert 4 s')
  })

  test('insertBetween keeps the next cut at least 0.5 s: 1.5 s -> 24 frames, 0.8 s -> []', () => {
    const mid = cutsOf(withRanges([[0, 143], [144, 179], [180, 299], [300, 359]]))
    assert.deepEqual(insertBetween(mid, 0, 'cam_ots', 24), [{ op: 'cut', camera: 'cam_ots', start: '144f', end: '167f' }])
    const short = cutsOf(withRanges([[0, 143], [144, 162], [163, 299], [300, 359]]))
    assert.deepEqual(insertBetween(short, 0, 'cam_ots', 24), [])
  })

  test('insertBetween on the next cut camera, at the last index or off the list -> []', () => {
    const cuts = cutsOf(fixture())
    assert.deepEqual(insertBetween(cuts, 0, 'cam_master', 24), [])
    assert.deepEqual(insertBetween(cuts, 3, 'cam_ots', 24), [])
    assert.deepEqual(insertBetween(cuts, -1, 'cam_ots', 24), [])
  })
})
