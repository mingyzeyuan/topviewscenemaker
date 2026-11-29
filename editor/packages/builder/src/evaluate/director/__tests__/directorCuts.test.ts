// Topview Director: director cut list (SHOT-05, D-04, D-06), list ops and the structural aggregator.
import { describe, expect, test } from 'vitest'
import type { DirectorDocument } from '../../../contract/types'
import * as api from '../../index'
import {
  activeCutSequence,
  nextCutId,
  overwriteCutRange,
  removeCut,
  validateDirectorCuts,
  validateShotNote,
  type DirectorCut,
} from '../cuts'
import { issueKey, newStructuralErrors, validateDirectorStructure } from '../structure'

function cut(id: string, cameraNodeId: string, s: number, e: number, extra: Partial<DirectorCut> = {}): DirectorCut {
  return { id, cameraNodeId, sourceFrameStart: s, sourceFrameEnd: e, ...extra }
}

interface DocOpts {
  cuts?: DirectorCut[] | null
  scriptClips?: unknown[]
  waypointPathClips?: unknown[]
}

function doc({ cuts = [], scriptClips = [], waypointPathClips = [] }: DocOpts = {}): DirectorDocument {
  return {
    content: {
      nodes: [
        { id: 'cam_a', type: 'camera', name: 'A' },
        { id: 'cam_b', type: 'camera', name: 'B' },
        { id: 'char_liu', type: 'character', name: '铁头刘', transform: { position: [0, 0, 0] } },
      ],
      environment: { display: { groundHeight: 0 } },
      timeline: { fps: 24, frameStart: 0, frameEnd: 239, animation: { scriptClips, waypointPathClips } },
      editorial:
        cuts === null
          ? undefined
          : { version: 1, activeSequenceId: 'director_cuts', sequences: [{ id: 'director_cuts', clips: cuts }] },
    },
  } as unknown as DirectorDocument
}

const codes = (d: DirectorDocument) => validateDirectorCuts(d).map((i) => i.code)

describe('validateDirectorCuts', () => {
  test('contiguous list covering the timeline is clean', () => {
    expect(validateDirectorCuts(doc({ cuts: [cut('c1', 'cam_a', 0, 119), cut('c2', 'cam_b', 120, 239)] }))).toEqual([])
  })

  test('gap is one error on the second cut with the missing frames', () => {
    const issues = validateDirectorCuts(doc({ cuts: [cut('c1', 'cam_a', 0, 100), cut('c2', 'cam_b', 120, 239)] }))
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({
      code: 'CUT_GAP',
      severity: 'error',
      clipId: 'c2',
      otherClipId: 'c1',
      sequenceId: 'director_cuts',
      frameStart: 101,
      frameEnd: 119,
    })
  })

  test('overlap and backwards order', () => {
    expect(codes(doc({ cuts: [cut('c1', 'cam_a', 0, 130), cut('c2', 'cam_b', 120, 239)] }))).toEqual(['CUT_OVERLAP'])
    expect(codes(doc({ cuts: [cut('c2', 'cam_b', 120, 239), cut('c1', 'cam_a', 0, 119)] }))).toContain('CUT_OVERLAP')
  })

  test('camera must be a camera node', () => {
    const issues = validateDirectorCuts(
      doc({ cuts: [cut('c1', 'char_liu', 0, 119), cut('c2', 'cam_gone', 120, 239)] }),
    )
    expect(issues.map((i) => [i.code, i.clipId, i.nodeId])).toEqual([
      ['CUT_CAMERA_MISSING', 'c1', 'char_liu'],
      ['CUT_CAMERA_MISSING', 'c2', 'cam_gone'],
    ])
  })

  test('out of range', () => {
    expect(codes(doc({ cuts: [cut('c1', 'cam_a', 0, 119), cut('c2', 'cam_b', 120, 300)] }))).toEqual([
      'CUT_OUT_OF_RANGE',
    ])
  })

  test('invalid ranges are not also gaps or overlaps', () => {
    expect(
      codes(doc({ cuts: [cut('c1', 'cam_a', 0, 119), cut('c2', 'cam_b', 120.5, 200), cut('c3', 'cam_a', 120, 239)] })),
    ).toEqual(['CUT_RANGE_INVALID'])
    expect(
      codes(doc({ cuts: [cut('c1', 'cam_a', 0, 119), cut('c2', 'cam_b', 200, 150), cut('c3', 'cam_a', 120, 239)] })),
    ).toEqual(['CUT_RANGE_INVALID'])
  })

  test('duplicate id and invalid shot note', () => {
    expect(codes(doc({ cuts: [cut('c1', 'cam_a', 0, 119), cut('c1', 'cam_b', 120, 239)] }))).toEqual([
      'CUT_DUPLICATE_ID',
    ])
    const bad = cut('c2', 'cam_b', 120, 239, { director: { shot: { size: 'huge' as never } } })
    const issues = validateDirectorCuts(doc({ cuts: [cut('c1', 'cam_a', 0, 119), bad] }))
    expect(issues.map((i) => i.code)).toEqual(['CUT_SHOT_INVALID'])
    expect(issues[0].message).toContain('extreme-close')
  })

  test('coverage warning is reported once', () => {
    const head = validateDirectorCuts(doc({ cuts: [cut('c1', 'cam_a', 24, 119), cut('c2', 'cam_b', 120, 200)] }))
    expect(head.map((i) => [i.code, i.severity, i.clipId])).toEqual([['CUTS_DO_NOT_COVER_TIMELINE', 'warning', 'c1']])
    const tail = validateDirectorCuts(doc({ cuts: [cut('c1', 'cam_a', 0, 119), cut('c2', 'cam_b', 120, 200)] }))
    expect(tail.map((i) => [i.code, i.clipId])).toEqual([['CUTS_DO_NOT_COVER_TIMELINE', 'c2']])
  })

  test('every cut issue has clip id and sequence id', () => {
    const issues = validateDirectorCuts(
      doc({ cuts: [cut('c1', 'char_liu', 10, 100), cut('c1', 'cam_b', 90, 300, { director: { shot: { move: 'dolly' as never } } })] }),
    )
    expect(issues.length).toBeGreaterThan(3)
    for (const i of issues) {
      expect(i.clipId).toBe('c1')
      expect(i.sequenceId).toBe('director_cuts')
    }
  })

  test('no editorial or empty sequence is clean', () => {
    expect(validateDirectorCuts(doc({ cuts: null }))).toEqual([])
    expect(validateDirectorCuts(doc({ cuts: [] }))).toEqual([])
    expect(validateDirectorCuts(doc({ cuts: [cut('c1', 'cam_a', 0, 239)] }), 'other')).toEqual([])
  })

  test('activeCutSequence', () => {
    expect(activeCutSequence(doc({ cuts: [] }))?.id).toBe('director_cuts')
    expect(activeCutSequence(doc({ cuts: null }))).toBeNull()
  })
})

