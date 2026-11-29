// Topview Director: director authoring + checks for the Python CLI (edit, script, show, lint, export-plan).
// One JSON answer per call. Edits and scene scripts answer { ok: false, code, message, details } when refused
// (exit 0, like edit-sequence), so Python never parses stderr. Successful writes add the lint warnings that concern
// the written items (D-07: writes succeed and print warnings).
import {
  activeCutSequence,
  applyDirectorEdits,
  applySceneScript,
  buildExportPlan,
  buildWaypointPlan,
  cameraSummaries,
  characterColors,
  cutMoveSummaries,
  describeDirectorIssue,
  lintDirectorScene,
  rangeOut,
  timeOut,
} from '@topview/3d-builder/evaluate'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = (v) => typeof v === 'number' && Number.isFinite(v)

function fpsOf(document) {
  const fps = document?.content?.timeline?.fps
  return finite(fps) && fps > 0 ? fps : 24
}

function round4(x) {
  const r = Math.round(x * 1e4) / 1e4
  return r === 0 ? 0 : r
}

const ownerOf = (item) => (isObj(item?.director) && typeof item.director.scriptId === 'string' ? item.director.scriptId : null)

function refusal(result, fps) {
  const details = isObj(result.details) ? { ...result.details } : {}
  if (Array.isArray(details.issues)) {
    details.issues = details.issues.map((issue) => {
      const text = describeDirectorIssue(issue, fps)
      return { ...issue, message: issue.message || text.message, hint: issue.hint || text.hint }
    })
  }
  return { ok: false, code: result.code, message: result.message, details }
}

/**
 * Lint warnings whose clipId, nodeId, otherNodeId or detail is one of the written ids, minus those that repeat a
 * write warning (same code + nodeId: a `frame` into a box reports CAMERA_INSIDE_OBSTACLE once, not twice).
 */
function writtenWarnings(document, fcurves, written, deleted, own) {
  if (written.length === 0) return []
  const ids = new Set(written)
  const seen = new Set(own.map((w) => `${w.code}|${w.nodeId ?? ''}`))
  return lintDirectorScene(document, fcurves, { deleted }).issues.filter((issue) => issue.severity === 'warning'
    && [issue.clipId, issue.nodeId, issue.otherNodeId, issue.detail].some((v) => typeof v === 'string' && ids.has(v))
    && !seen.has(`${issue.code}|${issue.nodeId ?? ''}`))
}

const colorOut = (c) => (c ? { hex: c.hex, name: c.name, source: c.source } : null)

/** A resolved character carries the colour it now shows: {hex, name, source: set | default} (D-09). */
function withResolvedColors(document, resolved) {
  if (!Array.isArray(resolved) || !resolved.some((item) => item?.kind === 'character')) return resolved
  const colors = characterColors(document)
  return resolved.map((item) => {
    if (item?.kind !== 'character') return item
    return { ...item, color: colorOut(colors.get(item.id)) }
  })
}

function answer(result, fps, fcurves, deleted) {
  if (!result.ok) return refusal(result, fps)
  const lint = writtenWarnings(result.document, fcurves, result.written, deleted, result.warnings)
  const resolved = withResolvedColors(result.document, result.resolved)
  return { ...result, ...(resolved === undefined ? {} : { resolved }), warnings: [...result.warnings, ...lint] }
}

export function runDirector(body) {
  const command = body?.command
  const document = body?.document
  if (!isObj(document)) throw new Error('DIRECTOR_DOCUMENT_MISSING')
  const fcurves = body.fcurves ?? null
  const fps = fpsOf(document)
  switch (command) {
    case 'edit': {
      const r = applyDirectorEdits(document, fcurves, body.edits, { deleted: body.deleted, bounds: isObj(body.bounds) ? body.bounds : undefined })
      return answer(r, fps, fcurves, body.deleted)
    }
    case 'script': {
      const r = applySceneScript(document, fcurves, body.script, { force: body.force === true, deleted: body.deleted })
      return answer(r, fps, fcurves, body.deleted)
    }
    case 'show':
      return directorSummary(document, fcurves, { deleted: body.deleted })
    case 'lint':
      return lintDirectorScene(document, fcurves, { deleted: body.deleted, ...(isObj(body.nodeBounds) ? { nodeBounds: body.nodeBounds } : {}) })
    case 'export-plan': {
      const r = buildExportPlan(document, fcurves, body.options ?? undefined)
      return r.ok ? r : refusal(r, fps)
    }
    default:
      throw new Error(`DIRECTOR_COMMAND_INVALID:${command}`)
  }
}

