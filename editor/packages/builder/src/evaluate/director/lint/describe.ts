// Topview Director: English message + actionable fix hint for every DirectorIssueCode (AGNT-02). Messages are
// filled from the issue (ids, prompt-format time, measured value); hints name the `director` command that fixes it.
// Pure; never throws.
import { formatPromptRange, formatPromptSeconds } from '../../frameRange'
import { MOVE_CLIP_SUFFIX } from '../camera/bake'
import type { DirectorIssue, DirectorIssueCode } from '../issues'

type Text = (i: DirectorIssue, when: string) => string

const id = (v: string | undefined): string => v ?? '?'

const MOVE_INTO_TIMELINE = 'or lengthen the scene with `director timeline --duration`'

const TABLE: Record<DirectorIssueCode, { message: Text; hint: Text }> = {
  SCRIPT_LANE_OVERLAP: {
    message: (i, w) => `script segment ${i.clipId} overlaps ${id(i.otherClipId)} on the same lane of ${id(i.nodeId)}${w}`,
    hint: (i) => `move or shorten one of them: \`director line --id ${i.clipId}\` with new --start/--end, or \`director line-remove\``,
  },
  SCRIPT_RANGE_INVALID: {
    message: (i) => `script segment ${i.clipId} has an invalid frame range (whole frames, end >= start)`,
    hint: (i) => `rewrite it with \`director line --id ${i.clipId}\` and a valid --start/--end`,
  },
  SCRIPT_TARGET_MISSING: {
    message: (i) => `script segment ${i.clipId} belongs to ${id(i.nodeId)}, which does not exist`,
    hint: (i) => `rewrite it for an existing character with \`director line --id ${i.clipId} --character C\` or remove it with \`director line-remove\``,
  },
  SCRIPT_TARGET_NOT_CHARACTER: {
    message: (i) => `script segment ${i.clipId} belongs to ${id(i.nodeId)}, which is not a character`,
    hint: (i) => `rewrite it for a character with \`director line --id ${i.clipId} --character C\``,
  },
  SCRIPT_ADDRESSEE_MISSING: {
    message: (i) => `line ${i.clipId} is addressed to ${id(i.nodeId)}, which does not exist`,
    hint: (i) => `set --to to an existing character (or leave it out) with \`director line --id ${i.clipId}\``,
  },
  SCRIPT_ADDRESSEE_ON_ACTION: {
    message: (i) => `action segment ${i.clipId} has an addressee; only dialogue lines are spoken to someone`,
    hint: (i) => `rewrite it with \`director line --id ${i.clipId} --kind action\` without --to`,
  },
  SCRIPT_TEXT_EMPTY: {
    message: (i) => `script segment ${i.clipId} has no text`,
    hint: (i) => `give it --text with \`director line --id ${i.clipId}\` or remove it with \`director line-remove\``,
  },
  PATH_TARGET_MISSING: {
    message: (i) => `path ${i.clipId} moves ${id(i.nodeId)}, which does not exist`,
    hint: () => 'write the path for an existing character with `director path`, or drop it with `director path-clear`',
  },
  PATH_TARGET_NOT_CHARACTER: {
    message: (i) => `path ${i.clipId} moves ${id(i.nodeId)}, which is not a character`,
    hint: () => 'only characters walk waypoint paths; write it for a character with `director path`',
  },
  PATH_DUPLICATE_FOR_CHARACTER: {
    message: (i) => `${id(i.nodeId)} has a second path ${i.clipId} (first: ${id(i.otherClipId)})`,
    hint: () => 'keep one path per character: `director path-clear`, then one `director path` with all waypoints',
  },
  PATH_EMPTY: {
    message: (i) => `path ${i.clipId} has no waypoints`,
    hint: () => 'give it waypoints with `director path`, or drop it with `director path-clear`',
  },
  PATH_RANGE_MISMATCH: {
    message: (i) => `path ${i.clipId} does not end on its last waypoint (${id(i.detail)})`,
    hint: () => 'rewrite it with `director path` so the end frame is recomputed',
  },
  WAYPOINT_FRAMES_NOT_INCREASING: {
    message: (i) => `waypoint ${id(i.waypointId)} of path ${i.clipId} arrives too early (${id(i.detail)})`,
    hint: () => 'give each waypoint a later `at` than the previous arrival plus wait, or drop `at` and let the walk speed time it (`director path`)',
  },
  WAYPOINT_FACING_TARGET_MISSING: {
    message: (i) => `path ${i.clipId} faces ${id(i.nodeId)}, which does not exist (${i.waypointId ?? i.detail ?? 'facing'})`,
    hint: () => 'face an existing node, a yaw or a point, then rerun `director path`',
  },
  WAYPOINT_ZERO_LENGTH_LEG: {
    message: (i) => `waypoint ${id(i.waypointId)} of path ${i.clipId} is where the character already stands`,
    hint: () => 'to stand still give the previous waypoint a `wait` instead of repeating the point (`director path`)',
  },
  PATH_CHARACTER_OFF_GROUND: {
    message: (i) => `${id(i.nodeId)} walks path ${i.clipId} off the ground (${id(i.detail)})`,
    hint: () => 'put the character on the ground (`node batch`) before giving it a path',
  },
  PATH_LEG_SPEED_RATIO: {
    message: (i) => `path ${i.clipId} changes speed x${(i.ratio ?? 0).toFixed(2)} at pass-through waypoint ${id(i.waypointId)}`,
    hint: (i) => `even out the legs: move the \`at\` of ${id(i.waypointId)} or give it a \`wait\` (\`director path\`)`,
  },
  WAYPOINT_FACING_ON_PASS_THROUGH: {
    message: (i) => `waypoint ${id(i.waypointId)} of path ${i.clipId} has a facing but the character does not stop there`,
    hint: () => 'give the waypoint a `wait` so the character stops and turns, or drop the facing (`director path`)',
  },
  CUT_GAP: {
    message: (i, w) => `no cut between ${id(i.otherClipId)} and ${i.clipId}${w}`,
    hint: (i) => `start ${i.clipId} right after ${id(i.otherClipId)} ends (\`director cut --id ${i.clipId} --start S\`), or rewrite the list with \`director cuts\``,
  },
  CUT_OVERLAP: {
    message: (i, w) => `cut ${i.clipId} overlaps ${id(i.otherClipId)}${w}`,
    hint: (i) => `start ${i.clipId} after ${id(i.otherClipId)} ends (\`director cut --id ${i.clipId} --start S\`), or rewrite the list with \`director cuts\``,
  },
  CUT_CAMERA_MISSING: {
    message: (i) => `cut ${i.clipId} uses ${id(i.nodeId)}, which is missing or not a camera`,
    hint: (i) => `create the camera with \`node batch\` or switch the cut: \`director cut --id ${i.clipId} --camera CAM\``,
  },
  CUT_OUT_OF_RANGE: {
    message: (i, w) => `cut ${i.clipId} leaves the timeline${w}`,
    hint: (i) => `trim it with \`director cut --id ${i.clipId} --start S --end E\`, ${MOVE_INTO_TIMELINE}`,
  },
  CUT_RANGE_INVALID: {
    message: (i) => `cut ${i.clipId} has an invalid frame range (whole frames, end >= start)`,
    hint: (i) => `give it a valid range with \`director cut --id ${i.clipId} --start S --end E\``,
  },
  CUT_DUPLICATE_ID: {
    message: (i) => `cut id ${i.clipId} is used more than once in the cut list`,
    hint: () => 'rewrite the list with unique ids using `director cuts`',
  },
  CUT_SHOT_INVALID: {
    message: (i) => `cut ${i.clipId} has an invalid shot note`,
    hint: (i) => `set it with \`director cut --id ${i.clipId}\` and --size / --move / --angle from the allowed values`,
  },
  CUTS_DO_NOT_COVER_TIMELINE: {
    message: (i) => `the cut list does not cover the whole timeline (first or last cut: ${i.clipId})`,
    hint: (i) => `extend ${i.clipId} with \`director cut --id ${i.clipId} --start S --end E\`, or rewrite the list with \`director cuts\``,
  },
  SCRIPT_OUT_OF_RANGE: {
    message: (i, w) => `script segment ${i.clipId} leaves the timeline${w}`,
    hint: (i) => `move it inside with \`director line --id ${i.clipId} --start S --end E\`, ${MOVE_INTO_TIMELINE}`,
  },
  PATH_OUT_OF_RANGE: {
    message: (i, w) => `path ${i.clipId} runs outside the timeline${w}`,
    hint: () => `retime the waypoints with \`director path\`, ${MOVE_INTO_TIMELINE}`,
  },
  PATH_LEG_SPEED_FAST: {
    message: (i, w) => `${id(i.nodeId)} moves at ${i.value ?? '?'} m/s towards ${id(i.waypointId)} on path ${i.clipId}${w}: a quick run (over 2.5 m/s)`,
    hint: (i) => `if a walk is meant, slow the leg: give ${id(i.waypointId)} a later \`at\` (or drop \`at\` to walk at 1.4 m/s) or add a waypoint, then rerun \`director path\``,
  },
  PATH_LEG_SPEED_IMPLAUSIBLE: {
    message: (i, w) => `${id(i.nodeId)} moves at ${i.value ?? '?'} m/s towards ${id(i.waypointId)} on path ${i.clipId}${w}: faster than anyone runs (over 6 m/s), almost certainly a timing mistake`,
    hint: (i) => `slow the leg: give ${id(i.waypointId)} a later \`at\` (or drop \`at\` to walk at 1.4 m/s), then rerun \`director path\``,
  },
  PATH_THROUGH_OBSTACLE: {
    message: (i, w) => `${id(i.nodeId)} walks through ${id(i.otherNodeId)} on path ${i.clipId}${w}`,
    hint: (i) => `route around it: add a waypoint beside ${id(i.otherNodeId)} (e.g. a left/right/front target of it) with \`director path\`, or move ${id(i.otherNodeId)} with \`node batch\``,
  },
  CHARACTER_COLLISION: {
    message: (i, w) => `${id(i.nodeId)} and ${id(i.otherNodeId)} come closer than 0.5 m and bump${w}`,
    hint: () => 'shift a waypoint or its `at` (`director path`) so they pass at least 0.5 m apart; ignore it for intended contact',
  },
  SPEAKER_NOT_VISIBLE: {
    message: (i, w) => `${id(i.nodeId)} speaks line ${i.clipId} but is out of frame of cut ${id(i.detail)} most of the time${w}`,
    hint: (i) => `reaction shots of the listener are legitimate; otherwise aim the cut at the speaker or switch camera (\`director cut --id ${id(i.detail)} --camera CAM\`); a voice-over line can be marked with \`director line --offscreen\``,
  },
  SPEAKER_OCCLUDED: {
    message: (i, w) => `${id(i.nodeId)} speaks line ${i.clipId} but is hidden behind something in cut ${id(i.detail)} most of the time${w}`,
    hint: (i) => `reaction shots are legitimate; otherwise move the blocker (\`node batch\`, \`director path\`) or switch camera (\`director cut --id ${id(i.detail)} --camera CAM\`); a voice-over line can be marked with \`director line --offscreen\``,
  },
  AXIS_CROSSED: {
    message: (i, w) => `cut ${i.clipId} jumps across the 180 degree line between ${id(i.nodeId)} and ${id(i.otherNodeId)}${i.otherClipId ? ` (from cut ${i.otherClipId})` : ''}${w}`,
    hint: (i) => `keep the camera of ${i.clipId} on the same side of the line as the previous cut (\`director cut --id ${i.clipId} --camera CAM\`), or put a neutral shot (on the line or overhead) between them`,
  },
  TARGET_RESOLVED_BEFORE_ITS_PATH: {
    message: (i) => `a waypoint of path ${i.clipId} was placed relative to ${id(i.nodeId)} before ${id(i.nodeId)}'s own path was written`,
    hint: () => 'list the referenced character\'s path first in the scene script, then `director apply` again',
  },
  CAMERA_SUBJECT_LOST: {
    message: (i, w) => `${id(i.otherNodeId)} leaves the frame of camera ${id(i.nodeId)} during the move of cut ${cutOf(i)}${w}`,
    hint: (i) => `keep the subject in frame: give the cut a move that tracks it (\`director move --cut ${cutOf(i)} --move follow\` or \`--move pan\`), use a smaller move, or place the camera again with \`director frame\``,
  },
  CAMERA_FRAMING_DRIFT: {
    message: (i, w) => `${id(i.otherNodeId)} drifts off its framing in camera ${id(i.nodeId)} during the move of cut ${cutOf(i)}${w}${typeof i.value === 'number' ? ` (up to ${i.value} of the half frame width sideways)` : ''}`,
    hint: (i) => `keep the subject framed: track it (\`director move --cut ${cutOf(i)} --move follow\` or \`--move pan\`), shorten the move or add lag (\`director move --cut ${cutOf(i)} --lag S\`), or reframe with \`director frame\``,
  },
  CAMERA_PATH_THROUGH_OBSTACLE: {
    message: (i, w) => `camera ${id(i.nodeId)} passes through ${id(i.otherNodeId)} during the move of cut ${cutOf(i)}${w}`,
    hint: (i) => `move the camera clear of ${id(i.otherNodeId)}: change the move (\`director move --cut ${cutOf(i)}\` with fewer --metres, another --side or --distance), place the camera elsewhere with \`director frame\`, or move ${id(i.otherNodeId)} with \`node batch\``,
  },
  CAMERA_INSIDE_OBSTACLE: {
    message: (i, w) => `camera ${id(i.nodeId)} sits inside ${id(i.otherNodeId)}${placeOf(i)}${w}`,
    hint: (i) => `place the camera outside ${id(i.otherNodeId)}: \`director frame --camera ${id(i.nodeId)}\` with another --side, --distance or --lens, or move ${id(i.otherNodeId)} with \`node batch\``,
  },
  CAMERA_SUBJECT_BLOCKED: {
    message: (i, w) => `${id(i.otherNodeId)} blocks the view of camera ${id(i.nodeId)}${i.detail ? ` onto ${i.detail}` : ''}${placeOf(i)}${w}`,
    hint: (i) => `clear the line of sight: \`director frame --camera ${id(i.nodeId)}\` from another --side or --angle, or move ${id(i.otherNodeId)} (\`node batch\`, \`director path\`)`,
  },
  CAMERA_MOVE_OUT_OF_SYNC: {
    message: (i, w) => `the compiled move ${i.clipId} on camera ${id(i.nodeId)} is out of date (${syncProblem(i.detail)})${w}`,
    hint: (i) =>
      i.detail === 'deleted-in-studio'
        ? `it was deleted in Studio; to bring it back run \`director move-sync --force\` or \`director move --cut ${cutOf(i)}\`, or set the cut static with \`director move --cut ${cutOf(i)} --move static\``
        : 'run `director move-sync` (add --force for clips edited in Studio)',
  },
  CAMERA_MOVE_SUBJECT_MISSING: {
    message: (i, w) =>
      i.otherNodeId === undefined
        ? `the move of cut ${cutOf(i)} on camera ${id(i.nodeId)} has no subject (it was deleted), so the cut plays static${w}`
        : `the move of cut ${cutOf(i)} on camera ${id(i.nodeId)} targets ${id(i.otherNodeId)}, which no longer exists${w}`,
    hint: (i) => `give the move an existing subject (\`director move --cut ${cutOf(i)} --subject S\`) or set it static (\`director move --cut ${cutOf(i)} --move static\`)`,
  },
  CAMERA_MOVE_OVERRIDDEN: {
    message: (i) => `camera ${id(i.nodeId)} follows ${id(i.otherNodeId)} with a subject binding, which overrides its camera moves (${i.clipId})`,
    hint: (i) => `remove the follow binding: \`director frame --camera ${id(i.nodeId)}\` strips it, or turn the subject follow off in Studio`,
  },
  CAMERA_KEYFRAMES_SUSPENDED: {
    message: (i) => `camera ${id(i.nodeId)} has keyframes, and its camera motion (${i.clipId}) suspends all of them`,
    hint: (i) => `remove the keyframes of ${id(i.nodeId)} (Studio or \`node batch\`), or use another camera for the keyframed shot; place director cameras with \`director frame\``,
  },
  CAMERA_MOVE_OVERLAP: {
    message: (i, w) => `camera motion ${i.clipId} overlaps ${id(i.otherClipId)} on camera ${id(i.nodeId)}${w}`,
    hint: () => 'trim or delete one of the clips in Studio; for compiled moves run `director move-sync` (add --force for clips edited in Studio)',
  },
  CHARACTER_COLORS_CLOSE: {
    message: (i) => {
      const facts = [i.detail, typeof i.value === 'number' ? `ΔE ${i.value}` : undefined].filter(Boolean).join(', ')
      return `the identity colours of ${id(i.nodeId)} and ${id(i.otherNodeId)} are too close to tell apart${facts ? ` (${facts})` : ''}`
    },
    hint: (i) => `give one of them another colour: \`director character --node ${id(i.nodeId)} --color C\` (a palette colour such as green or #RRGGBB)`,
  },
}

