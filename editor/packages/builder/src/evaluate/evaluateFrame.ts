// Modified in Topview Director (fork of Topview 3D Builder), 2026.
import {
  resetFrameSnapshot,
  type FrameSnapshot,
  type SceneContract,
} from './FrameSnapshot'
import {
  evaluateCameras,
  evaluateCharacters,
  evaluatePaths,
  evaluateStaticNodes,
  evaluateUserKeys,
  indexSceneNodes,
} from './evaluateSteps'
import { evaluateWaypointPaths } from './director/evaluateWaypointPaths'

export type { FrameSnapshot, SceneContract } from './FrameSnapshot'
export { createFrameSnapshot, prepareFrameSnapshot } from './FrameSnapshot'

export function evaluateFrame(
  scene: SceneContract,
  frame: number,
  out: FrameSnapshot,
): void {
  resetFrameSnapshot(out)
  indexSceneNodes(scene.nodes)
  evaluateCharacters(scene, frame, out)
  evaluateStaticNodes(scene, frame, out)
  evaluatePaths(scene, frame, out)
  evaluateUserKeys(scene, frame, out)
  evaluateWaypointPaths(scene, frame, out)
  evaluateCameras(scene, frame, out)
}
