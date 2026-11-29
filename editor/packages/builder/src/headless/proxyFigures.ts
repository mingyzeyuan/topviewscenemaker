// Topview Director: proxy figures for the export whitebox (EXP-06, D-13). Each character root gets a `t3d-proxy`
// group (body capsule flattened in depth, head sphere, dark nose cone along local +Z) and its skinned meshes are
// hidden mesh by mesh: root.visible is reset by applyNodeVisibility every evaluate, mesh.visible is not. The root
// already carries position, yaw and transform.scale, so the proxy uses the unscaled table height and its nose always
// reads the evaluated root yaw (travel yaw on waypoint paths), whatever the library pose twists. Built once at load,
// fixed segment counts, no randomness.
// - Colour (D-09, 05-08): body and head use the character's resolved identity colour (characterColors, the same
//   colour as scene.json marker and the h3 mapping lines) instead of appearance.color; the nose stays dark.
// - 05.1-03 (D-06): syncProxyFigures is the Studio capsule view's reversible, idempotent variant. It keys each proxy
//   by `height|hex` (userData.proxyKey), rebuilds only when that changes, marks the meshes it hides
//   (userData.t3dProxyHidden) and restores only those. installProxyFigures (the export) is unchanged.
import * as THREE from 'three'
import type { DirectorDocument } from '../contract/types'
import { BUILTIN_CHARACTER_HEIGHTS, DEFAULT_CHARACTER_HEIGHT } from '../evaluate/director/camera/body'
import { characterColors } from '../evaluate/director/colors'
import { proxyFigureSpec } from '../evaluate/director/export/figures'

export const PROXY_GROUP_NAME = 't3d-proxy'
const FALLBACK_COLOR = '#cccccc'
const NOSE_COLOR = '#202020'
const HIDDEN_MARK = 't3dProxyHidden'

export interface ProxyFigureProbe {
  nodeId: string
  proxies: number
  visibleMeshes: number
  /** World yaw of the proxy group in degrees (atan2 of its +Z axis, 0 faces +Z); null without a proxy. */
  proxyYawDeg: number | null
  /** '#RRGGBB' of the proxy body and head materials; null without a proxy. */
  bodyColor: string | null
  headColor: string | null
}

function characterRoot(scene: THREE.Object3D, nodeId: string): THREE.Object3D | undefined {
  return scene.children.find((child) => child.name === nodeId && child.userData.isRiggedCharacter)
}

function material(color: string): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.75, metalness: 0 })
}

function proxyKey(heightM: number, color: string): string {
  return `${heightM}|${color}`
}

function buildProxy(heightM: number, color: string): THREE.Group {
  const spec = proxyFigureSpec(heightM)
  const group = new THREE.Group()
  group.name = PROXY_GROUP_NAME
  group.userData.proxyKey = proxyKey(heightM, color)
  const skin = material(color)
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(spec.body.radius, spec.body.length, 8, 24), skin)
  body.position.set(0, spec.body.y, 0)
  body.scale.set(1, 1, spec.body.depthScale)
  const head = new THREE.Mesh(new THREE.SphereGeometry(spec.head.radius, 24, 16), skin)
  head.position.set(0, spec.head.y, 0)
  const nose = new THREE.Mesh(new THREE.ConeGeometry(spec.nose.radius, spec.nose.length, 12), material(NOSE_COLOR))
  nose.rotation.x = Math.PI / 2 // cone tip +Y -> +Z (character forward)
  nose.position.set(0, spec.nose.y, spec.nose.z)
  for (const [part, mesh] of [['body', body], ['head', head], ['nose', nose]] as const) {
    mesh.name = `${PROXY_GROUP_NAME}-${part}`
    group.add(mesh)
  }
  return group
}

function proxyHeight(node: DirectorDocument['content']['nodes'][number]): number {
  const assetId = node.metadata?.assetId
  return (typeof assetId === 'string' ? BUILTIN_CHARACTER_HEIGHTS[assetId] : undefined) ?? DEFAULT_CHARACTER_HEIGHT
}

/** Replace every character of `doc` in `scene` by a proxy; returns how many roots got one. Idempotent. */
export function installProxyFigures(scene: THREE.Object3D, doc: DirectorDocument): number {
  const colors = characterColors(doc)
  let installed = 0
  for (const node of doc.content.nodes ?? []) {
    if (!node.character) continue
    const root = characterRoot(scene, node.id)
    if (!root) continue
    for (const old of root.children.filter((child) => child.name === PROXY_GROUP_NAME)) root.remove(old)
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) obj.visible = false
    })
    root.add(buildProxy(proxyHeight(node), colors.get(node.id)?.hex ?? FALLBACK_COLOR))
    installed += 1
  }
  return installed
}

