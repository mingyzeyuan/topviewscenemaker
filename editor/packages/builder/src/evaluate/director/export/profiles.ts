// Topview Director: renderer profiles for director export (H3-01, D-01). A profile holds every renderer limit
// (fps, frame rule, segment maximum, merge threshold, size multiple, reference limit, prompt style), so a later
// model or machine changes a validated override (mergeProfile), not code. Pure.
// - plateFrames (D-15, 04-17): the default plate rule of an export; `director export --plates` beats it.
// - neutral (D-23, 04-25): a neutral profile (generic, the default) exports plain scene data only: no segments, no
//   prompt text and no picture numbering. Model profiles (h3) add those as formatting on top. Not overridable.
import { FIGURE_MODES } from './figures'
import type { FigureMode } from './figures'
import { parseDuration } from '../time'

export type PromptStyle = 'ranges' | 'h3-shots'

export interface FrameRule {
  step: number
  offset: number
}

export interface RenderProfile {
  id: 'h3' | 'generic'
  /** D-23: true = plain scene data only (no segments, prompts or <Picture N>); false = a model formatting profile. */
  neutral: boolean
  /** Required scene fps; null = any (scene fps). */
  fps: number | null
  /** Valid rendered lengths are offset + step * n; null = any length (rendered = kept). */
  frameRule: FrameRule | null
  minFrames: number
  /** Hard segment limit; null = no limit. */
  maxFrames: number | null
  /** Segment maximum when the export gives no --max. */
  defaultMaxFrames: number | null
  /** Cuts shorter than this merge with a neighbour (D-02); 0 = never merge. */
  minCutFrames: number
  /** Segment clip width and height are multiples of this. */
  sizeMultiple: number
  defaultShortSide: number
  maxRefs: number | null
  refSyntax: string
  promptStyle: PromptStyle
  /** Prompt length warning threshold; null = none. */
  promptMaxWords: number | null
  /** How the export whitebox draws characters (D-13): proxy capsules or the skinned mannequin. */
  figures: FigureMode
  /**
   * Environment plate frames per cut (D-15, plates.ts): 'auto' = 1-3 by camera travel, 'first' = the first frame,
   * 'anchor' = only the anchor plate, as the one environment picture of every segment (D-20).
   */
  plateFrames: PlateFrames
}

export type PlateFrames = 'auto' | 'first' | 'anchor'
export const PLATE_FRAMES: readonly PlateFrames[] = ['auto', 'first', 'anchor']

export const H3_PROFILE: RenderProfile = {
  id: 'h3',
  neutral: false,
  fps: 24,
  frameRule: { step: 17, offset: 5 },
  minFrames: 5,
  maxFrames: 719,
  defaultMaxFrames: 243,
  minCutFrames: 48,
  sizeMultiple: 32,
  // D-22: H3 test clips render small (896x512 at 16:9); --short-side 768 or a profiles.json override for full size
  defaultShortSide: 512,
  maxRefs: 9,
  refSyntax: '<Picture {n}>',
  promptStyle: 'ranges',
  promptMaxWords: 500,
  figures: 'proxy',
  plateFrames: 'auto',
}

// D-23: the neutral default. Proxies (D-13: facing reads for any video model) and plates 'auto' (one grey environment
// image per camera pose, more for a moving camera); --figures / --plates still choose.
export const GENERIC_PROFILE: RenderProfile = {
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
  refSyntax: '<Picture {n}>',
  promptStyle: 'ranges',
  promptMaxWords: null,
  figures: 'proxy',
  plateFrames: 'auto',
}

export const RENDER_PROFILES: Record<'h3' | 'generic', RenderProfile> = {
  h3: H3_PROFILE,
  generic: GENERIC_PROFILE,
}

const PROMPT_STYLES: readonly PromptStyle[] = ['ranges', 'h3-shots']

/** Smallest valid frame count >= k (17n+5 for H3: 6 -> 22, 144 -> 158); a null rule keeps k. */
export function validFrames(k: number, rule: FrameRule | null): number {
  if (!rule) return k
  if (k <= rule.offset) return rule.offset
  return rule.offset + rule.step * Math.ceil((k - rule.offset) / rule.step)
}

