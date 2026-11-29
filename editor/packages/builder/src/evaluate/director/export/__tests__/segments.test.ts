// Topview Director: renderer profiles and segment planning (H3-01, D-01..D-04). Table tests, Wave 0.
import { describe, expect, test } from 'vitest'
import {
  GENERIC_PROFILE,
  H3_PROFILE,
  RENDER_PROFILES,
  exportSize,
  mergeProfile,
  resolveMaxFrames,
  validFrames,
  type RenderProfile,
} from '../profiles'
import { planSegments, type CutSpan, type SegmentPlan } from '../segments'

function spans(...frames: number[]): CutSpan[] {
  return frames.map((f, i) => ({ cutId: `c${i + 1}`, frames: f }))
}

function okPlan(plan: SegmentPlan) {
  if (!plan.ok) throw new Error(`expected ok plan, got ${plan.code}: ${plan.message}`)
  return plan
}

function shape(plan: SegmentPlan) {
  return okPlan(plan).segments.map((s) => [s.cutIds.join('+'), s.keptFrames, s.renderedFrames, s.padFrames])
}

describe('profiles', () => {
  test.each([
    [1, 5],
    [5, 5],
    [6, 22],
    [120, 124],
    [124, 124],
    [144, 158],
    [243, 243],
    [244, 260],
    [719, 719],
  ])('validFrames 17n+5: %i -> %i', (k, r) => {
    expect(validFrames(k, H3_PROFILE.frameRule)).toBe(r)
  })

  test('validFrames with no rule keeps the length', () => {
    expect(validFrames(1, null)).toBe(1)
    expect(validFrames(137, null)).toBe(137)
  })

  test('built-in profiles', () => {
    expect(RENDER_PROFILES.h3).toBe(H3_PROFILE)
    expect(RENDER_PROFILES.generic).toBe(GENERIC_PROFILE)
    expect(H3_PROFILE).toMatchObject({
      id: 'h3',
      neutral: false,
      fps: 24,
      frameRule: { step: 17, offset: 5 },
      minFrames: 5,
      maxFrames: 719,
      defaultMaxFrames: 243,
      minCutFrames: 48,
      sizeMultiple: 32,
      defaultShortSide: 512,
      maxRefs: 9,
      refSyntax: '<Picture {n}>',
      promptMaxWords: 500,
      figures: 'proxy',
    })
    // 04-25 (D-23): generic is the neutral default with proxies and plates auto
    expect(GENERIC_PROFILE).toMatchObject({
      id: 'generic',
      neutral: true,
      fps: null,
      frameRule: null,
      minFrames: 1,
      maxFrames: null,
      defaultMaxFrames: null,
      minCutFrames: 0,
      sizeMultiple: 2,
      defaultShortSide: 768,
      maxRefs: null,
      promptMaxWords: null,
      figures: 'proxy',
      plateFrames: 'auto',
    })
    // Both built-ins pass their own validation.
    expect(mergeProfile(H3_PROFILE, {})).toEqual({ ok: true, profile: H3_PROFILE, overridden: [] })
    expect(mergeProfile(GENERIC_PROFILE, {}).ok).toBe(true)
  })

  test('figures override: mannequin accepted and listed, unknown mode refused (D-13)', () => {
    const m = mergeProfile(H3_PROFILE, { figures: 'mannequin' })
    expect(m.ok && m.profile.figures).toBe('mannequin')
    expect(m.ok && m.overridden).toEqual(['figures'])
    expect(mergeProfile(H3_PROFILE, { figures: 'proxy' })).toEqual({ ok: true, profile: H3_PROFILE, overridden: [] })
    const bad = mergeProfile(H3_PROFILE, { figures: 'x' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.details).toEqual({ field: 'figures', value: 'x', reason: 'must be one of proxy, mannequin' })
  })

  test.each([
    [undefined, 243],
    ['12', 277],
    ['12s', 277],
    [12, 277],
    ['288f', 277],
    ['30s', 719],
    ['243f', 243],
  ])('resolveMaxFrames h3 %s -> %i (rounded down)', (input, frames) => {
    expect(resolveMaxFrames(H3_PROFILE, input, 24)).toEqual({ ok: true, maxFrames: frames })
  })

  test('resolveMaxFrames refuses above the profile limit', () => {
    const r = resolveMaxFrames(H3_PROFILE, '31s', 24)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe('EXPORT_PROFILE_INVALID')
    expect(r.details).toMatchObject({ max: '31s', maxFrames: 744, profileLimitFrames: 719 })
    expect(r.message).toContain('719')
  })

  test.each(['0.1s', '3f', 'ten', '-2', ''])('resolveMaxFrames refuses %j', (input) => {
    const r = resolveMaxFrames(H3_PROFILE, input, 24)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.code).toBe('EXPORT_PROFILE_INVALID')
  })

  test('resolveMaxFrames generic: no limit, no rounding', () => {
    expect(resolveMaxFrames(GENERIC_PROFILE, undefined, 30)).toEqual({ ok: true, maxFrames: null })
    expect(resolveMaxFrames(GENERIC_PROFILE, '10s', 24)).toEqual({ ok: true, maxFrames: 240 })
    expect(resolveMaxFrames(GENERIC_PROFILE, '1000s', 30)).toEqual({ ok: true, maxFrames: 30000 })
  })

  test.each([
    [16 / 9, 768, 2, 1366, 768],
    [16 / 9, 768, 32, 1376, 768],
    [9 / 16, 768, 32, 768, 1376],
    [21 / 9, 768, 32, 1792, 768],
    [1, 768, 32, 768, 768],
    [16 / 9, 512, 32, 896, 512],
    [16 / 9, 512, 2, 910, 512],
  ])('exportSize aspect %f short %i multiple %i -> %ix%i', (aspect, short, multiple, width, height) => {
    expect(exportSize(aspect, short, multiple)).toEqual({ width, height })
  })
})

