// Topview Director: waypoint paths drawn on the floor (D-03, PATH-04). One line per path in the character's
// identity colour; the selected character's path is brighter, drawn above the others and gets a flat floor ribbon
// (WebGL lines are 1 px). Everything is on EDITOR_LAYER, so camera previews and exports never show it. The host is
// reached through `pathGuideHostOf(engine)`: the runtime Stage has a public `scene` and `invalidate()`, the
// DirectorEngine interface does not, and no upstream engine file is edited for it.
import * as THREE from 'three'
import { EDITOR_LAYER } from '../core/Layers'

export interface PathGuideHost {
  scene: { add(o: unknown): unknown; remove(o: unknown): unknown }
  invalidate(): void
}

/** The fields of a `PathView` (evaluate/director/studio/pathView.ts) the guide draws. */
export interface PathGuideView {
  clipId: string
  nodeId: string
  color: string
  points: [number, number, number][]
}

const RIBBON_WIDTH = 0.06
const ORDER = { line: 16, selectedLine: 18, ribbon: 17 } as const
const OPACITY = { line: 0.6, selected: 1, ribbon: 0.55 } as const

const isFn = (v: unknown): boolean => typeof v === 'function'

/** The engine object as a path guide host, or null when it lacks `scene.add/remove` or `invalidate()`. */
export function pathGuideHostOf(engine: unknown): PathGuideHost | null {
  if (!engine || typeof engine !== 'object') return null
  const e = engine as { scene?: unknown; invalidate?: unknown }
  const scene = e.scene as { add?: unknown; remove?: unknown } | null | undefined
  if (!scene || typeof scene !== 'object' || !isFn(scene.add) || !isFn(scene.remove) || !isFn(e.invalidate)) return null
  return engine as PathGuideHost
}

interface Entry {
  line: THREE.Line
  ribbon: THREE.Mesh | null
  points: PathGuideView['points']
}

/** Flat strip of quads along the points on the floor plane, RIBBON_WIDTH wide. */
function ribbonGeometry(points: PathGuideView['points']): THREE.BufferGeometry {
  const half = RIBBON_WIDTH / 2
  const verts: number[] = []
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, ay, az] = points[i]
    const [bx, , bz] = points[i + 1]
    const len = Math.hypot(bx - ax, bz - az)
    if (len < 1e-9) continue
    const nx = (-(bz - az) / len) * half
    const nz = ((bx - ax) / len) * half
    verts.push(
      ax + nx, ay, az + nz, ax - nx, ay, az - nz, bx + nx, ay, bz + nz,
      bx + nx, ay, bz + nz, ax - nx, ay, az - nz, bx - nx, ay, bz - nz,
    )
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3))
  return g
}

function lineGeometry(points: PathGuideView['points']): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3))
  return g
}

export class DirectorPathGuide {
  private readonly root = new THREE.Group()
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly host: PathGuideHost) {
    this.root.name = '__director_path_guide__'
    this.root.layers.set(EDITOR_LAYER)
    host.scene.add(this.root)
  }

  update(views: readonly PathGuideView[], opts: { selectedNodeId: string | null; visible: boolean }): void {
    const keep = new Set<string>()
    for (const view of views) {
      if (view.points.length < 2) continue
      keep.add(view.clipId)
      const selected = opts.selectedNodeId !== null && view.nodeId === opts.selectedNodeId
      const entry = this.entry(view)
      if (entry.points !== view.points) {
        entry.line.geometry.dispose()
        entry.line.geometry = lineGeometry(view.points)
        entry.points = view.points
        this.dropRibbon(entry)
      }
      const mat = entry.line.material as THREE.LineBasicMaterial
      mat.color.set(view.color)
      mat.opacity = selected ? OPACITY.selected : OPACITY.line
      entry.line.renderOrder = selected ? ORDER.selectedLine : ORDER.line
      if (selected && !entry.ribbon) entry.ribbon = this.addRibbon(view)
      if (!selected) this.dropRibbon(entry)
      if (entry.ribbon) (entry.ribbon.material as THREE.MeshBasicMaterial).color.set(view.color)
    }
    for (const [clipId, entry] of this.entries) {
      if (keep.has(clipId)) continue
      this.dropRibbon(entry)
      this.root.remove(entry.line)
      entry.line.geometry.dispose()
      ;(entry.line.material as THREE.Material).dispose()
      this.entries.delete(clipId)
    }
    this.root.visible = opts.visible
    this.host.invalidate()
  }

  dispose(): void {
    for (const entry of this.entries.values()) {
      this.dropRibbon(entry)
      entry.line.geometry.dispose()
      ;(entry.line.material as THREE.Material).dispose()
    }
    this.entries.clear()
    this.root.clear()
    this.host.scene.remove(this.root)
    this.host.invalidate()
  }

  private entry(view: PathGuideView): Entry {
    const hit = this.entries.get(view.clipId)
    if (hit) return hit
    const mat = new THREE.LineBasicMaterial({ color: view.color, transparent: true, opacity: OPACITY.line, depthTest: false })
    const line = new THREE.Line(lineGeometry(view.points), mat)
    line.name = `__director_path__:${view.clipId}`
    line.layers.set(EDITOR_LAYER)
    this.root.add(line)
    const entry: Entry = { line, ribbon: null, points: view.points }
    this.entries.set(view.clipId, entry)
    return entry
  }

  private addRibbon(view: PathGuideView): THREE.Mesh {
    const mat = new THREE.MeshBasicMaterial({
      color: view.color,
      transparent: true,
      opacity: OPACITY.ribbon,
      depthTest: false,
      side: THREE.DoubleSide,
    })
    const ribbon = new THREE.Mesh(ribbonGeometry(view.points), mat)
    ribbon.name = `__director_path_ribbon__:${view.clipId}`
    ribbon.renderOrder = ORDER.ribbon
    ribbon.layers.set(EDITOR_LAYER)
    this.root.add(ribbon)
    return ribbon
  }

  private dropRibbon(entry: Entry): void {
    if (!entry.ribbon) return
    this.root.remove(entry.ribbon)
    entry.ribbon.geometry.dispose()
    ;(entry.ribbon.material as THREE.Material).dispose()
    entry.ribbon = null
  }
}