function round3(x: number): number {
  return Math.round(x * 1e3) / 1e3
}

type ProfileRefusal = {
  ok: false
  code: 'EXPORT_PROFILE_INVALID'
  message: string
  details: Record<string, unknown>
}

/**
 * Segment maximum in frames for an export's --max (seconds "12" / "12s" / 12, or frames "288f").
 * Rounded DOWN to a valid count (12 s at 24 fps -> 277), then checked against minFrames and the profile limit.
 * No input -> defaultMaxFrames (or the limit); generic with no input -> null (no limit).
 */
export function resolveMaxFrames(
  profile: RenderProfile,
  input: string | number | undefined,
  fps: number,
): { ok: true; maxFrames: number | null } | ProfileRefusal {
  if (input === undefined) return { ok: true, maxFrames: profile.defaultMaxFrames ?? profile.maxFrames }
  const limit = profile.maxFrames
  const refuse = (why: string, extra: Record<string, unknown> = {}): ProfileRefusal => ({
    ok: false,
    code: 'EXPORT_PROFILE_INVALID',
    message: `invalid --max ${JSON.stringify(input)} for profile ${profile.id}: ${why}`,
    details: {
      max: input,
      ...extra,
      minFrames: profile.minFrames,
      profileLimitFrames: limit,
      profileLimitSeconds: limit === null ? null : round3(limit / fps),
    },
  })
  const text = typeof input === 'string' ? input.trim().replace(/^(\d+(?:\.\d+)?)s$/, '$1') : input
  const parsed = parseDuration(text, fps)
  if (!parsed.ok) return refuse(parsed.error)
  const requested = parsed.value.frame
  const rule = profile.frameRule
  const rounded =
    rule && requested >= rule.offset ? rule.offset + rule.step * Math.floor((requested - rule.offset) / rule.step) : requested
  if (requested < profile.minFrames || (rule && requested < rule.offset)) {
    return refuse(`${requested} frames is below the minimum of ${profile.minFrames} frames`, { maxFrames: requested })
  }
  if (limit !== null && rounded > limit) {
    return refuse(
      `${requested} frames (${round3(requested / fps)} s) is above the profile limit of ${limit} frames (${round3(limit / fps)} s)`,
      { maxFrames: requested },
    )
  }
  return { ok: true, maxFrames: rounded }
}

/** Clip size for a project aspect (width / height): short side fixed, long side rounded to the multiple. */
export function exportSize(aspect: number, shortSide: number, multiple: number): { width: number; height: number } {
  const snap = (x: number) => Math.max(multiple, Math.round(x / multiple) * multiple)
  const short = snap(shortSide)
  return aspect >= 1
    ? { width: snap(shortSide * aspect), height: short }
    : { width: short, height: snap(shortSide / aspect) }
}

export type ProfileOverride = Partial<Omit<RenderProfile, 'id' | 'neutral'>>

type MergeRefusal = {
  ok: false
  code: 'EXPORT_PROFILE_INVALID'
  message: string
  details: { field: string; value: unknown; reason: string }
}