describe('profile override', () => {
  test('raises the limit without code changes (D-01)', () => {
    const m = mergeProfile(H3_PROFILE, { maxFrames: 1433 })
    expect(m.ok).toBe(true)
    if (!m.ok) return
    expect(m.overridden).toEqual(['maxFrames'])
    expect(m.profile).toEqual({ ...H3_PROFILE, maxFrames: 1433 })
    expect(H3_PROFILE.maxFrames).toBe(719)
    expect(resolveMaxFrames(m.profile, '50s', 24)).toEqual({ ok: true, maxFrames: 1195 })
    const plan = okPlan(planSegments(spans(1000), m.profile, { fps: 24, max: '50s' }))
    expect(plan.maxFrames).toBe(1195)
    expect(plan.segments).toEqual([{ index: 1, cutIds: ['c1'], keptFrames: 1000, renderedFrames: 1008, padFrames: 8 }])
  })

  test('overridden lists only changed keys', () => {
    const m = mergeProfile(H3_PROFILE, { fps: 24, minCutFrames: 24, frameRule: { step: 17, offset: 5 } })
    expect(m.ok && m.overridden).toEqual(['minCutFrames'])
  })

  test('generic override with a frame rule', () => {
    const m = mergeProfile(GENERIC_PROFILE, { frameRule: { step: 8, offset: 1 }, maxFrames: 241 })
    expect(m.ok).toBe(true)
    if (!m.ok) return
    expect(m.overridden).toEqual(['frameRule', 'maxFrames'])
    expect(shape(planSegments(spans(30), m.profile, { fps: 30 }))).toEqual([['c1', 30, 33, 3]])
  })

  test.each<[string, unknown, string]>([
    ['maxFrames off the frame rule', { maxFrames: 720 }, 'maxFrames'],
    ['defaultMaxFrames above maxFrames', { defaultMaxFrames: 800 }, 'defaultMaxFrames'],
    ['fps zero', { fps: 0 }, 'fps'],
    ['frameRule step zero', { frameRule: { step: 0, offset: 5 } }, 'frameRule'],
    ['odd sizeMultiple', { sizeMultiple: 3 }, 'sizeMultiple'],
    ['id', { id: 'x' }, 'id'],
    ['unknown key', { colour: 1 }, 'colour'],
    ['refSyntax without {n}', { refSyntax: '<Picture>' }, 'refSyntax'],
    ['promptStyle', { promptStyle: 'prose' }, 'promptStyle'],
    ['maxRefs', { maxRefs: 100 }, 'maxRefs'],
    ['defaultShortSide', { defaultShortSide: 770 }, 'defaultShortSide'],
    ['minCutFrames', { minCutFrames: -1 }, 'minCutFrames'],
    ['non-object', 'h3', 'profile'],
    ['array', [], 'profile'],
    ['null', null, 'profile'],
  ])('invalid override: %s', (_name, override, field) => {
    const m = mergeProfile(H3_PROFILE, override)
    expect(m.ok).toBe(false)
    if (m.ok) return
    expect(m.code).toBe('EXPORT_PROFILE_INVALID')
    expect(m.details.field).toBe(field)
    expect(m.message).toContain(field)
  })
})

