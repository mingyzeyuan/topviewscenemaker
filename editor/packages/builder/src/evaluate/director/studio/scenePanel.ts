// Topview Director: the scene panel summary (D-07, PANL-01). Name (`extra.customDraftName`, else null: the panel
// shows the draft id), setting text, the cast (characters in node order, identity colour, reference binding) and
// the 动线 / 机位 / 剧本 tabs: waypoint paths (character, range, waypoint count, lint issues on the clip), cameras in
// node order with the active-sequence cuts that use them, and script lines in time order. Each item carries a
// jump target: what to select and the frame to move the playhead to (the item's start). Pure.
import type { DirectorDocument } from '../../../contract/types'
import { characterColors } from '../colors'
import { activeCutSequence } from '../cuts'
import { lintDirectorScene } from '../lint/lintScene'

export interface JumpTarget {
  select: { kind: 'node'; nodeId: string } | { kind: 'cut'; id: string } | { kind: 'line'; id: string }
  frame: number
}

export interface CastEntry {
  nodeId: string
  name: string
  color: string
  colorSource: 'set' | 'default'
  reference: { file: string; description: string } | null
}

export interface PathItem {
  clipId: string
  nodeId: string
  name: string
  start: number
  end: number
  waypoints: number
  issues: number
  jump: JumpTarget
}

export interface CameraItem {
  nodeId: string
  name: string
  cuts: { cutId: string; start: number; end: number; jump: JumpTarget }[]
  jump: JumpTarget
}

export interface ScriptItem {
  id: string
  kind: 'action' | 'dialogue'
  /** the speaking / acting character */
  nodeId: string
  speaker: string
  text: string
  start: number
  end: number
  jump: JumpTarget
}

export interface ScenePanelData {
  name: string | null
  setting: string | null
  cast: CastEntry[]
  paths: PathItem[]
  cameras: CameraItem[]
  script: ScriptItem[]
}

const FALLBACK_COLOR = '#9A9A9A'

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function scenePanelData(doc: DirectorDocument, fcurves: unknown): ScenePanelData {
  const content = doc.content
  const nodes = (content.nodes ?? []).filter((n) => n && typeof n.id === 'string')
  const nameOf = (id: string): string => {
    const node = nodes.find((n) => n.id === id)
    return text(node?.name) ?? id
  }
  const director = (content as { director?: { setting?: { text?: unknown } } }).director
  const colors = characterColors(doc)

  const cast: CastEntry[] = nodes.filter((n) => n.type === 'character').map((n) => {
    const color = colors.get(n.id)
    const ref = (n as { director?: { reference?: { file?: unknown; description?: unknown } } }).director?.reference
    return {
      nodeId: n.id,
      name: nameOf(n.id),
      color: color?.hex ?? FALLBACK_COLOR,
      colorSource: color?.source ?? 'default',
      reference: ref && typeof ref.file === 'string'
        ? { file: ref.file, description: typeof ref.description === 'string' ? ref.description : '' }
        : null,
    }
  })

  const animation = content.timeline?.animation
  const issueCount = new Map<string, number>()
  const pathClips = animation?.waypointPathClips ?? []
  if (pathClips.length) {
    for (const issue of lintDirectorScene(doc, fcurves).issues) {
      issueCount.set(issue.clipId, (issueCount.get(issue.clipId) ?? 0) + 1)
    }
  }
  const paths: PathItem[] = pathClips.filter((c) => c?.target?.nodeId).map((clip) => ({
    clipId: clip.id,
    nodeId: clip.target.nodeId,
    name: nameOf(clip.target.nodeId),
    start: clip.frameStart,
    end: clip.frameEnd,
    waypoints: Array.isArray(clip.waypoints) ? clip.waypoints.length : 0,
    issues: issueCount.get(clip.id) ?? 0,
    jump: { select: { kind: 'node', nodeId: clip.target.nodeId }, frame: clip.frameStart },
  }))

  const sequence = activeCutSequence(doc)
  const frameStart = content.timeline?.frameStart ?? 0
  const cameras: CameraItem[] = nodes.filter((n) => n.type === 'camera').map((n) => {
    const cuts = (sequence?.clips ?? []).filter((c) => c.cameraNodeId === n.id).map((c) => ({
      cutId: c.id,
      start: c.sourceFrameStart,
      end: c.sourceFrameEnd,
      jump: { select: { kind: 'cut' as const, id: c.id }, frame: c.sourceFrameStart },
    }))
    return {
      nodeId: n.id,
      name: nameOf(n.id),
      cuts,
      jump: { select: { kind: 'node', nodeId: n.id }, frame: cuts[0]?.start ?? frameStart },
    }
  })

  const script: ScriptItem[] = [...(animation?.scriptClips ?? [])]
    .filter((c) => c?.target?.nodeId)
    .sort((a, b) => a.frameStart - b.frameStart || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((c) => ({
      id: c.id,
      kind: c.kind === 'dialogue' ? 'dialogue' as const : 'action' as const,
      nodeId: c.target.nodeId,
      speaker: nameOf(c.target.nodeId),
      text: c.text,
      start: c.frameStart,
      end: c.frameEnd,
      jump: { select: { kind: 'line', id: c.id }, frame: c.frameStart },
    }))

  return {
    name: text((doc.extra as { customDraftName?: unknown } | undefined)?.customDraftName),
    setting: text(director?.setting?.text),
    cast,
    paths,
    cameras,
    script,
  }
}
