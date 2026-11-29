// Topview Director: left slot while the Director is active. 05-19: the scene panel (name, setting, cast with
// reference drop, 动线 / 机位 / 剧本 tabs) replaces the upstream library here, without touching Layout; its
// "Asset library" link goes back to Scene mode for adding assets.
import { ScenePanel } from './ScenePanel'

export function DirectorLeftPanel() {
  return <ScenePanel />
}