function pathSummary(clip, nodes, fps) {
  const node = nodes.get(clip?.target?.nodeId)
  const waypoints = Array.isArray(clip.waypoints) ? clip.waypoints : []
  const plan = node ? buildWaypointPlan(node, clip, fps) : null
  const knotId = (k) => (k === 0 ? 'start' : (waypoints[k - 1]?.id ?? `w${k}`))
  return {
    id: clip.id,
    characterId: clip?.target?.nodeId ?? null,
    characterName: node?.name ?? null,
    owner: ownerOf(clip),
    start: timeOut(clip.frameStart, fps),
    end: timeOut(clip.frameEnd, fps),
    waypoints: waypoints.map((w) => ({
      id: w.id,
      x: w.x,
      z: w.z,
      arrive: timeOut(w.frame, fps),
      wait: timeOut(w.wait ?? 0, fps),
      facing: w.facing ?? null,
    })),
    // Average leg speed (length / time), the number lint judges against 2.5 / 6 m/s.
    legs: (plan?.legs ?? []).map((l) => ({
      from: knotId(l.from),
      to: knotId(l.to),
      metresPerSecond: l.T > 0 ? round4((l.L / l.T) * fps) : 0,
    })),
  }
}

/**
 * Reference bindings (D-09): scene references in stored order, then character and prop bindings in node order
 * (same order as export's referenceBindings). Python adds unusedFiles / missingFiles from the folder listing.
 */
function referenceSummary(content, nodeList) {
  const entry = (raw, bind) => (isObj(raw) && typeof raw.id === 'string' && typeof raw.file === 'string'
    ? { id: raw.id, file: raw.file, description: typeof raw.description === 'string' ? raw.description : '', bind }
    : null)
  const scene = isObj(content.director) && Array.isArray(content.director.references) ? content.director.references : []
  const bindings = [
    ...scene.map((raw) => entry(raw, { type: 'scene', nodeId: null, nodeName: null })),
    ...nodeList.filter((n) => n.type === 'character' || n.type === 'prop')
      .map((n) => entry(n.director?.reference, { type: n.type, nodeId: n.id, nodeName: n.name ?? null })),
  ]
  return { bindings: bindings.filter((b) => b !== null) }
}

/** Scene setting text (D-16): {text, seed} (seed null when unset), or null. */
function settingSummary(content) {
  const setting = isObj(content.director) && isObj(content.director.setting) ? content.director.setting : null
  if (!setting || typeof setting.text !== 'string') return null
  return { text: setting.text, seed: Number.isInteger(setting.seed) ? setting.seed : null }
}

/**
 * Read-only scene summary for agents: every time as {seconds, frame}; owner = director.scriptId or null. Cameras
 * carry their framing record and lens, cuts their compiled move (status + start / mid / end pose); opts.deleted =
 * the store's tombstones, so a move clip the user deleted in Studio reads deleted-in-studio. Characters carry their
 * identity colour {hex, name, source: set | default} (characterColors, D-09). Characters, cameras and props carry
 * `locked` (node.locked; 05.1 D-04).
 */
