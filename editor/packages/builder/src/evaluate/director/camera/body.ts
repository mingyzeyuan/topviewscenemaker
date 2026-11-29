// Topview Director: subject body model for camera framing (CAM-02, D-04). Heights come from the measured
// builtin character table (x scale.y), else measured bounds, else 1.6 m; landmarks are fractions of that height
// above the feet. Standing proportions only: seated subjects are framed at standing eye height (tune with the operator).
// Subject poses come from the evaluated scene, facing via subjectYawDeg (robust to Euler equivalents).
import type { DirectorDocument, DraftNode, Vec3 } from '../../../contract/types'
import { subjectYawDeg } from '../../camera/subjectBinding'
import { FCurveSet } from '../../curves/FCurveSet'
import { createFrameSnapshot, prepareFrameSnapshot } from '../../FrameSnapshot'
import { evaluateFrame } from '../../evaluateFrame'
import { sceneFromDocument } from '../../sceneFromDocument'
import type { NodeBounds } from '../geometry'

/** Standing heights in metres, measured with `inspect nodes` bounds (2026-11-24). */
export const BUILTIN_CHARACTER_HEIGHTS: Readonly<Record<string, number>> = {
  a3d_char_30ec53c93eae4173946b38639691ebe0: 1.6, // Female
  a3d_char_7d220ac359844c80a8faaf0e25478477: 1.805, // Man
  a3d_char_de37873a79244fbe8a0660ea08d1b4ab: 1.359, // Youth
  a3d_char_461b4f4b76ae4b198f439fa4f6f743b6: 1.0, // Child
}

export const DEFAULT_CHARACTER_HEIGHT = 1.6

/** Adult standing landmarks as fractions of the height above the feet. */
export const BODY_FRACTIONS = { top: 1, eyes: 0.93, chin: 0.87, shoulders: 0.82, chest: 0.72, waist: 0.58, feet: 0 } as const

export type BodyLandmark = keyof typeof BODY_FRACTIONS
export type HeightSource = 'asset' | 'bounds' | 'default'

/** Bounds shorter than this are not a body (flat or broken measurement). */
const MIN_BOUNDS_HEIGHT = 0.2

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Builtin asset height x scale.y, else measured bounds height (already world-scaled), else 1.6 x scale.y. */
export function characterHeight(node: DraftNode, bounds?: NodeBounds): { height: number; source: HeightSource } {
  const sy = finite(node?.transform?.scale?.y) ? node.transform.scale.y : 1
  const assetId = node?.metadata?.assetId
  const builtin = typeof assetId === 'string' ? BUILTIN_CHARACTER_HEIGHTS[assetId] : undefined
  if (builtin !== undefined) return { height: builtin * sy, source: 'asset' }
  if (bounds && finite(bounds.min?.y) && finite(bounds.max?.y) && bounds.max.y - bounds.min.y > MIN_BOUNDS_HEIGHT) {
    return { height: bounds.max.y - bounds.min.y, source: 'bounds' }
  }
  return { height: DEFAULT_CHARACTER_HEIGHT * sy, source: 'default' }
}

export interface SubjectPose {
  id: string
  x: number
  y: number
  z: number
  yawDeg: number
  height: number
  heightSource: HeightSource
}

/** A body landmark (or a fraction of the height) above the subject's feet. */
export function landmarkPoint(s: SubjectPose, mark: BodyLandmark | number): Vec3 {
  const f = typeof mark === 'number' ? mark : BODY_FRACTIONS[mark]
  return { x: s.x, y: s.y + f * s.height, z: s.z }
}

export interface SubjectSampler {
  doc: DirectorDocument
  pose(nodeId: string, frame: number): SubjectPose | null
}

/**
 * Evaluates the scene lazily, once per frame (poses cached by frame), like createTargetContext. `fcurves` is the
 * raw compact-v1 fcurves JSON or null; a malformed fcurves file throws here (FCurveSet.parse), like `evaluate`.
 * Only character nodes have a subject pose.
 */
export function createSubjectSampler(
  doc: DirectorDocument,
  fcurves: unknown,
  opts?: { bounds?: Record<string, NodeBounds> },
): SubjectSampler {
  const characters = new Map<string, { height: number; source: HeightSource }>()
  for (const node of doc?.content?.nodes ?? []) {
    if (node?.type === 'character') characters.set(node.id, characterHeight(node, opts?.bounds?.[node.id]))
  }
  const scene = sceneFromDocument(doc, fcurves ? { fcurves: FCurveSet.parse(fcurves) } : undefined)
  const snap = createFrameSnapshot()
  prepareFrameSnapshot(snap, scene.nodes.map((n) => n.id))
  const cache = new Map<number, Map<string, SubjectPose>>()
  const posesAt = (frame: number): Map<string, SubjectPose> => {
    const hit = cache.get(frame)
    if (hit) return hit
    evaluateFrame(scene, frame, snap)
    const poses = new Map<string, SubjectPose>()
    for (const [id, h] of characters) {
      const xf = snap.transforms.get(id)
      if (!xf) continue
      poses.set(id, {
        id,
        x: xf.position.x,
        y: xf.position.y,
        z: xf.position.z,
        yawDeg: subjectYawDeg(xf.rotation),
        height: h.height,
        heightSource: h.source,
      })
    }
    cache.set(frame, poses)
    return poses
  }
  return {
    doc,
    pose: (nodeId, frame) => {
      if (!finite(frame) || !characters.has(nodeId)) return null
      const p = posesAt(frame).get(nodeId)
      return p ? { ...p } : null
    },
  }
}
