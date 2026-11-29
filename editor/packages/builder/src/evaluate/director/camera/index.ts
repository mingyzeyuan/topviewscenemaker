// Topview Director: barrel for director camera framing and moves (re-exported by evaluate/director/index.ts).
export {
  BUILTIN_CHARACTER_HEIGHTS,
  DEFAULT_CHARACTER_HEIGHT,
  BODY_FRACTIONS,
  characterHeight,
  landmarkPoint,
  createSubjectSampler,
} from './body'
export type { BodyLandmark, HeightSource, SubjectPose, SubjectSampler } from './body'
export {
  CAMERA_SIDES,
  SIDE_AZIMUTH_DEG,
  SHOT_FRAMING,
  DEFAULT_TILT_DEG,
  THIRDS_NDC,
  OTS_OFFSET,
  frameFraction,
  cameraRotationFor,
  solveFraming,
  placementWarnings,
  framingRecordOf,
} from './framing'
export type {
  CameraSide,
  FramingInput,
  FramingWarningCode,
  FramingWarning,
  FramingSolution,
  FramingResult,
  FramingRecord,
} from './framing'
export { MOVE_EASE_SECONDS, DEFAULT_LAG_SECONDS, easeTrapezoid, dampStep, dampSeries } from './ease'
export { MOVE_CLIP_SUFFIX, moveClipId, isDirectorMoveClip, bakeMoveClip, HOLD_CLIP_SUFFIX, holdClipId, isDirectorHoldClip, bakeHoldClip } from './bake'
export type { CamSample, MoveTag, DirectorMoveClip, DirectorHoldClip } from './bake'
export { MOVE_DEFAULTS, cutMoveSubject, compileCutMove } from './moves'
export type { MoveSide, MoveSpec, MoveWarningCode, MoveWarning, CompiledMove, MoveResult } from './moves'
export { syncCameraMoves, moveSyncStatus } from './sync'
export type { MoveReport, MoveSkip, SyncResult, SyncOptions, SyncProblem } from './sync'
export { cameraSummaries, cutMoveSummaries } from './summary'
export type { CameraSummary, CutMoveSummary, CutMoveStatus, MovePose } from './summary'
