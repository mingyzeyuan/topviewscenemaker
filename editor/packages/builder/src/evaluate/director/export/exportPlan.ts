// Topview Director: the whole export plan in one deterministic pure function (EXP-04, H3-01, H3-02, D-01..D-05,
// D-10). Shot list + segments + references + prompts + the video job for the headless renderer (04-04), as plain
// JSON; the browser (Phase 5 dialog) and Node (`director` command 'export-plan') share it, Python only writes files.
// - Options: profileOverride merges first (mergeProfile); every later step uses the effective profile. Bad options
//   refuse with EXPORT_PROFILE_INVALID; shot-list, planner and reference refusals pass through with their codes.
// - Segment clip (D-03): the segment's source frames, each through its cut's camera, then pad frames continuing the
//   real timeline (lastEnd + 1 ...) through the last cut's camera held at lastEnd. Pad frames past the timeline end
//   are counted (SEGMENT_PAD_PAST_SCENE_END).
// - Explicit frame lists everywhere (Phase 3.1 carry-over: never defaultVideoExportEndFrame).
// - Figures (D-13): options.figures beats the profile's; proxy plans warn PROXY_FIGURE_POSE for non-standing poses.
// - Props (10-02, D-08): options.props 'textured' (default for every profile) or 'clay'; on the plan and videoJob.
// - Setting (D-16): content.director.setting.text goes into every prompt once; plan.setting = {text, words} or null.
// - Plates (D-15, 04-17): options.plates beats the profile's plateFrames; plan.plates = {rule, items, anchor} and
//   videoJob.stills (one still per plate at the segment size, characters hidden; rendered by 04-21). Rule 'none' adds
//   no stills. Plates without setting text warn PLATE_SETTING_EMPTY.
// - Group (D-19, 04-23): options.group 'cuts' (default) or 'scene' (the whole cut sequence in one segment; segments.ts);
//   plan.group records it. Plate rule 'anchor' (D-20): every segment's pictures are its scene refs, the anchor plate,
//   then characters/props; its prompt describes the plate as the setting.
// - Neutral (D-23, 04-25): the default profile is generic (neutral). A neutral plan has segments null, prompt null,
//   shots without prompt text, references without a bundle number, and a video job of the bundle clip, the cut
//   sheets and the plate stills only; options only a model profile uses (max, group scene, lang, promptStyle) are
//   ignored with one EXPORT_OPTIONS_IGNORED warning. plan.scene = buildSceneData (sceneData.ts) for every profile.
// - Job types are re-declared here (evaluate/ never imports headless/); the test keeps them assignable both ways.
import { FALLBACK_ASPECT_RATIO, isAutoAspectRatio, normalizeAspectRatio, parseAspectRatio } from '../../../contract/aspectRatio'
import { cameraAspectSetting } from '../../../contract/cameraAspect'
import type { DirectorDocument } from '../../../contract/types'
import { formatPromptRange, formatPromptSeconds } from '../../frameRange'
import { FIGURE_MODES, figureWarnings } from './figures'
import type { FigureMode } from './figures'
import { PLATE_RULES, planPlates } from './plates'
import type { PlatePlan, PlateRule } from './plates'
import { RENDER_PROFILES, exportSize, mergeProfile } from './profiles'
import type { FrameRule, PromptStyle, RenderProfile } from './profiles'
import { compileSegmentPrompt, compileSequencePrompt, nodeNamesOf } from './prompt'
import type { PromptLang } from './prompt'
import { countWords } from './promptText'
import { numberBundleReferences, referenceBindings, segmentPictures } from './references'
import type { ReferenceBinding, SegmentPicture } from './references'
import { SEGMENT_GROUPS, planSegments } from './segments'
import type { SegmentGroup } from './segments'
import { buildSceneData } from './sceneData'
import type { SceneData } from './sceneData'
import { compileShotList } from './shotList'
import type { Shot } from './shotList'

/** How props and primitives are drawn in the export media (D-08). */
export type PropMode = 'textured' | 'clay'
export const PROP_MODES: readonly PropMode[] = ['textured', 'clay']