describe('validateShotNote', () => {
  test('valid note', () => {
    expect(validateShotNote({ size: 'close', move: 'static', angle: 'eye-level', intent: 'x' })).toBeNull()
    expect(validateShotNote({})).toBeNull()
  })

  test('bad enum lists the allowed values', () => {
    const msg = validateShotNote({ move: 'dolly' })
    expect(msg).toContain('move')
    expect(msg).toContain('static, push-in, pull-out, pan, track, follow')
  })

  test('unknown field and non-object', () => {
    expect(validateShotNote({ lens: '35mm' })).toContain('lens')
    expect(validateShotNote('close')).not.toBeNull()
    expect(validateShotNote({ intent: 3 })).toContain('intent')
  })
})

describe('overwriteCutRange', () => {
  test('splits a spanning cut and copies camera and note', () => {
    const note = { shot: { size: 'wide' as const } }
    const out = overwriteCutRange([cut('c1', 'cam_a', 0, 239, { director: note })], cut('c2', 'cam_b', 100, 149))
    expect(out.map((c) => [c.id, c.cameraNodeId, c.sourceFrameStart, c.sourceFrameEnd])).toEqual([
      ['c1', 'cam_a', 0, 99],
      ['c2', 'cam_b', 100, 149],
      ['c1_r', 'cam_a', 150, 239],
    ])
    expect(out[2].director).toEqual(note)
    expect(out[2].director).not.toBe(out[0].director)
  })

  test('remainder ids stay unique', () => {
    const out = overwriteCutRange(
      [cut('c1', 'cam_a', 0, 239), cut('c1_r', 'cam_b', 240, 300)],
      cut('c2', 'cam_b', 100, 149),
    )
    expect(out.map((c) => c.id)).toEqual(['c1', 'c2', 'c1_r2', 'c1_r'])
  })

  test('exact range replaces the cut', () => {
    const out = overwriteCutRange(
      [cut('c1', 'cam_a', 0, 119), cut('c2', 'cam_b', 120, 239)],
      cut('c3', 'cam_a', 120, 239),
    )
    expect(out.map((c) => [c.id, c.sourceFrameStart, c.sourceFrameEnd])).toEqual([
      ['c1', 0, 119],
      ['c3', 120, 239],
    ])
  })

  test('range over several cuts trims neighbours and drops covered cuts', () => {
    const out = overwriteCutRange(
      [cut('c1', 'cam_a', 0, 59), cut('c2', 'cam_b', 60, 119), cut('c3', 'cam_a', 120, 179), cut('c4', 'cam_b', 180, 239)],
      cut('n', 'cam_a', 30, 199),
    )
    expect(out.map((c) => [c.id, c.sourceFrameStart, c.sourceFrameEnd])).toEqual([
      ['c1', 0, 29],
      ['n', 30, 199],
      ['c4', 200, 239],
    ])
  })

  test('same id redefines the cut', () => {
    const out = overwriteCutRange([cut('c1', 'cam_a', 0, 119), cut('c2', 'cam_b', 120, 239)], cut('c2', 'cam_a', 100, 239))
    expect(out.map((c) => [c.id, c.cameraNodeId, c.sourceFrameStart, c.sourceFrameEnd])).toEqual([
      ['c1', 'cam_a', 0, 99],
      ['c2', 'cam_a', 100, 239],
    ])
  })
})

