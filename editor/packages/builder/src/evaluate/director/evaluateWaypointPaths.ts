// Topview Director: evaluate step for waypointPathClips (D-11). Runs after evaluateUserKeys (nothing later
// overwrites a director path, PATH-03 / D-03) and before evaluateCameras (follow / lookAtTarget see the move).
import type { DraftNode } from '../../contract/types'
import type { FrameSnapshot, SceneContract, TransformValue } from '../FrameSnapshot'
import { facingYawAt } from './facing'
import { sampleWaypointPlan, waypointPlanFor, type WaypointPlan, type WaypointSample } from './waypointPath'

interface PendingFacing {
  node: DraftNode
  plan: WaypointPlan
  xf: TransformValue
  sample: WaypointSample
}

const _pending: PendingFacing[] = []
let _pendingCount = 0

function findCharacter(nodes: readonly DraftNode[], id: string): DraftNode | null {
  for (const n of nodes) if (n.id === id) return n.type === 'character' ? n : null
  return null
}

function pendingSlot(): PendingFacing {
  let slot = _pending[_pendingCount]
  if (!slot) {
    slot = {
      node: null as unknown as DraftNode,
      plan: null as unknown as WaypointPlan,
      xf: null as unknown as TransformValue,
      sample: { x: 0, z: 0, travelYaw: 0, phase: 'before', knot: 0, leg: -1 },
    }
    _pending.push(slot)
  }
  _pendingCount++
  return slot
}

export function evaluateWaypointPaths(scene: SceneContract, frame: number, out: FrameSnapshot): void {
  const clips = scene.timeline.animation.waypointPathClips
  if (!clips?.length) return
  _pendingCount = 0
  // pass 1: position for every frame (holds before / after by construction)
  for (const clip of clips) {
    const node = clip?.target?.nodeId ? findCharacter(scene.nodes, clip.target.nodeId) : null
    if (!node) continue
    const xf = out.transforms.get(node.id)
    if (!xf) continue
    const plan = waypointPlanFor(node, clip, scene.meta.fps)
    if (!plan) continue
    const slot = pendingSlot()
    sampleWaypointPlan(plan, frame, slot.sample)
    slot.node = node
    slot.plan = plan
    slot.xf = xf
    xf.position.x = slot.sample.x
    xf.position.y = plan.y
    xf.position.z = slot.sample.z
  }
  // pass 2: facing, after every path character has its position for this frame ('node' facings read them).
  // baseYaw = rotation.y as evaluated by the earlier steps, so leaving W0 blends from what the viewer saw.
  for (let i = 0; i < _pendingCount; i++) {
    const p = _pending[i]
    const yaw = facingYawAt(p.plan, p.sample, frame, p.xf.rotation.y, out.transforms)
    if (yaw === null) continue
    p.xf.rotation.x = 0
    p.xf.rotation.y = yaw
    p.xf.rotation.z = 0
  }
}