export interface ExportOptions {
  /** Default generic (neutral, D-23); h3 adds segments, prompts and <Picture N>. */
  profile?: 'h3' | 'generic'
  max?: string | number
  shortSide?: number
  lang?: PromptLang
  promptStyle?: PromptStyle
  /** Character drawing in every clip and sheet; default the profile's (proxy for both). */
  figures?: FigureMode
  /** Prop and primitive drawing in the video and plates (D-08); default textured for every profile. */
  props?: PropMode
  /** Environment plate frames (D-15); default the profile's plateFrames (auto for both). */
  plates?: PlateRule
  /** Segment grouping (D-19): 'cuts' (default, D-02) or 'scene' (every cut in one segment). */
  group?: SegmentGroup
  /** Fields for the selected profile only (Python merges project profiles.json and --profile-file); see mergeProfile. */
  profileOverride?: unknown
}

/** Same shape as headless/directorVideo.ts DirectorVideoFrame. */
export interface ExportVideoFrame {
  frame: number
  cameraNodeId: string
  holdCameraAt?: number
}

export interface ExportVideoTile {
  index: number
  file: string
  label: string
}

export interface ExportVideoClip {
  file: string
  width: number
  height: number
  fps: number
  bitrate: number
  keyFrameIntervalSeconds: number
  frames: ExportVideoFrame[]
  tiles: ExportVideoTile[]
}

export interface ExportVideoSheet {
  file: string
  title: string
  tiles: string[]
}

/** One grey plate (04-17): the empty set from a camera at a frame, rendered by 04-21 renderStills. */
export interface ExportVideoStill {
  /** 'plates/<plateId>.png' */
  file: string
  frame: number
  cameraNodeId: string
  hideCharacters: true
  width: number
  height: number
}

export interface ExportVideoJob {
  /** Missing = 'mannequin' (jobs written before 04-14). */
  figures?: FigureMode
  /** Missing = 'textured' (jobs written before 10-02). */
  props?: PropMode
  clips: ExportVideoClip[]
  sheets: ExportVideoSheet[]
  /** Plate stills; absent when the export has no plates (rule 'none'). */
  stills?: ExportVideoStill[]
}

export interface ExportSegment {
  index: number
  /** 'segments/01' */
  dir: string
  cutIds: string[]
  source: { frameStart: number; frameEnd: number }
  edit: { frameStart: number; frameEnd: number; range: string }
  keptFrames: number
  renderedFrames: number
  padFrames: number
  padCamera: 'hold'
  padPastSceneEnd: number
  pictures: SegmentPicture[]
  prompt: { text: string; words: number; style: PromptStyle }
}

/** Effective (merged) profile values; maxFrames is the segment maximum of this export, profileLimitFrames the limit. */
export interface ExportProfile {
  id: RenderProfile['id']
  neutral: boolean
  fps: number | null
  frameRule: FrameRule | null
  minFrames: number
  maxFrames: number | null
  profileLimitFrames: number | null
  minCutFrames: number
  sizeMultiple: number
  shortSide: number
  maxRefs: number | null
  /** null for a neutral profile (no picture numbering) */
  refSyntax: string | null
  /** null for a neutral profile (no prompt) */
  promptStyle: PromptStyle | null
  promptMaxWords: number | null
  width: number
  height: number
  overridden: string[]
}

export interface ExportWarning {
  code: string
  [k: string]: unknown
}

export interface ExportPlan {
  ok: true
  version: 1
  fps: number
  aspectRatio: string
  language: PromptLang
  figures: FigureMode
  props: PropMode
  /** scene setting text (D-16) as stored, or null */
  setting: { text: string; words: number } | null
  /** environment plates (D-15): the rule used, the planned plates and the anchor plate id */
  plates: { rule: PlateRule; items: PlatePlan[]; anchor: string | null }
  /** segment grouping (D-19): 'cuts' or 'scene' */
  group: SegmentGroup
  profile: ExportProfile
  sequence: { id: string; name: string | null; frames: number; seconds: number }
  sizes: { whitebox: { width: number; height: number }; segment: { width: number; height: number } }
  /** bundle-numbered (n) for a model profile; neutral: the bindings in the same order without n */
  references: (ReferenceBinding & { n?: number })[]
  /** prompt: the per-shot text, model profiles only */
  shots: (Shot & { prompt?: string })[]
  /** null for a neutral profile */
  prompt: { text: string; words: number } | null
  /** null for a neutral profile (no model segments) */
  segments: ExportSegment[] | null
  /** neutral scene data (scene.json, D-23), every profile */
  scene: SceneData
  warnings: ExportWarning[]
  videoJob: ExportVideoJob
}