const OVERRIDE_KEYS = Object.keys(H3_PROFILE).filter((k) => k !== 'id' && k !== 'neutral') as (keyof ProfileOverride)[]

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v)
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** First invalid field of a merged profile, or null. */
function checkProfile(p: RenderProfile): { field: string; reason: string } | null {
  const bad = (field: string, reason: string) => ({ field, reason })
  if (p.fps !== null && !(isInt(p.fps) && p.fps >= 1)) return bad('fps', 'must be a positive integer or null')
  if (p.frameRule !== null) {
    const r: unknown = p.frameRule
    if (!isPlainObject(r) || Object.keys(r).some((k) => k !== 'step' && k !== 'offset')) {
      return bad('frameRule', 'must be null or { step, offset }')
    }
    if (!(isInt(r.step) && r.step >= 1 && isInt(r.offset) && r.offset >= 1)) {
      return bad('frameRule', 'step and offset must be integers >= 1')
    }
  }
  if (!(isInt(p.minFrames) && p.minFrames >= 1)) return bad('minFrames', 'must be an integer >= 1')
  const onRule = (n: number) => validFrames(n, p.frameRule) === n
  if (p.maxFrames !== null) {
    if (!(isInt(p.maxFrames) && p.maxFrames >= p.minFrames)) return bad('maxFrames', 'must be null or an integer >= minFrames')
    if (!onRule(p.maxFrames)) return bad('maxFrames', 'must be a valid frame count of frameRule')
  }
  if (p.defaultMaxFrames !== null) {
    const top = p.maxFrames ?? Number.MAX_SAFE_INTEGER
    if (!(isInt(p.defaultMaxFrames) && p.defaultMaxFrames >= p.minFrames && p.defaultMaxFrames <= top)) {
      return bad('defaultMaxFrames', 'must be null or an integer from minFrames to maxFrames')
    }
    if (!onRule(p.defaultMaxFrames)) return bad('defaultMaxFrames', 'must be a valid frame count of frameRule')
  }
  if (!(isInt(p.minCutFrames) && p.minCutFrames >= 0)) return bad('minCutFrames', 'must be an integer >= 0')
  if (!(isInt(p.sizeMultiple) && p.sizeMultiple >= 2 && p.sizeMultiple % 2 === 0)) {
    return bad('sizeMultiple', 'must be an even integer >= 2')
  }
  const side = p.defaultShortSide
  if (!(isInt(side) && side % 2 === 0 && side >= 256 && side <= 2160 && side % p.sizeMultiple === 0)) {
    return bad('defaultShortSide', 'must be an even integer from 256 to 2160 and a multiple of sizeMultiple')
  }
  if (p.maxRefs !== null && !(isInt(p.maxRefs) && p.maxRefs >= 1 && p.maxRefs <= 99)) {
    return bad('maxRefs', 'must be null or an integer from 1 to 99')
  }
  if (typeof p.refSyntax !== 'string' || !p.refSyntax.includes('{n}')) return bad('refSyntax', 'must contain {n}')
  if (!PROMPT_STYLES.includes(p.promptStyle)) return bad('promptStyle', `must be one of ${PROMPT_STYLES.join(', ')}`)
  if (p.promptMaxWords !== null && !(isInt(p.promptMaxWords) && p.promptMaxWords >= 1)) {
    return bad('promptMaxWords', 'must be null or an integer >= 1')
  }
  if (!FIGURE_MODES.includes(p.figures)) return bad('figures', `must be one of ${FIGURE_MODES.join(', ')}`)
  if (!PLATE_FRAMES.includes(p.plateFrames)) return bad('plateFrames', `must be one of ${PLATE_FRAMES.join(', ')}`)
  return null
}

/**
 * Merge a profile override (one entry of `.topview-3d/profiles.json` or `--profile-file`) over a built-in profile.
 * Refuses `id`, `neutral`, unknown keys and any merged value that breaks the profile rules; `overridden` lists changed
 * keys.
 */
export function mergeProfile(
  base: RenderProfile,
  override: unknown,
): { ok: true; profile: RenderProfile; overridden: string[] } | MergeRefusal {
  const refuse = (field: string, value: unknown, reason: string): MergeRefusal => ({
    ok: false,
    code: 'EXPORT_PROFILE_INVALID',
    message: `invalid ${base.id} profile override: ${field} ${reason}`,
    details: { field, value, reason },
  })
  if (!isPlainObject(override)) return refuse('profile', override, 'must be a JSON object of profile fields')
  for (const key of Object.keys(override)) {
    if (key === 'id' || key === 'neutral') return refuse(key, override[key], 'cannot be overridden')
    if (!(OVERRIDE_KEYS as string[]).includes(key)) return refuse(key, override[key], 'is not a profile field')
  }
  const merged = { ...base, ...override } as RenderProfile
  if (isPlainObject(merged.frameRule)) merged.frameRule = { ...merged.frameRule }
  const problem = checkProfile(merged)
  if (problem) return refuse(problem.field, (merged as unknown as Record<string, unknown>)[problem.field], problem.reason)
  const overridden = Object.keys(override).filter((k) => !sameValue(override[k], base[k as keyof RenderProfile]))
  return { ok: true, profile: merged, overridden }
}

function sameValue(a: unknown, b: unknown): boolean {
  if (isPlainObject(a) && isPlainObject(b)) return a.step === b.step && a.offset === b.offset
  return a === b
}
