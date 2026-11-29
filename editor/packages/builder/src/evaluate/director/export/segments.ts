// Topview Director: segment planner for renderer export (H3-01, D-02..D-04). Segments start and end on cut
// boundaries, one cut each; a cut shorter than the profile's minCutFrames merges with a neighbour inside the
// maximum. A segment keeps K frames and renders R = validFrames(K) (past-end frames are trimmed, D-03).
// A cut longer than the maximum refuses the whole plan; nothing is ever split (D-04). Pure.
// - group 'scene' (D-19, 04-23): the whole cut sequence is one segment with all its hard cuts (K = sum of the cuts,
//   R = validFrames(K)); no merge pass and no SEGMENT_SHORT. Longer than the maximum refuses EXPORT_SCENE_TOO_LONG
//   (raise --max up to the profile limit, or group cuts); nothing is split. Default 'cuts' = one cut per segment.
import { resolveMaxFrames, validFrames, type RenderProfile } from './profiles'

/** One cut in cut order; frames = its kept length K. */
export interface CutSpan {
  cutId: string
  frames: number
}

export interface PlannedSegment {
  index: number
  cutIds: string[]
  keptFrames: number
  renderedFrames: number
  padFrames: number
}

export interface SegmentWarning {
  code: 'SEGMENT_SHORT'
  segmentIndex: number
  cutIds: string[]
  frames: number
}

export type SegmentGroup = 'cuts' | 'scene'
export const SEGMENT_GROUPS: readonly SegmentGroup[] = ['cuts', 'scene']

export type SegmentRefusalCode =
  | 'EXPORT_CUT_TOO_LONG'
  | 'EXPORT_SCENE_TOO_LONG'
  | 'EXPORT_FPS_UNSUPPORTED'
  | 'EXPORT_PROFILE_INVALID'

export type SegmentPlan =
  | { ok: true; maxFrames: number | null; segments: PlannedSegment[]; warnings: SegmentWarning[] }
  | { ok: false; code: SegmentRefusalCode; message: string; details: Record<string, unknown> }

function seconds(frames: number, fps: number): number {
  return Math.round((frames / fps) * 1e3) / 1e3
}

interface Group {
  cutIds: string[]
  frames: number
}

/**
 * Merge pass (D-02): the first group shorter than minCut that can merge joins the neighbour giving the shorter
 * merged length (tie -> previous), only if the merged length fits the maximum; then the scan restarts.
 */
function mergeShort(groups: Group[], minCut: number, max: number): Group[] {
  const out = groups.slice()
  for (;;) {
    let merged = false
    for (let i = 0; i < out.length && !merged; i++) {
      if (out[i].frames >= minCut) continue
      const prev = i > 0 ? out[i - 1].frames + out[i].frames : Infinity
      const next = i < out.length - 1 ? out[i].frames + out[i + 1].frames : Infinity
      const best = Math.min(prev, next)
      if (best > max) continue
      const at = prev <= next ? i - 1 : i
      out.splice(at, 2, { cutIds: [...out[at].cutIds, ...out[at + 1].cutIds], frames: best })
      merged = true
    }
    if (!merged) return out
  }
}

export function planSegments(
  cuts: CutSpan[],
  profile: RenderProfile,
  opts: { fps: number; max?: string | number; group?: SegmentGroup },
): SegmentPlan {
  const { fps } = opts
  if (profile.fps !== null && fps !== profile.fps) {
    return {
      ok: false,
      code: 'EXPORT_FPS_UNSUPPORTED',
      message: `the scene runs at ${fps} fps; the ${profile.id} profile renders only ${profile.fps} fps`,
      details: { sceneFps: fps, profileFps: profile.fps },
    }
  }
  const resolved = resolveMaxFrames(profile, opts.max, fps)
  if (!resolved.ok) return resolved
  const max = resolved.maxFrames
  const rendered = (kept: number): number => validFrames(Math.max(kept, profile.minFrames), profile.frameRule)

  if (opts.group === 'scene') {
    const frames = cuts.reduce((sum, c) => sum + c.frames, 0)
    const cutIds = cuts.map((c) => c.cutId)
    if (max !== null && frames > max) {
      const limit = profile.maxFrames
      const fix =
        limit !== null && frames > limit
          ? `it is longer than the profile limit of ${limit} frames (${seconds(limit, fps)} s); use \`--group cuts\``
          : `raise \`--max\` up to ${limit === null ? 'the length of the scene' : `the profile limit of ${limit} frames (${seconds(limit, fps)} s)`} ` +
            'or use `--group cuts`'
      return {
        ok: false,
        code: 'EXPORT_SCENE_TOO_LONG',
        message:
          `the cut sequence is ${frames} frames (${seconds(frames, fps)} s), longer than the segment maximum of ${max} ` +
          `frames (${seconds(max, fps)} s), so \`--group scene\` cannot put it in one segment; ${fix}. Export never splits.`,
        details: {
          frames,
          seconds: seconds(frames, fps),
          maxFrames: max,
          maxSeconds: seconds(max, fps),
          profileLimitFrames: limit,
          profileLimitSeconds: limit === null ? null : seconds(limit, fps),
          cutIds,
        },
      }
    }
    const renderedFrames = rendered(frames)
    return {
      ok: true,
      maxFrames: max,
      segments: [{ index: 1, cutIds, keptFrames: frames, renderedFrames, padFrames: renderedFrames - frames }],
      warnings: [],
    }
  }

  if (max !== null) {
    const tooLong = cuts.filter((c) => c.frames > max)
    if (tooLong.length > 0) {
      const [first, ...rest] = tooLong
      const limit = profile.maxFrames
      const raise =
        limit === null
          ? 'raise `--max`'
          : `raise \`--max\` up to the profile limit of ${limit} frames (${seconds(limit, fps)} s)`
      return {
        ok: false,
        code: 'EXPORT_CUT_TOO_LONG',
        message:
          `cut ${first.cutId} is ${first.frames} frames (${seconds(first.frames, fps)} s), longer than the segment ` +
          `maximum of ${max} frames (${seconds(max, fps)} s); split it in the cut list (\`director cut\`) or ${raise}. ` +
          'Export never splits a cut.',
        details: {
          cutId: first.cutId,
          frames: first.frames,
          seconds: seconds(first.frames, fps),
          maxFrames: max,
          maxSeconds: seconds(max, fps),
          profileLimitFrames: limit,
          profileLimitSeconds: limit === null ? null : seconds(limit, fps),
          others: rest.map((c) => ({ cutId: c.cutId, frames: c.frames })),
        },
      }
    }
  }

  const groups = mergeShort(
    cuts.map((c) => ({ cutIds: [c.cutId], frames: c.frames })),
    profile.minCutFrames,
    max ?? Infinity,
  )
  const segments: PlannedSegment[] = groups.map((g, i) => {
    const renderedFrames = rendered(g.frames)
    return {
      index: i + 1,
      cutIds: g.cutIds,
      keptFrames: g.frames,
      renderedFrames,
      padFrames: renderedFrames - g.frames,
    }
  })
  const warnings: SegmentWarning[] = segments
    .filter((s) => s.keptFrames < profile.minCutFrames)
    .map((s) => ({ code: 'SEGMENT_SHORT', segmentIndex: s.index, cutIds: s.cutIds, frames: s.keptFrames }))
  return { ok: true, maxFrames: max, segments, warnings }
}