export interface ExportRefusal {
  ok: false
  code: string
  message: string
  details: Record<string, unknown>
}

const PROMPT_STYLES: readonly PromptStyle[] = ['ranges', 'h3-shots']
const LANGS: readonly PromptLang[] = ['en', 'zh']
/** Encoder size limit of the headless renderer (04-04 validateVideoJob). */
const MAX_CLIP_SIDE = 4096
const BASE_BITRATE = 8_000_000
const BASE_PIXELS = 1366 * 768

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const round3 = (x: number): number => Math.round(x * 1e3) / 1e3

function invalid(field: string, value: unknown, reason: string): ExportRefusal {
  return {
    ok: false,
    code: 'EXPORT_PROFILE_INVALID',
    message: `invalid export option ${field}: ${reason}`,
    details: { field, value, reason },
  }
}

function bitrateOf(width: number, height: number): number {
  return Math.round((BASE_BITRATE * width * height) / BASE_PIXELS)
}

/** directorReview's file-safe stem rule; clashes (case-insensitive, as the job validator compares) get the index. */
function cutStems(shots: Shot[]): string[] {
  const used = new Set<string>()
  return shots.map((shot, i) => {
    let stem = `cut-${shot.cutId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100)}`
    if (used.has(stem.toLowerCase())) stem = `${stem}-${i}`
    used.add(stem.toLowerCase())
    return stem
  })
}

const uniq = (xs: number[]): number[] => [...new Set(xs)]

/** content.director.setting.text (trimmed), or null when absent or blank. */
function settingText(doc: DirectorDocument): string | null {
  const director = (doc.content as { director?: unknown }).director
  const setting = isObj(director) ? director.setting : undefined
  const text = isObj(setting) && typeof setting.text === 'string' ? setting.text.trim() : ''
  return text || null
}