describe('merge', () => {
  test('demo cuts 144/132/24/60 -> K 144/132/84, R 158/141/90', () => {
    const plan = okPlan(planSegments(spans(144, 132, 24, 60), H3_PROFILE, { fps: 24 }))
    expect(plan.maxFrames).toBe(243)
    expect(plan.warnings).toEqual([])
    expect(plan.segments).toEqual([
      { index: 1, cutIds: ['c1'], keptFrames: 144, renderedFrames: 158, padFrames: 14 },
      { index: 2, cutIds: ['c2'], keptFrames: 132, renderedFrames: 141, padFrames: 9 },
      { index: 3, cutIds: ['c3', 'c4'], keptFrames: 84, renderedFrames: 90, padFrames: 6 },
    ])
  })

  test('one cut per segment when no cut is short', () => {
    expect(shape(planSegments(spans(48, 100, 243), H3_PROFILE, { fps: 24 }))).toEqual([
      ['c1', 48, 56, 8],
      ['c2', 100, 107, 7],
      ['c3', 243, 243, 0],
    ])
  })

  test('merge tie goes to the previous segment', () => {
    expect(shape(planSegments(spans(100, 30, 100), H3_PROFILE, { fps: 24, max: '243f' }))).toEqual([
      ['c1+c2', 130, 141, 11],
      ['c3', 100, 107, 7],
    ])
  })

  test('merge picks the neighbour giving the shorter merged length', () => {
    expect(shape(planSegments(spans(60, 30, 100), H3_PROFILE, { fps: 24 }))).toEqual([
      ['c1+c2', 90, 90, 0],
      ['c3', 100, 107, 7],
    ])
  })

  test('merge respects the maximum: a short cut that cannot merge stays alone with SEGMENT_SHORT', () => {
    const plan = okPlan(planSegments(spans(230, 30, 230), H3_PROFILE, { fps: 24, max: '243f' }))
    expect(shape(plan)).toEqual([
      ['c1', 230, 243, 13],
      ['c2', 30, 39, 9],
      ['c3', 230, 243, 13],
    ])
    expect(plan.warnings).toEqual([{ code: 'SEGMENT_SHORT', segmentIndex: 2, cutIds: ['c2'], frames: 30 }])
  })

  test('merge falls back to the only neighbour that fits', () => {
    expect(shape(planSegments(spans(230, 30, 100), H3_PROFILE, { fps: 24 }))).toEqual([
      ['c1', 230, 243, 13],
      ['c2+c3', 130, 141, 11],
    ])
  })

  test('chained short cuts merge, restarting the scan after every merge', () => {
    expect(shape(planSegments(spans(20, 20, 20, 200), H3_PROFILE, { fps: 24 }))).toEqual([
      ['c1+c2+c3', 60, 73, 13],
      ['c4', 200, 209, 9],
    ])
  })

  test('a single short cut has no neighbour: SEGMENT_SHORT', () => {
    const plan = okPlan(planSegments(spans(30), H3_PROFILE, { fps: 24 }))
    expect(shape(plan)).toEqual([['c1', 30, 39, 9]])
    expect(plan.warnings).toEqual([{ code: 'SEGMENT_SHORT', segmentIndex: 1, cutIds: ['c1'], frames: 30 }])
  })

  test('every segment: R = validFrames(K), pad = R - K, indices 1..n in cut order', () => {
    const cuts = spans(5, 47, 48, 49, 120, 30, 30, 243, 1, 200)
    const plan = okPlan(planSegments(cuts, H3_PROFILE, { fps: 24 }))
    expect(plan.segments.map((s) => s.index)).toEqual(plan.segments.map((_, i) => i + 1))
    expect(plan.segments.flatMap((s) => s.cutIds)).toEqual(cuts.map((c) => c.cutId))
    for (const s of plan.segments) {
      const kept = s.cutIds.reduce((sum, id) => sum + cuts.find((c) => c.cutId === id)!.frames, 0)
      expect(s.keptFrames).toBe(kept)
      expect(s.keptFrames).toBeLessThanOrEqual(243)
      expect(s.renderedFrames).toBe(validFrames(s.keptFrames, H3_PROFILE.frameRule))
      expect(s.padFrames).toBe(s.renderedFrames - s.keptFrames)
      expect((s.renderedFrames - 5) % 17).toBe(0)
    }
  })

  test('empty cut list plans no segments', () => {
    expect(okPlan(planSegments([], H3_PROFILE, { fps: 24 })).segments).toEqual([])
  })
})

