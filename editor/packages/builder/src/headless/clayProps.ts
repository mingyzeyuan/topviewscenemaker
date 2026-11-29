// Topview Director D-08: every prop and primitive in one clay grey for the export; characters untouched.
// D-13: the clay colour is #cccccc (the default prop tint). Swapped meshes lose t3dTint, so the engine's per-evaluate
// tint pass (environment.ts tintObjectTree) leaves them clay. Label sprites are Sprites, not Meshes, and stay.
import * as THREE from 'three'

export const CLAY_COLOR = '#cccccc'

/** Swaps every mesh under the stage's props and primitives to one shared matte clay material; returns the count. */
export function installClayProps(stage: {
  props: Map<string, THREE.Object3D>
  primitives: Map<string, THREE.Mesh>
}): number {
  const clay = new THREE.MeshStandardMaterial({ color: CLAY_COLOR, roughness: 0.95, metalness: 0 })
  let meshes = 0
  for (const root of [...stage.props.values(), ...stage.primitives.values()]) {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (!mesh.isMesh) return
      mesh.material = clay
      mesh.userData.t3dTint = false
      meshes++
    })
  }
  return meshes
}
