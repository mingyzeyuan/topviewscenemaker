// Topview Director: neutral scene data for export (D-23, 04-25), written as the bundle's scene.json. Plain, model-free
// facts of the cut list: shots with their times, cameras, shot notes and moves, who is visible and where, and the
// action and dialogue lines with speaker, tone, addressee and voice-over flag. No prompt text, no picture numbering,
// no model segment rule; any generation step outside the tool assembles its own prompt from it. Pure.
// - Times are edit time (the cut list as one continuous take from 0). start/end are half-open: end = last frame + 1,
//   seconds = frame / fps (rounded to 1e-3). source keeps the cut's closed source frame range.
// - Files are relative to the export folder: references `refs/<file>`, environment images `plates/<id>.png`.
// - visible lists characters only (bound props stay in the manifest references); share rounded to 1e-3.
// - characters[].marker (D-09) = the resolved identity colour (colors.ts characterColors): the colour of the proxy
//   figure in the whitebox, so a generation step can tell who is who; name = palette id.
import type { DirectorDocument } from '../../../contract/types'
import { characterColors } from '../colors'
import type { PlatePlan } from './plates'
import type { ReferenceBinding } from './references'
import type { Shot } from './shotList'

export interface SceneTime {
  frame: number
  seconds: number
}

export interface SceneNamed {
  id: string
  name: string
}

export interface SceneReference {
  id: string
  file: string
  description: string
}

/** Identity colour of a character (D-09): '#RRGGBB' and its palette id. */
export interface SceneMarker {
  color: string
  name: string
}

export interface SceneLine {
  id: string
  kind: 'action' | 'dialogue'
  speaker: SceneNamed
  /** verbatim, in the language it was written in */
  text: string
  tone: string | null
  addressee: SceneNamed | null
  voiceOver: boolean
  start: SceneTime
  end: SceneTime
}

export interface SceneShot {
  index: number
  cutId: string
  camera: { id: string; name: string | null }
  start: SceneTime
  end: SceneTime
  source: { frameStart: number; frameEnd: number }
  shot: { size: string | null; move: string | null; angle: string | null; intent: string | null }
  /** `to` = push-in / pull-out target size, null when not set */
  move: { kind: string; subjectId: string | null; to: string | null } | null
  visible: {
    id: string
    name: string
    side: 'left' | 'center' | 'right'
    share: number
    moving: boolean
    position: { x: number; z: number }
  }[]
  lines: SceneLine[]
}

export interface SceneData {
  version: 1
  kind: 'director-scene'
  fps: number
  frames: number
  seconds: number
  sequence: { id: string; name: string | null }
  setting: string | null
  characters: { id: string; name: string; marker: SceneMarker; reference: SceneReference | null }[]
  sceneReferences: SceneReference[]
  environmentImages: {
    id: string
    cameraNodeId: string
    cameraName: string | null
    frame: number
    file: string
    cutIds: string[]
  }[]
  shots: SceneShot[]
}

export interface SceneDataOptions {
  fps: number
  setting: string | null
  sequence: { id: string; name: string | null }
}

const r3 = (x: number): number => Math.round(x * 1e3) / 1e3

export function buildSceneData(
  doc: DirectorDocument,
  shots: Shot[],
  refs: ReferenceBinding[],
  plates: PlatePlan[],
  opts: SceneDataOptions,
): SceneData {
  const { fps } = opts
  const at = (frame: number): SceneTime => ({ frame, seconds: r3(frame / fps) })
  const nodes = doc.content.nodes ?? []
  const nameOf = new Map(nodes.map((n) => [n.id, typeof n.name === 'string' ? n.name : '']))
  const named = (id: string): SceneNamed => ({ id, name: nameOf.get(id) ?? '' })
  const reference = (b: ReferenceBinding): SceneReference => ({ id: b.id, file: `refs/${b.file}`, description: b.description })
  const colors = characterColors(doc)
  const refOfNode = new Map(refs.filter((b) => b.bind.nodeId !== null).map((b) => [b.bind.nodeId!, b]))
  const cameraName = (id: string): string | null => {
    const name = nodes.find((n) => n.id === id)?.name
    return typeof name === 'string' ? name : null
  }
  const frames = shots.reduce((n, s) => n + s.frames, 0)
  return {
    version: 1,
    kind: 'director-scene',
    fps,
    frames,
    seconds: r3(frames / fps),
    sequence: { id: opts.sequence.id, name: opts.sequence.name },
    setting: opts.setting,
    characters: nodes
      .filter((n) => n?.type === 'character')
      .map((n) => {
        const b = refOfNode.get(n.id)
        const c = colors.get(n.id)!
        return { ...named(n.id), marker: { color: c.hex, name: c.name }, reference: b ? reference(b) : null }
      }),
    sceneReferences: refs.filter((b) => b.bind.type === 'scene').map(reference),
    environmentImages: plates.map((p) => ({
      id: p.id,
      cameraNodeId: p.cameraNodeId,
      cameraName: cameraName(p.cameraNodeId),
      frame: p.frame,
      file: `plates/${p.id}.png`,
      cutIds: [...p.cutIds],
    })),
    shots: shots.map((s) => ({
      index: s.index,
      cutId: s.cutId,
      camera: { id: s.cameraNodeId, name: s.cameraName },
      start: at(s.edit.frameStart),
      end: at(s.edit.frameEnd + 1),
      source: { frameStart: s.source.frameStart, frameEnd: s.source.frameEnd },
      shot: {
        size: s.shot.size ?? null,
        move: s.shot.move ?? null,
        angle: s.shot.angle ?? null,
        intent: s.shot.intent ?? null,
      },
      move: s.move ? { kind: s.move.kind, subjectId: s.move.subjectId, to: s.move.to ?? null } : null,
      visible: s.visible
        .filter((v) => v.kind === 'character')
        .map((v) => ({
          ...named(v.nodeId),
          side: v.side,
          share: r3(v.share),
          moving: v.moving,
          position: { x: v.position.x, z: v.position.z },
        })),
      lines: s.script.map((l) => ({
        id: l.id,
        kind: l.kind,
        speaker: named(l.nodeId),
        text: l.text,
        tone: l.tone,
        addressee: l.addressee ? named(l.addressee) : null,
        voiceOver: l.offscreen,
        start: at(l.edit.frameStart),
        end: at(l.edit.frameEnd + 1),
      })),
    })),
  }
}
