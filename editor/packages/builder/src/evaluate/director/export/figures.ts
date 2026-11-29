// Topview Director: how the export whitebox draws characters (EXP-06, D-13). 'proxy' = body capsule (flattened in
// depth), head sphere and a dark nose cone along the root yaw, so facing reads and no baked pose twist leaks into the
// control video; 'mannequin' = the skinned character. Sizes are fractions of the unscaled table height (the root
// already carries transform.scale). Pure numbers here; headless/proxyFigures.ts builds the meshes.
import type { DirectorDocument } from '../../../contract/types'

export type FigureMode = 'proxy' | 'mannequin'

export const FIGURE_MODES: readonly FigureMode[] = ['proxy', 'mannequin']

export interface ProxyFigureSpec {
  height: number
  body: { radius: number; length: number; y: number; depthScale: 0.7 }
  head: { radius: number; y: number }
  nose: { radius: number; length: number; y: number; z: number }
}

export interface FigureWarning {
  code: 'PROXY_FIGURE_POSE'
  nodeId: string
  poseId: string
}

const round4 = (x: number): number => Math.round(x * 1e4) / 1e4

/** Capsule r 0.12H over 0.86H, head r 0.065H with its top at H, nose 0.6 rh long in front of the head (root local). */
export function proxyFigureSpec(heightM: number): ProxyFigureSpec {
  const H = heightM
  const rb = 0.12 * H
  const rh = 0.065 * H
  return {
    height: H,
    body: { radius: round4(rb), length: round4(0.86 * H - 2 * rb), y: round4(0.43 * H), depthScale: 0.7 },
    head: { radius: round4(rh), y: round4(H - rh) },
    nose: { radius: round4(0.25 * rh), length: round4(0.6 * rh), y: round4(H - 1.15 * rh), z: round4(0.95 * rh) },
  }
}

/** Library pose categories (`a3d_pose_<category>-...`, or `<category>-...` as `pose batch` stores them) a standing proxy
 * draws faithfully. */
const STANDING_CATEGORIES = new Set(['stand', 'loco', 't'])
/** Legacy preset ids (data/posePresets.ts) that stand. */
const STANDING_PRESETS = new Set(['stand', 'tpose', 'walk', 'run'])

/** Characters whose pose is seated, lying, crouched or an action: the proxy still draws them standing. */
export function figureWarnings(doc: DirectorDocument): FigureWarning[] {
  const out: FigureWarning[] = []
  for (const node of doc.content.nodes ?? []) {
    const poseId = node.character?.animation?.posePresetId
    if (typeof poseId !== 'string' || !poseId) continue
    const library = /^(?:a3d_pose_)?([a-z]+)-/.exec(poseId)
    const standing = library ? STANDING_CATEGORIES.has(library[1]) : STANDING_PRESETS.has(poseId)
    if (!standing) out.push({ code: 'PROXY_FIGURE_POSE', nodeId: node.id, poseId })
  }
  return out
}