export interface ProxySyncResult {
  /** Character roots that carry a proxy after the call. */
  proxies: number
  /** Anything added, replaced, removed, hidden or restored (the caller invalidates only then). */
  changed: boolean
}

function disposeProxy(group: THREE.Object3D): void {
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh) return
    mesh.geometry.dispose()
    ;(mesh.material as THREE.Material).dispose()
  })
}

/** Every mesh under `root` that is not part of a proxy (proxies are direct children of the root). */
function forEachRealMesh(root: THREE.Object3D, fn: (mesh: THREE.Object3D) => void): void {
  for (const child of root.children) {
    if (child.name === PROXY_GROUP_NAME) continue
    child.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) fn(obj)
    })
  }
}

/** Remove the proxies of `root` and show again only the meshes the view hid; true when anything changed. */
function clearRoot(root: THREE.Object3D): boolean {
  let changed = false
  for (const old of root.children.filter((child) => child.name === PROXY_GROUP_NAME)) {
    root.remove(old)
    disposeProxy(old)
    changed = true
  }
  forEachRealMesh(root, (mesh) => {
    if (!mesh.userData[HIDDEN_MARK]) return
    mesh.visible = true
    delete mesh.userData[HIDDEN_MARK]
    changed = true
  })
  return changed
}

/**
 * Studio capsule view (D-06): `on` gives each character root of `doc` one proxy in its identity colour and hides its
 * visible meshes; `off` removes every proxy and restores only the meshes this function hid. Idempotent: a repeat call
 * with nothing changed touches nothing and returns `changed: false`.
 */
export function syncProxyFigures(scene: THREE.Object3D, doc: DirectorDocument | null, on: boolean): ProxySyncResult {
  let changed = false
  let proxies = 0
  // Gizmo duplicate ghosts clone a character root (userData included) and share its geometry: never touch them.
  const roots = scene.children.filter((child) => child.userData.isRiggedCharacter && !child.userData.isDuplicateGhost)
  const wanted = new Map<THREE.Object3D, { height: number; color: string }>()
  if (on && doc) {
    const colors = characterColors(doc)
    for (const node of doc.content.nodes ?? []) {
      if (!node.character) continue
      const root = roots.find((child) => child.name === node.id)
      if (root) wanted.set(root, { height: proxyHeight(node), color: colors.get(node.id)?.hex ?? FALLBACK_COLOR })
    }
  }
  for (const root of roots) {
    const want = wanted.get(root)
    if (!want) {
      if (clearRoot(root)) changed = true
      continue
    }
    const key = proxyKey(want.height, want.color)
    const existing = root.children.filter((child) => child.name === PROXY_GROUP_NAME)
    const keep = existing.find((proxy) => proxy.userData.proxyKey === key)
    for (const old of existing) {
      if (old === keep) continue
      root.remove(old)
      disposeProxy(old)
      changed = true
    }
    if (!keep) {
      root.add(buildProxy(want.height, want.color))
      changed = true
    }
    forEachRealMesh(root, (mesh) => {
      if (!mesh.visible) return
      mesh.visible = false
      mesh.userData[HIDDEN_MARK] = true
      changed = true
    })
    proxies += 1
  }
  return { proxies, changed }
}

/** Current proxy state of each character root (call after an evaluate); used by the export tests. */
export function probeProxyFigures(scene: THREE.Object3D, doc: DirectorDocument): ProxyFigureProbe[] {
  scene.updateMatrixWorld(true)
  const out: ProxyFigureProbe[] = []
  for (const node of doc.content.nodes ?? []) {
    if (!node.character) continue
    const root = characterRoot(scene, node.id)
    if (!root) continue
    const proxies = root.children.filter((child) => child.name === PROXY_GROUP_NAME)
    let visibleMeshes = 0
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && obj.visible && !proxies.some((proxy) => proxy === obj.parent)) visibleMeshes += 1
    })
    let proxyYawDeg: number | null = null
    if (proxies[0]) {
      const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(proxies[0].getWorldQuaternion(new THREE.Quaternion()))
      proxyYawDeg = (Math.atan2(forward.x, forward.z) * 180) / Math.PI
    }
    const colorOf = (part: string): string | null => {
      const mesh = proxies[0]?.getObjectByName(`${PROXY_GROUP_NAME}-${part}`) as THREE.Mesh | undefined
      const mat = mesh?.material as THREE.MeshStandardMaterial | undefined
      return mat ? `#${mat.color.getHexString().toUpperCase()}` : null
    }
    out.push({ nodeId: node.id, proxies: proxies.length, visibleMeshes, proxyYawDeg, bodyColor: colorOf('body'), headColor: colorOf('head') })
  }
  return out
}
