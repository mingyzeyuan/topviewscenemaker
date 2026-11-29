// Topview Director: report-only issues shared by script and waypoint validators (Studio, Node, `director lint`).

export type DirectorIssueSeverity = 'error' | 'warning'

export type DirectorIssueCode =
  | 'SCRIPT_LANE_OVERLAP'
  | 'SCRIPT_RANGE_INVALID'
  | 'SCRIPT_TARGET_MISSING'
  | 'SCRIPT_TARGET_NOT_CHARACTER'
  | 'SCRIPT_ADDRESSEE_MISSING'
  | 'SCRIPT_ADDRESSEE_ON_ACTION'
  | 'SCRIPT_TEXT_EMPTY'
  | 'PATH_TARGET_MISSING'
  | 'PATH_TARGET_NOT_CHARACTER'
  | 'PATH_DUPLICATE_FOR_CHARACTER'
  | 'PATH_EMPTY'
  | 'PATH_RANGE_MISMATCH'
  | 'WAYPOINT_FRAMES_NOT_INCREASING'
  | 'WAYPOINT_FACING_TARGET_MISSING'
  | 'WAYPOINT_ZERO_LENGTH_LEG'
  | 'PATH_CHARACTER_OFF_GROUND'
  | 'PATH_LEG_SPEED_RATIO'
  | 'WAYPOINT_FACING_ON_PASS_THROUGH'
  // Phase 3 (director CLI): cut list, out-of-range, speed and lint-over-time codes.
  | 'CUT_GAP'
  | 'CUT_OVERLAP'
  | 'CUT_CAMERA_MISSING'
  | 'CUT_OUT_OF_RANGE'
  | 'CUT_RANGE_INVALID'
  | 'CUT_DUPLICATE_ID'
  | 'CUT_SHOT_INVALID'
  | 'CUTS_DO_NOT_COVER_TIMELINE'
  | 'SCRIPT_OUT_OF_RANGE'
  | 'PATH_OUT_OF_RANGE'
  | 'PATH_LEG_SPEED_FAST'
  | 'PATH_LEG_SPEED_IMPLAUSIBLE'
  | 'PATH_THROUGH_OBSTACLE'
  | 'CHARACTER_COLLISION'
  | 'SPEAKER_NOT_VISIBLE'
  | 'SPEAKER_OCCLUDED'
  | 'AXIS_CROSSED'
  | 'TARGET_RESOLVED_BEFORE_ITS_PATH'
  // Phase 3.1 (camera moves + framing): camera lint warnings.
  | 'CAMERA_SUBJECT_LOST'
  | 'CAMERA_FRAMING_DRIFT'
  | 'CAMERA_PATH_THROUGH_OBSTACLE'
  | 'CAMERA_INSIDE_OBSTACLE'
  | 'CAMERA_SUBJECT_BLOCKED'
  | 'CAMERA_MOVE_OUT_OF_SYNC'
  | 'CAMERA_MOVE_SUBJECT_MISSING'
  | 'CAMERA_MOVE_OVERRIDDEN'
  | 'CAMERA_KEYFRAMES_SUSPENDED'
  | 'CAMERA_MOVE_OVERLAP'
  // Phase 5 (Studio UI): identity colours (D-09).
  | 'CHARACTER_COLORS_CLOSE'

export interface DirectorIssue {
  code: DirectorIssueCode
  severity: DirectorIssueSeverity
  clipId: string
  nodeId?: string
  otherClipId?: string
  waypointId?: string
  ratio?: number
  detail?: string
  /** Phase 3: editorial sequence of a cut issue. */
  sequenceId?: string
  /** Phase 3: second node involved (collision, axis). */
  otherNodeId?: string
  /** Phase 3: closed frame range the issue covers (e.g. a cut gap). */
  frameStart?: number
  frameEnd?: number
  /** Phase 3: measured value (e.g. leg speed in m/s). */
  value?: number
  /** Phase 3: human-readable explanation and fix hint for agents. */
  message?: string
  hint?: string
}
