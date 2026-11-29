// Topview Director: bake per-frame camera samples into an upstream CameraMotionClip (CAM-01, D-08). The clip
// spans the cut's closed frame range with one linear key per frame on 7 curves (position xyz, lookAt xyz, fov);
// CameraRig maps frame -> ms by proportion, so the key at k / fps * 1000 ms plays back exactly on frame s + k.
// Deterministic: ids derive from the cut id, values are rounded, no clock or random ids, no procedural payload.
// The `director-<move>` preset id keeps Studio from offering its own re-bake of the clip.
import type { BakedCurve, CameraMotionClip, Vec3 } from '../../../contract/types'
import type { DirectorCut, ShotMove } from '../cuts'
import { ownedHash } from '../sceneScript'

export interface CamSample {
  position: Vec3
  lookAt: Vec3
  /** vertical, degrees */
  fov: number
}

export interface MoveTag {
  cutId: string
  sequenceId: string
  move: ShotMove
  subject?: string
  scriptId?: string
  /** ownedHash of everything the move was compiled from */
  inputs: string
}

export const MOVE_CLIP_SUFFIX = '__move'
const PRESET_PREFIX = 'director-'

export type DirectorMoveClip = CameraMotionClip & { director: MoveTag & { written: string } }

export function moveClipId(cutId: string): string {
  return `${cutId}${MOVE_CLIP_SUFFIX}`
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A clip compiled from a cut move: it carries director.cutId and a director-* preset id. */
export function isDirectorMoveClip(clip: unknown): clip is DirectorMoveClip {
  if (!isObj(clip) || !isObj(clip.director) || !isObj(clip.motion)) return false
  const presetId = clip.motion.presetId
  return typeof clip.director.cutId === 'string' && typeof presetId === 'string' && presetId.startsWith(PRESET_PREFIX)
}

/** Round to 1/p and fold -0 into 0 (stable JSON). */
function r(v: number, p = 1e5): number {
  const x = Math.round(v * p) / p
  return x === 0 ? 0 : x
}

const CURVES: { suffix: string; group: BakedCurve['group']; dataPath: string; index: number; pick: (c: CamSample) => number }[] = [
  { suffix: 'px', group: 'position', dataPath: 'camera.position', index: 0, pick: (c) => c.position.x },
  { suffix: 'py', group: 'position', dataPath: 'camera.position', index: 1, pick: (c) => c.position.y },
  { suffix: 'pz', group: 'position', dataPath: 'camera.position', index: 2, pick: (c) => c.position.z },
  { suffix: 'lx', group: 'lookAt', dataPath: 'camera.lookAt', index: 0, pick: (c) => c.lookAt.x },
  { suffix: 'ly', group: 'lookAt', dataPath: 'camera.lookAt', index: 1, pick: (c) => c.lookAt.y },
  { suffix: 'lz', group: 'lookAt', dataPath: 'camera.lookAt', index: 2, pick: (c) => c.lookAt.z },
  { suffix: 'fov', group: 'lens', dataPath: 'camera.lens.fov', index: 0, pick: (c) => c.fov },
]

/** `samples[k]` is the pose on frame cut.sourceFrameStart + k (one per frame of the closed range). */
export function bakeMoveClip(cut: DirectorCut, cameraId: string, samples: CamSample[], fps: number, tag: MoveTag): DirectorMoveClip {
  const s = cut.sourceFrameStart
  const e = cut.sourceFrameEnd
  const n = e - s
  const durationMs = r((n / fps) * 1000, 1e3)
  const id = moveClipId(cut.id)
  const curves: BakedCurve[] = CURVES.map((c) => ({
    id: `${id}:${c.suffix}`,
    group: c.group,
    dataPath: c.dataPath,
    arrayIndex: c.index,
    extrapolation: 'constant',
    keyframes: samples.map((sample, k) => ({
      id: `${c.suffix}${k}`,
      time: r((k / fps) * 1000, 1e3),
      value: r(c.pick(sample)),
      interpolation: 'linear' as const,
    })),
  }))
  const metadata: Record<string, string> = { cameraNodeId: cameraId }
  if (tag.subject !== undefined) metadata.targetNodeId = tag.subject
  const director: MoveTag = { cutId: tag.cutId, sequenceId: tag.sequenceId, move: tag.move, inputs: tag.inputs }
  if (tag.subject !== undefined) director.subject = tag.subject
  if (tag.scriptId !== undefined) director.scriptId = tag.scriptId
  const clip = {
    id,
    target: { type: 'node', nodeId: cameraId },
    focusTarget: { type: 'center' },
    frameStart: s,
    frameEnd: e,
    trimStartMs: 0,
    trimEndMs: durationMs,
    playback: { version: 1, speed: 1, loop: false, loopMode: 'ping-pong', baseDurationFrames: n },
    motion: {
      id,
      version: 1,
      presetId: `${PRESET_PREFIX}${tag.move}`,
      label: tag.move,
      timeUnit: 'millisecond',
      durationMs,
      metadata,
      curves,
    },
    director,
  }
  return { ...clip, director: { ...director, written: ownedHash(clip) } }
}

// D-18 (05-25): after a moving cut the camera holds the move's end pose. The hold is a derived constant clip
// `<cutId>__hold` the move sync writes; it has no cutId in its tag, so isDirectorMoveClip stays false for it.
export const HOLD_CLIP_SUFFIX = '__hold'
const HOLD_PRESET = `${PRESET_PREFIX}hold`

export type DirectorHoldClip = CameraMotionClip & { director: { holdOf: string } }

export function holdClipId(cutId: string): string {
  return `${cutId}${HOLD_CLIP_SUFFIX}`
}

/** A derived hold clip: director.holdOf names its move clip and the preset id is `director-hold`. */
export function isDirectorHoldClip(clip: unknown): clip is DirectorHoldClip {
  if (!isObj(clip) || !isObj(clip.director) || !isObj(clip.motion)) return false
  return typeof clip.director.holdOf === 'string' && clip.motion.presetId === HOLD_PRESET
}

/** A constant clip on `cameraId` over the closed range [start, end] at `pose`: the 7 move curves, two keys each. */
export function bakeHoldClip(moveClipId: string, cutId: string, cameraId: string, start: number, end: number, pose: CamSample, fps: number): DirectorHoldClip {
  const n = end - start
  const durationMs = r((n / fps) * 1000, 1e3)
  const id = holdClipId(cutId)
  const curves: BakedCurve[] = CURVES.map((c) => ({
    id: `${id}:${c.suffix}`,
    group: c.group,
    dataPath: c.dataPath,
    arrayIndex: c.index,
    extrapolation: 'constant',
    keyframes: [0, durationMs].map((time, k) => ({ id: `${c.suffix}${k}`, time, value: r(c.pick(pose)), interpolation: 'linear' as const })),
  }))
  return {
    id,
    target: { type: 'node', nodeId: cameraId },
    focusTarget: { type: 'center' },
    frameStart: start,
    frameEnd: end,
    trimStartMs: 0,
    trimEndMs: durationMs,
    playback: { version: 1, speed: 1, loop: false, loopMode: 'ping-pong', baseDurationFrames: n },
    motion: {
      id,
      version: 1,
      presetId: HOLD_PRESET,
      label: 'hold',
      timeUnit: 'millisecond',
      durationMs,
      metadata: { cameraNodeId: cameraId },
      curves,
    },
    director: { holdOf: moveClipId },
  }
}
