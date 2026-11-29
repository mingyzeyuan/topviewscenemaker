// Topview Director: per-frame samples shared by the lint checks. The scene is evaluated once per frame
// (one snapshot reused) and character / camera transforms are copied out, so every check reads the same poses.
// Static obstacles come from geometry.ts footprints (props at their static pose).
import type { DirectorDocument, DraftNode, Vec3 } from '../../../contract/types'
import { FCurveSet } from '../../curves/FCurveSet'
import { createFrameSnapshot, prepareFrameSnapshot } from '../../FrameSnapshot'
import { evaluateFrame } from '../../evaluateFrame'
import { sceneFromDocument } from '../../sceneFromDocument'
import type { Footprint } from '../geometry'

export interface CharacterPose {
  x: number
  y: number
  z: number
  /** scale.y: body height = CHARACTER_HEIGHT x sy */
  sy: number
}

export interface CameraPose {
  position: Vec3
  rotation: Vec3
  lookAt?: Vec3
  fov?: number
  useEuler?: boolean
}

export interface LintSamples {
  frameStart: number
  frameEnd: number
  characterIds: string[]
  pose(nodeId: string, frame: number): CharacterPose | null
  camera(nodeId: string, frame: number): CameraPose | null
}

const v3 = (v: Vec3): Vec3 => ({ x: v.x, y: v.y, z: v.z })

/** Evaluates frameStart..frameEnd once each. A malformed fcurves file throws (FCurveSet.parse), like `evaluate`. */
export function sampleScene(doc: DirectorDocument, fcurves: unknown, frameStart: number, frameEnd: number): LintSamples {
  const nodes = doc.content.nodes ?? []
  const characterIds = nodes.filter((n) => n?.type === 'character').map((n) => n.id)
  const cameraIds = nodes.filter((n) => n?.type === 'camera').map((n) => n.id)
  const scene = sceneFromDocument(doc, fcurves ? { fcurves: FCurveSet.parse(fcurves) } : undefined)
  const snap = createFrameSnapshot()
  prepareFrameSnapshot(snap, scene.nodes.map((n) => n.id))
  const poses = new Map<string, (CharacterPose | null)[]>(characterIds.map((id) => [id, []]))
  const cams = new Map<string, (CameraPose | null)[]>(cameraIds.map((id) => [id, []]))
  for (let f = frameStart; f <= frameEnd; f++) {
    evaluateFrame(scene, f, snap)
    for (const [id, list] of poses) {
      const xf = snap.transforms.get(id)
      list.push(xf ? { x: xf.position.x, y: xf.position.y, z: xf.position.z, sy: xf.scale.y } : null)
    }
    for (const [id, list] of cams) {
      const xf = snap.transforms.get(id)
      if (!xf) {
        list.push(null)
        continue
      }
      const pose: CameraPose = { position: v3(xf.position), rotation: v3(xf.rotation), fov: xf.fov, useEuler: xf.useEuler }
      if (xf.lookAt) pose.lookAt = v3(xf.lookAt)
      list.push(pose)
    }
  }
  const at = <T>(list: (T | null)[] | undefined, frame: number): T | null =>
    list && Number.isInteger(frame) && frame >= frameStart && frame <= frameEnd ? list[frame - frameStart] ?? null : null
  return {
    frameStart,
    frameEnd,
    characterIds,
    pose: (id, frame) => at(poses.get(id), frame),
    camera: (id, frame) => at(cams.get(id), frame),
  }
}

export interface Obstacle {
  fp: Footprint
  /** id reported to the agent: the topmost ancestor with a footprint (a group of primitives), else the node */
  reportId: string
  /** the node and its ancestors: an obstacle never blocks a character it hangs from */
  chain: Set<string>
}

/** Primitive and measured footprints (group unions are not tested; their parts are, reported under the group). */
export function obstaclesOf(doc: DirectorDocument, footprints: Map<string, Footprint>): Obstacle[] {
  const byId = new Map<string, DraftNode>((doc.content.nodes ?? []).map((n) => [n.id, n]))
  const out: Obstacle[] = []
  for (const fp of footprints.values()) {
    if (fp.source === 'group') continue
    const chain = new Set<string>([fp.nodeId])
    let reportId = fp.nodeId
    let node = byId.get(fp.nodeId)
    for (let depth = 0; node?.parentId && depth < 8; depth++) {
      const parentId: string = node.parentId
      chain.add(parentId)
      if (footprints.has(parentId)) reportId = parentId
      node = byId.get(parentId)
    }
    out.push({ fp, reportId, chain })
  }
  return out
}