describe('refuse', () => {
  test('an over-long cut refuses the whole plan (D-04)', () => {
    const plan = planSegments(spans(144, 300), H3_PROFILE, { fps: 24, max: '243f' })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.code).toBe('EXPORT_CUT_TOO_LONG')
    expect(plan.details).toEqual({
      cutId: 'c2',
      frames: 300,
      seconds: 12.5,
      maxFrames: 243,
      maxSeconds: 10.125,
      profileLimitFrames: 719,
      profileLimitSeconds: 29.958,
      others: [],
    })
    expect(plan.message).toContain('c2')
    expect(plan.message).toContain('director cut')
    expect(plan.message).toContain('--max')
    expect('segments' in plan).toBe(false)
  })

  test('the first offending cut is named, the rest listed in others', () => {
    const plan = planSegments(spans(300, 144, 250), H3_PROFILE, { fps: 24 })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.details).toMatchObject({ cutId: 'c1', frames: 300, others: [{ cutId: 'c3', frames: 250 }] })
  })

  test('a raised --max inside the profile limit accepts the cut', () => {
    expect(shape(planSegments(spans(144, 300), H3_PROFILE, { fps: 24, max: '15s' }))).toEqual([
      ['c1', 144, 158, 14],
      ['c2', 300, 311, 11],
    ])
  })

  test('a --max beyond the profile limit refuses with EXPORT_PROFILE_INVALID', () => {
    const plan = planSegments(spans(144), H3_PROFILE, { fps: 24, max: '31s' })
    expect(plan.ok).toBe(false)
    if (!plan.ok) expect(plan.code).toBe('EXPORT_PROFILE_INVALID')
  })

  test('generic profile with an explicit --max refuses over-long cuts; no profile limit', () => {
    const plan = planSegments(spans(300), GENERIC_PROFILE, { fps: 24, max: '10s' })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.code).toBe('EXPORT_CUT_TOO_LONG')
    expect(plan.details).toMatchObject({ maxFrames: 240, profileLimitFrames: null, profileLimitSeconds: null })
  })
})