/** The cut a camera issue is about: its move clip id minus the suffix, else the cut id itself. */
function cutOf(i: DirectorIssue): string {
  return i.clipId.endsWith(MOVE_CLIP_SUFFIX) ? i.clipId.slice(0, -MOVE_CLIP_SUFFIX.length) : i.clipId
}

/** Placement issues: on a cut, or for a framed camera at its solve frame (clipId = the camera). */
function placeOf(i: DirectorIssue): string {
  return i.clipId === i.nodeId ? ' where `director frame` placed it' : ` at the start of cut ${cutOf(i)}`
}

function syncProblem(detail: string | undefined): string {
  switch (detail) {
    case 'range':
      return 'the cut was retimed since the move was compiled'
    case 'inputs':
      return 'the camera, the subject or the move changed since it was compiled'
    case 'orphan':
      return 'its cut is no longer in the active cut list or no longer moves'
    case 'missing':
      return 'the cut moves but has no compiled clip'
    case 'deleted-in-studio':
      return 'the clip was deleted in Studio'
    default:
      return id(detail)
  }
}

function when(issue: DirectorIssue, fps: number): string {
  const s = issue.frameStart
  if (typeof s !== 'number' || !Number.isFinite(s)) return ''
  const e = typeof issue.frameEnd === 'number' && Number.isFinite(issue.frameEnd) ? issue.frameEnd : s
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 24
  if (e === s) return ` at ${formatPromptSeconds(s / rate)} (frame ${s})`
  return ` at ${formatPromptRange({ frameStart: s, frameEnd: e }, rate)} (frames ${s}-${e})`
}

/** Message + hint for one issue (fps converts its frame range to prompt seconds). */
export function describeDirectorIssue(issue: DirectorIssue, fps: number): { message: string; hint: string } {
  const entry = TABLE[issue?.code]
  if (!entry) return { message: `${issue?.code ?? 'UNKNOWN'} on ${issue?.clipId ?? '?'}`, hint: 'run `director lint` again after fixing the scene' }
  const w = when(issue, fps)
  return { message: entry.message(issue, w), hint: entry.hint(issue, w) }
}
