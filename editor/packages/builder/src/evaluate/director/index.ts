// Topview Director: public barrel for the director pure layer (re-exported by evaluate/index.ts).
export {
  WAYPOINT_EASE_SECONDS,
  WAYPOINT_TURN_SECONDS,
  buildWaypointPlan,
  waypointPlanFor,
  sampleWaypointPlan,
  yawOf,
} from './waypointPath'
export type { WaypointKnot, WaypointLeg, WaypointPlan, WaypointPhase, WaypointSample } from './waypointPath'
export { evaluateWaypointPaths } from './evaluateWaypointPaths'
export { lerpYaw, normalizeYaw, facingYawAt } from './facing'
export type { DirectorIssue, DirectorIssueCode, DirectorIssueSeverity } from './issues'
export { validateScriptClips } from './script'
export { pruneDirectorReferences } from './references'
export { validateWaypointPaths, WAYPOINT_SPEED_RATIO_WARN } from './waypointValidate'
export { parseInstant, parseDuration, parseRange, timeOut, rangeOut } from './time'
export type { TimeInput, TimeValue, TimeParse, RangeParse } from './time'
export { findNode, refLabel } from './nodes'
export type { NodeRef, NodeCandidate, NodeLookup } from './nodes'
export {
  SHOT_SIZES,
  SHOT_MOVES,
  SHOT_ANGLES,
  DIRECTOR_CUTS_SEQUENCE_ID,
  activeCutSequence,
  validateShotNote,
  validateMoveSpec,
  MOVE_FIELD_KINDS,
  moveValueError,
  validateDirectorCuts,
  overwriteCutRange,
  removeCut,
  nextCutId,
} from './cuts'
export type { ShotSize, ShotMove, ShotAngle, ShotNote, DirectorTag, DirectorCut } from './cuts'
export { validateDirectorStructure, issueKey, newStructuralErrors } from './structure'
export {
  CHARACTER_RADIUS,
  CHARACTER_HEIGHT,
  forwardOf,
  rightOf,
  nodeFootprints,
  footprintExit,
  pointInFootprint,
  cameraView,
  inFrame,
  projectToView,
  rayHitsFootprint,
  rayHitsCylinder,
} from './geometry'
export type { XZ, Footprint, NodeBounds, CameraView } from './geometry'
export { createTargetContext, resolveTarget, resolveFacing } from './targets'
export type {
  Relation,
  FrontAxis,
  TargetSpec,
  ResolvedTarget,
  TargetError,
  TargetResult,
  TargetPose,
  TargetContext,
  FacingSpec,
  FacingResult,
} from './targets'
export {
  DEFAULT_WALK_SPEED,
  applyDirectorEdits,
  compilePath,
  compileLine,
  compileCuts,
  compileFrame,
  resolveMoveSpec,
} from './edits'
export type {
  WaypointSpec,
  PathSpec,
  LineSpec,
  CutSpec,
  DirectorEdit,
  DirectorEditErrorCode,
  EditFailure,
  ResolvedWaypoint,
  ResolvedItem,
  EditWarning,
  EditSuccess,
  EditResult,
  DeletedRef,
  EditOptions,
  MoveSpecInput,
  FrameSpec,
  CameraResolved,
} from './edits'
export { applySceneScript, ownedHash, stableStringify } from './sceneScript'
export type { SceneScript, SceneScriptOptions, SceneScriptResult, SceneScriptWarning, SkippedItem } from './sceneScript'
export * from './colors'
export * from './lint'
export * from './camera'
export * from './export'