export function directorSummary(document, fcurves, opts = {}) {
  const content = document?.content ?? {}
  const tl = content.timeline ?? {}
  const fps = fpsOf(document)
  const frameStart = finite(tl.frameStart) ? tl.frameStart : 0
  const frameEnd = finite(tl.frameEnd) ? tl.frameEnd : frameStart
  const nodeList = Array.isArray(content.nodes) ? content.nodes : []
  const nodes = new Map(nodeList.map((n) => [n.id, n]))
  const nameOf = (id) => nodes.get(id)?.name ?? null
  const anim = tl.animation ?? {}
  const pathClips = Array.isArray(anim.waypointPathClips) ? anim.waypointPathClips : []
  const scriptClips = Array.isArray(anim.scriptClips) ? anim.scriptClips : []
  const sequences = Array.isArray(content.editorial?.sequences) ? content.editorial.sequences : []
  const active = activeCutSequence(document)
  const camerasById = new Map(cameraSummaries(document).map((c) => [c.id, c]))
  const movesByCut = new Map(cutMoveSummaries(document, fcurves, { deleted: opts.deleted }).map(({ cutId, ...move }) => [cutId, move]))
  const colors = characterColors(document)

  const owners = new Map()
  const own = (item, key) => {
    const sid = ownerOf(item)
    if (!sid) return
    if (!owners.has(sid)) owners.set(sid, { scriptId: sid, paths: [], lines: [], cuts: [] })
    owners.get(sid)[key].push(item.id)
  }
  for (const c of pathClips) own(c, 'paths')
  for (const c of scriptClips) own(c, 'lines')
  for (const s of sequences) for (const c of Array.isArray(s.clips) ? s.clips : []) own(c, 'cuts')

  return {
    fps,
    timeline: {
      start: timeOut(frameStart, fps),
      end: timeOut(frameEnd, fps),
      durationSeconds: round4((frameEnd - frameStart + 1) / fps),
    },
    characters: nodeList.filter((n) => n.type === 'character').map((n) => ({
      id: n.id,
      name: n.name ?? null,
      x: n.transform?.position?.x ?? 0,
      z: n.transform?.position?.z ?? 0,
      yaw: n.transform?.rotation?.y ?? 0,
      color: colorOut(colors.get(n.id)),
      locked: n.locked === true,
    })),
    cameras: nodeList.filter((n) => n.type === 'camera').map((n) => {
      const c = camerasById.get(n.id)
      return {
        id: n.id,
        name: n.name ?? null,
        framing: c?.framing ?? null,
        locked: c?.locked ?? false,
        fov: c?.fov ?? null,
        focalLength: c?.focalLength ?? null,
        owner: ownerOf(n),
        edited: c?.edited ?? false,
      }
    }),
    props: nodeList.filter((n) => n.type !== 'character' && n.type !== 'camera')
      .map((n) => ({ id: n.id, name: n.name ?? null, type: n.type, locked: n.locked === true })),
    paths: pathClips.map((c) => pathSummary(c, nodes, fps)),
    cuts: {
      sequenceId: active?.id ?? null,
      sequences: sequences.map((s) => ({ id: s.id, name: s.name ?? null, owner: ownerOf(s), active: s.id === active?.id })),
      list: (Array.isArray(active?.clips) ? active.clips : []).map((c) => ({
        id: c.id,
        cameraNodeId: c.cameraNodeId,
        cameraName: nameOf(c.cameraNodeId),
        range: rangeOut({ frameStart: c.sourceFrameStart, frameEnd: c.sourceFrameEnd }, fps),
        shot: c.director?.shot ?? null,
        owner: ownerOf(c),
        move: movesByCut.get(c.id) ?? null,
      })),
    },
    script: scriptClips.map((c) => ({
      id: c.id,
      characterId: c.target?.nodeId ?? null,
      characterName: nameOf(c.target?.nodeId),
      kind: c.kind,
      text: c.text,
      range: rangeOut({ frameStart: c.frameStart, frameEnd: c.frameEnd }, fps),
      tone: c.tone ?? null,
      addressee: c.addressee ?? null,
      offscreen: c.director?.offscreen === true,
      owner: ownerOf(c),
    })),
    owners: [...owners.values()],
    references: referenceSummary(content, nodeList),
    setting: settingSummary(content),
  }
}