describe('fps', () => {
  test('h3 refuses a scene fps other than 24', () => {
    const plan = planSegments(spans(144), H3_PROFILE, { fps: 30 })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.code).toBe('EXPORT_FPS_UNSUPPORTED')
    expect(plan.details).toEqual({ sceneFps: 30, profileFps: 24 })
  })

  test('generic accepts any fps: R == K, no pad, no merge', () => {
    const plan = okPlan(planSegments(spans(144, 132, 24, 60), GENERIC_PROFILE, { fps: 30 }))
    expect(plan.maxFrames).toBeNull()
    expect(plan.warnings).toEqual([])
    expect(shape(plan)).toEqual([
      ['c1', 144, 144, 0],
      ['c2', 132, 132, 0],
      ['c3', 24, 24, 0],
      ['c4', 60, 60, 0],
    ])
  })

  test('an fps override changes what h3 accepts', () => {
    const m = mergeProfile(H3_PROFILE, { fps: 25 })
    expect(m.ok).toBe(true)
    if (!m.ok) return
    const profile: RenderProfile = m.profile
    expect(okPlan(planSegments(spans(100), profile, { fps: 25 })).segments).toHaveLength(1)
    expect(planSegments(spans(100), profile, { fps: 24 }).ok).toBe(false)
  })
})

describe('group scene (D-19): the whole cut sequence in one segment', () => {
  const demo = () => spans(144, 132, 24, 60)

  test('scene with --max 362f: one segment c1..c4, K 360, R 362, pad 2; no merge, no SEGMENT_SHORT', () => {
    const plan = okPlan(planSegments(demo(), H3_PROFILE, { fps: 24, max: '362f', group: 'scene' }))
    expect(plan.maxFrames).toBe(362)
    expect(plan.warnings).toEqual([])
    expect(plan.segments).toEqual([{ index: 1, cutIds: ['c1', 'c2', 'c3', 'c4'], keptFrames: 360, renderedFrames: 362, padFrames: 2 }])
  })

  test('scene with --max 30s (rounded to 719): R = validFrames(360) = 362', () => {
    expect(shape(planSegments(demo(), H3_PROFILE, { fps: 24, max: '30s', group: 'scene' }))).toEqual([['c1+c2+c3+c4', 360, 362, 2]])
  })

  test('scene longer than the default maximum refuses EXPORT_SCENE_TOO_LONG; nothing is split', () => {
    const plan = planSegments(demo(), H3_PROFILE, { fps: 24, group: 'scene' })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.code).toBe('EXPORT_SCENE_TOO_LONG')
    expect(plan.details).toEqual({
      frames: 360,
      seconds: 15,
      maxFrames: 243,
      maxSeconds: 10.125,
      profileLimitFrames: 719,
      profileLimitSeconds: 29.958,
      cutIds: ['c1', 'c2', 'c3', 'c4'],
    })
    expect(plan.message).toContain('--max')
    expect(plan.message).toContain('--group cuts')
    expect('segments' in plan).toBe(false)
  })

  test('scene longer than the profile limit suggests only --group cuts', () => {
    const plan = planSegments(spans(400, 400), H3_PROFILE, { fps: 24, max: '30s', group: 'scene' })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.code).toBe('EXPORT_SCENE_TOO_LONG')
    expect(plan.details).toMatchObject({ frames: 800, maxFrames: 719, profileLimitFrames: 719 })
    expect(plan.message).toContain('--group cuts')
    expect(plan.message).not.toContain('raise `--max`')
  })

  test('scene on generic (no maximum): one segment, R == K', () => {
    expect(shape(planSegments(demo(), GENERIC_PROFILE, { fps: 30, group: 'scene' }))).toEqual([['c1+c2+c3+c4', 360, 360, 0]])
  })

  test('group cuts (and the default) are unchanged: 144 / 132 / 84', () => {
    const cuts = shape(planSegments(demo(), H3_PROFILE, { fps: 24, group: 'cuts' }))
    expect(cuts).toEqual(shape(planSegments(demo(), H3_PROFILE, { fps: 24 })))
    expect(cuts.map((s) => s[1])).toEqual([144, 132, 84])
  })
})