export function buildExportPlan(doc: DirectorDocument, fcurves: unknown, options?: ExportOptions): ExportPlan | ExportRefusal {
  // ---- options -> effective profile
  const opts: unknown = options ?? {}
  if (!isObj(opts)) return invalid('options', opts, 'must be an object')
  const profileId = opts.profile ?? 'generic'
  if (profileId !== 'h3' && profileId !== 'generic') return invalid('profile', profileId, 'must be h3 or generic')
  let profile: RenderProfile = RENDER_PROFILES[profileId]
  let overridden: string[] = []
  if (opts.profileOverride !== undefined) {
    const merged = mergeProfile(profile, opts.profileOverride)
    if (!merged.ok) return merged
    profile = merged.profile
    overridden = merged.overridden
  }
  const lang = opts.lang ?? 'en'
  if (!LANGS.includes(lang as PromptLang)) return invalid('lang', lang, `must be one of ${LANGS.join(', ')}`)
  const style = opts.promptStyle ?? profile.promptStyle
  if (!PROMPT_STYLES.includes(style as PromptStyle)) return invalid('promptStyle', style, `must be one of ${PROMPT_STYLES.join(', ')}`)
  const shortSide = opts.shortSide ?? profile.defaultShortSide
  if (!(typeof shortSide === 'number' && Number.isInteger(shortSide) && shortSide >= 256 && shortSide <= 2160 && shortSide % 2 === 0)) {
    return invalid('shortSide', shortSide, 'must be an even integer from 256 to 2160')
  }
  const figures = opts.figures ?? profile.figures
  if (!FIGURE_MODES.includes(figures as FigureMode)) return invalid('figures', figures, `must be one of ${FIGURE_MODES.join(', ')}`)
  const props = opts.props ?? 'textured'
  if (!PROP_MODES.includes(props as PropMode)) return invalid('props', props, `must be one of ${PROP_MODES.join(', ')}`)
  const plateRule = opts.plates ?? profile.plateFrames
  if (!PLATE_RULES.includes(plateRule as PlateRule)) return invalid('plates', plateRule, `must be one of ${PLATE_RULES.join(', ')}`)
  const group = opts.group ?? 'cuts'
  if (!SEGMENT_GROUPS.includes(group as SegmentGroup)) return invalid('group', group, `must be one of ${SEGMENT_GROUPS.join(', ')}`)
  const max = opts.max
  if (max !== undefined && typeof max !== 'string' && typeof max !== 'number') {
    return invalid('max', max, 'must be seconds ("12", "12s", 12) or frames ("288f")')
  }

  // ---- aspect and sizes
  const warnings: ExportWarning[] = []
  const projectAspect = normalizeAspectRatio(doc.content.aspectRatio)
  const auto = isAutoAspectRatio(projectAspect)
  const aspectRatio = auto ? FALLBACK_ASPECT_RATIO : projectAspect
  if (auto) warnings.push({ code: 'EXPORT_ASPECT_AUTO', aspectRatio })
  const aspect = parseAspectRatio(aspectRatio)
  const whitebox = exportSize(aspect, shortSide, 2)
  const segmentSize = exportSize(aspect, shortSide, profile.sizeMultiple)
  for (const size of [whitebox, segmentSize]) {
    if (size.width > MAX_CLIP_SIDE || size.height > MAX_CLIP_SIDE) {
      return invalid('shortSide', shortSide, `gives a ${size.width}x${size.height} clip at ${aspectRatio}; each side must be at most ${MAX_CLIP_SIDE}`)
    }
  }

  // ---- shot list, segments
  const list = compileShotList(doc, fcurves)
  if (!list.ok) return list
  const { fps, shots } = list
  const neutral = profile.neutral
  const planned = neutral
    ? null
    : planSegments(shots.map((s) => ({ cutId: s.cutId, frames: s.frames })), profile, { fps, max, group: group as SegmentGroup })
  if (planned && !planned.ok) return planned

  const nodes = new Map((doc.content.nodes ?? []).map((n) => [n.id, n]))
  const seenCameras = new Set<string>()
  for (const shot of shots) {
    if (seenCameras.has(shot.cameraNodeId)) continue
    seenCameras.add(shot.cameraNodeId)
    const camera = nodes.get(shot.cameraNodeId) as { aspectRatio?: string } | undefined
    if (!camera?.aspectRatio?.trim()) continue
    const own = cameraAspectSetting(camera, doc.content.aspectRatio)
    if (own !== projectAspect) {
      warnings.push({ code: 'EXPORT_CAMERA_ASPECT', cameraNodeId: shot.cameraNodeId, aspectRatio: own, projectAspectRatio: projectAspect })
    }
  }
  for (const w of [...list.warnings, ...(planned?.warnings ?? [])]) warnings.push({ ...w })
  if (neutral) {
    const ignored = [
      ...(max !== undefined ? ['max'] : []),
      ...(group === 'scene' ? ['group'] : []),
      ...(opts.lang !== undefined ? ['lang'] : []),
      ...(opts.promptStyle !== undefined ? ['promptStyle'] : []),
    ]
    if (ignored.length > 0) warnings.push({ code: 'EXPORT_OPTIONS_IGNORED', options: ignored, profile: profile.id })
  }
  if (figures === 'proxy') for (const w of figureWarnings(doc)) warnings.push({ ...w })
  const plates = planPlates(doc, fcurves, shots, plateRule as PlateRule)
  const setting = settingText(doc)
  if (plates.plates.length > 0 && setting === null) warnings.push({ code: 'PLATE_SETTING_EMPTY', plates: plates.plates.length })

  const shotById = new Map(shots.map((s) => [s.cutId, s]))
  const segmentOf = new Map<string, number>()
  for (const seg of planned?.segments ?? []) for (const id of seg.cutIds) segmentOf.set(id, seg.index)
  for (const shot of planned ? shots : []) {
    for (const item of shot.script) {
      if (!item.continuesIntoNext) continue
      const next = shots[shot.index]
      if (next && segmentOf.get(next.cutId) !== segmentOf.get(shot.cutId)) {
        warnings.push({ code: 'LINE_CROSSES_SEGMENT', clipId: item.id, cutId: shot.cutId, segmentIndex: segmentOf.get(shot.cutId)! })
      }
    }
  }

  // ---- references and prompts
  const bindings = referenceBindings(doc)
  const references = numberBundleReferences(bindings, shots)
  const names = nodeNamesOf(doc)
  const bundlePrompt = neutral ? null : compileSequencePrompt(shots, references, { lang: lang as PromptLang, fps, nodes: names, setting })

  const sceneEnd = doc.content.timeline.frameEnd
  const segmentFps = profile.fps ?? fps
  const segments: ExportSegment[] = []
  const segmentClips: ExportVideoClip[] = []
  const segmentSheets: ExportVideoSheet[] = []
  for (const seg of planned?.segments ?? []) {
    const segShots = seg.cutIds.map((id) => shotById.get(id)!)
    const first = segShots[0]
    const last = segShots[segShots.length - 1]
    const pics = segmentPictures(seg.index, segShots, bindings, profile, plates)
    if (!pics.ok) return pics
    for (const w of pics.warnings) warnings.push({ ...w, segmentIndex: seg.index })
    const prompt = compileSegmentPrompt(segShots, pics.pictures, bindings, {
      lang: lang as PromptLang,
      style: style as PromptStyle,
      fps,
      editStart: first.edit.frameStart,
      nodes: names,
      maxWords: profile.promptMaxWords,
      setting,
      plates: plates.byCut,
      anchor: plateRule === 'anchor',
    })
    const lastEnd = last.source.frameEnd
    const padPastSceneEnd = Math.max(0, lastEnd + seg.padFrames - Math.max(sceneEnd, lastEnd))
    if (padPastSceneEnd > 0) {
      warnings.push({ code: 'SEGMENT_PAD_PAST_SCENE_END', segmentIndex: seg.index, frames: padPastSceneEnd, sceneFrameEnd: sceneEnd })
    }
    for (const w of prompt.warnings) warnings.push({ ...w, segmentIndex: seg.index })
    const dir = `segments/${String(seg.index).padStart(2, '0')}`
    const edit = { frameStart: first.edit.frameStart, frameEnd: last.edit.frameEnd }
    segments.push({
      index: seg.index,
      dir,
      cutIds: seg.cutIds,
      source: { frameStart: first.source.frameStart, frameEnd: lastEnd },
      edit: { ...edit, range: formatPromptRange(edit, fps) },
      keptFrames: seg.keptFrames,
      renderedFrames: seg.renderedFrames,
      padFrames: seg.padFrames,
      padCamera: 'hold',
      padPastSceneEnd,
      pictures: pics.pictures,
      prompt: { text: prompt.text, words: prompt.words, style: style as PromptStyle },
    })

    const frames: ExportVideoFrame[] = segShots.flatMap((s) => framesOf(s))
    for (let j = 1; j <= seg.padFrames; j++) frames.push({ frame: lastEnd + j, cameraNodeId: last.cameraNodeId, holdCameraAt: lastEnd })
    const K = seg.keptFrames
    const R = frames.length
    const tiles = uniq([0, K - 1, R - 1]).map((index) => ({
      index,
      file: `${dir}/f${index}.png`,
      label: `f${index} · frame ${frames[index].frame}${index >= K ? ' · pad' : ''}`,
    }))
    segmentClips.push({
      file: `${dir}/whitebox.mp4`,
      ...segmentSize,
      fps: segmentFps,
      bitrate: bitrateOf(segmentSize.width, segmentSize.height),
      keyFrameIntervalSeconds: 1,
      frames,
      tiles,
    })
    segmentSheets.push({
      file: `${dir}/sheet.png`,
      title: `segment ${String(seg.index).padStart(2, '0')} · ${segments[segments.length - 1].edit.range} · kept ${K} / rendered ${R}`,
      tiles: tiles.map((t) => t.file),
    })
  }
  if (bundlePrompt) warnings.push(...bundlePrompt.warnings.map((w) => ({ ...w, scope: 'bundle' })))

  // ---- bundle clip: every cut's source frames through its camera; per cut first/middle/last tiles and a sheet
  const stems = cutStems(shots)
  const bundleFrames: ExportVideoFrame[] = []
  const bundleTiles: ExportVideoTile[] = []
  const cutSheets: ExportVideoSheet[] = []
  shots.forEach((shot, i) => {
    const offset = bundleFrames.length
    bundleFrames.push(...framesOf(shot))
    const cameraName = shot.cameraName?.trim() ? shot.cameraName : shot.cameraNodeId
    const { frameStart: s, frameEnd: e } = shot.source
    const tiles = uniq([s, Math.floor((s + e) / 2), e]).map((frame) => ({
      index: offset + frame - s,
      file: `sheets/${stems[i]}-f${frame}.png`,
      label: `${shot.cutId} · ${cameraName} · ${formatPromptSeconds((shot.edit.frameStart + frame - s) / fps)} (${frame}f)`,
    }))
    bundleTiles.push(...tiles)
    cutSheets.push({ file: `sheets/${stems[i]}.png`, title: `${shot.cutId} · ${cameraName} · ${shot.edit.range}`, tiles: tiles.map((t) => t.file) })
  })
  const bundleClip: ExportVideoClip = {
    file: 'whitebox.mp4',
    ...whitebox,
    fps,
    bitrate: bitrateOf(whitebox.width, whitebox.height),
    keyFrameIntervalSeconds: 1,
    frames: bundleFrames,
    tiles: bundleTiles,
  }

  const stills: ExportVideoStill[] = plates.plates.map((p) => ({
    file: `plates/${p.id}.png`,
    frame: p.frame,
    cameraNodeId: p.cameraNodeId,
    hideCharacters: true,
    ...segmentSize,
  }))

  return {
    ok: true,
    version: 1,
    fps,
    aspectRatio,
    language: lang as PromptLang,
    figures: figures as FigureMode,
    props: props as PropMode,
    setting: setting ? { text: setting, words: countWords(setting) } : null,
    plates: { rule: plateRule as PlateRule, items: plates.plates, anchor: plates.anchor },
    group: group as SegmentGroup,
    profile: {
      id: profile.id,
      neutral,
      fps: profile.fps,
      frameRule: profile.frameRule ? { ...profile.frameRule } : null,
      minFrames: profile.minFrames,
      maxFrames: planned ? planned.maxFrames : null,
      profileLimitFrames: profile.maxFrames,
      minCutFrames: profile.minCutFrames,
      sizeMultiple: profile.sizeMultiple,
      shortSide,
      maxRefs: profile.maxRefs,
      refSyntax: neutral ? null : profile.refSyntax,
      promptStyle: neutral ? null : profile.promptStyle,
      promptMaxWords: profile.promptMaxWords,
      ...segmentSize,
      overridden,
    },
    sequence: { id: list.sequenceId, name: list.sequenceName, frames: list.frames, seconds: round3(list.frames / fps) },
    sizes: { whitebox, segment: segmentSize },
    references: bundlePrompt ? references : references.map(({ n: _n, ...ref }) => ref),
    shots: bundlePrompt ? shots.map((shot, i) => ({ ...shot, prompt: bundlePrompt.perShot[i] })) : shots,
    prompt: bundlePrompt ? { text: bundlePrompt.text, words: bundlePrompt.words } : null,
    segments: planned ? segments : null,
    scene: buildSceneData(doc, shots, bindings, plates.plates, {
      fps,
      setting,
      sequence: { id: list.sequenceId, name: list.sequenceName },
    }),
    warnings,
    videoJob: {
      figures: figures as FigureMode,
      props: props as PropMode,
      clips: [bundleClip, ...segmentClips],
      sheets: [...cutSheets, ...segmentSheets],
      ...(stills.length > 0 ? { stills } : {}),
    },
  }
}

function framesOf(shot: Shot): ExportVideoFrame[] {
  const out: ExportVideoFrame[] = []
  for (let f = shot.source.frameStart; f <= shot.source.frameEnd; f++) out.push({ frame: f, cameraNodeId: shot.cameraNodeId })
  return out
}
