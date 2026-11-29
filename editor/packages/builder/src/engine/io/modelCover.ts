// Topview Director (10-03, D-05): the library cover. A lone model seen three-quarter (azimuth 45°, elevation 25°)
// on grey, plus its world bounds. Studio's import dialog and the headless `model-probe` command share this code, so
// CLI and Studio covers look alike.
import * as THREE from 'three'
import { AssetLoader } from './AssetLoader'
import { makeOffscreenRenderer } from './exportShared'

export interface ModelCoverOptions {
  width?: number
  height?: number
  background?: string
  dracoDecoderPath?: string
}

export interface ModelCoverResult {
  bounds: { min: [number, number, number]; max: [number, number, number] }
  blob: Blob
}

const FOV = 35
const AZIMUTH = THREE.MathUtils.degToRad(45)
const ELEVATION = THREE.MathUtils.degToRad(25)

function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('MODEL_COVER_EMPTY'))), 'image/png')
  })
}

function disposeTree(root: THREE.Object3D): void {
  root.traverse((child) => {
    const mesh = child as THREE.Mesh
    mesh.geometry?.dispose()
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
    for (const material of materials) {
      for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose()
      material.dispose()
    }
  })
}

export async function renderModelCover(url: string, options: ModelCoverOptions = {}): Promise<ModelCoverResult> {
  const width = options.width ?? 384
  const height = options.height ?? 384
  // loadGltf takes the URL itself; the media resolver is never consulted here.
  const loader = new AssetLoader((ref) => ref.sourceUrl ?? '', { dracoDecoderPath: options.dracoDecoderPath })
  const root = await loader.loadGltf(url)
  const { canvas, renderer } = makeOffscreenRenderer(width, height)
  try {
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(options.background ?? '#6b6b6b')
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2.2))
    const sun = new THREE.DirectionalLight(0xffffff, 2.0)
    sun.position.set(3, 5, 4)
    scene.add(sun)
    scene.add(root)
    // Skinned meshes measure through their bones, so the skeletons must be current before the box is taken.
    scene.updateMatrixWorld(true)
    root.traverse((child) => {
      if ((child as THREE.SkinnedMesh).isSkinnedMesh) (child as THREE.SkinnedMesh).skeleton.update()
    })
    const box = new THREE.Box3().setFromObject(root)
    if (box.isEmpty()) throw new Error('MODEL_COVER_EMPTY_BOUNDS')
    const center = box.getCenter(new THREE.Vector3())
    const radius = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 1e-3)
    const distance = (radius / Math.sin(THREE.MathUtils.degToRad(FOV / 2))) * 1.1
    const camera = new THREE.PerspectiveCamera(FOV, width / height, distance / 100, distance * 4)
    camera.position.set(
      center.x + distance * Math.cos(ELEVATION) * Math.sin(AZIMUTH),
      center.y + distance * Math.sin(ELEVATION),
      center.z + distance * Math.cos(ELEVATION) * Math.cos(AZIMUTH),
    )
    camera.lookAt(center)
    renderer.render(scene, camera)
    const blob = await toPng(canvas)
    return {
      bounds: { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] },
      blob,
    }
  } finally {
    renderer.dispose()
    renderer.forceContextLoss()
    disposeTree(root)
  }
}