describe('removeCut', () => {
  const list = [cut('c1', 'cam_a', 0, 59), cut('c2', 'cam_b', 60, 119), cut('c3', 'cam_a', 120, 239)]

  test('middle: previous cut extends to the removed end', () => {
    expect(removeCut(list, 'c2')?.map((c) => [c.id, c.sourceFrameStart, c.sourceFrameEnd])).toEqual([
      ['c1', 0, 119],
      ['c3', 120, 239],
    ])
  })

  test('first: next cut starts at the removed start', () => {
    expect(removeCut(list, 'c1')?.map((c) => [c.id, c.sourceFrameStart, c.sourceFrameEnd])).toEqual([
      ['c2', 0, 119],
      ['c3', 120, 239],
    ])
  })

  test('unknown id is null; input untouched', () => {
    expect(removeCut(list, 'nope')).toBeNull()
    expect(list[0].sourceFrameEnd).toBe(59)
  })
})

test('nextCutId picks the lowest unused number', () => {
  expect(nextCutId([])).toBe('cut_1')
  expect(nextCutId([{ id: 'cut_1' }, { id: 'cut_3' }])).toBe('cut_2')
  expect(nextCutId([{ id: 'shot_1' }], 'shot')).toBe('shot_2')
})

describe('validateDirectorStructure', () => {
  const script = (id: string, s: number, e: number) => ({
    id,
    target: { type: 'character', nodeId: 'char_liu' },
    kind: 'action',
    text: 'walks',
    frameStart: s,
    frameEnd: e,
  })
  const path = (id: string, frames: [number, number?][]) => ({
    id,
    target: { type: 'character', nodeId: 'char_liu' },
    frameStart: 0,
    frameEnd: frames[frames.length - 1][0],
    waypoints: frames.map(([frame, wait], k) => ({ id: `w${k}`, x: k + 1, z: 0, frame, ...(wait ? { wait } : {}) })),
  })

  test('script and path out of range are errors', () => {
    const d = doc({
      cuts: [cut('c1', 'cam_a', 0, 239)],
      scriptClips: [script('s_ok', 0, 100), script('s_bad', 200, 260)],
      waypointPathClips: [path('p1', [[100], [230, 20]])],
    })
    const issues = validateDirectorStructure(d)
    const oor = issues.filter((i) => i.code.endsWith('_OUT_OF_RANGE'))
    expect(oor.map((i) => [i.code, i.severity, i.clipId])).toEqual([
      ['SCRIPT_OUT_OF_RANGE', 'error', 's_bad'],
      ['PATH_OUT_OF_RANGE', 'error', 'p1'],
    ])
    expect(oor[1]).toMatchObject({ frameStart: 0, frameEnd: 250 })
  })

  test('aggregates cut issues', () => {
    const d = doc({ cuts: [cut('c1', 'cam_a', 0, 100), cut('c2', 'cam_b', 120, 239)] })
    expect(validateDirectorStructure(d).map((i) => i.code)).toEqual(['CUT_GAP'])
  })

  test('issueKey', () => {
    expect(issueKey({ code: 'CUT_GAP', severity: 'error', clipId: 'c2', otherClipId: 'c1' })).toBe('CUT_GAP|c2|c1||')
  })

  test('newStructuralErrors returns only new errors', () => {
    const before = doc({ cuts: [cut('c1', 'cam_a', 0, 100), cut('c2', 'cam_b', 120, 239)] })
    const after = doc({
      cuts: [cut('c1', 'cam_a', 0, 100), cut('c2', 'cam_b', 120, 239)],
      scriptClips: [script('s_bad', 200, 260)],
    })
    expect(newStructuralErrors(before, after).map((i) => i.code)).toEqual(['SCRIPT_OUT_OF_RANGE'])
    expect(newStructuralErrors(before, before)).toEqual([])
  })
})

test('evaluate barrel re-exports the Phase 3 contracts', () => {
  const exported = api as unknown as Record<string, unknown>
  for (const name of [
    'validateDirectorCuts',
    'parseRange',
    'parseInstant',
    'findNode',
    'overwriteCutRange',
    'removeCut',
    'validateDirectorStructure',
    'newStructuralErrors',
  ]) {
    expect(typeof exported[name], name).toBe('function')
  }
  expect(api.SHOT_SIZES).toContain('extreme-close')
})
