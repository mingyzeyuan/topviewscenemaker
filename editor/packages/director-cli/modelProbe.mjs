// Topview Director (10-03, D-05): model-probe renders the library cover of one GLB/GLTF in the headless page and
// returns its world bounds (Box3, skinned and Draco models included). Called by `topview-3d-cli library import`.
import { statSync } from 'node:fs'
import path from 'node:path'
import { withPage } from './render.mjs'

// Passed to the page as an argument: a literal page-side import would be crawled by stage-runtime.mjs as a Node import.
const HEADLESS_MODULE = '/node_modules/@topview/3d-builder/dist/headless/index.mjs'

async function probeInPage({ moduleUrl, modelUrl, dracoDecoderPath }) {
  const { renderModelCover } = await import(moduleUrl)
  const { bounds, blob } = await renderModelCover(modelUrl, { dracoDecoderPath })
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  return { bounds, png: String(dataUrl).slice(String(dataUrl).indexOf(',') + 1) }
}

// body = { file: absolute .glb / .gltf } -> { bounds: { min, max }, png: base64 }
export async function runModelProbe(body) {
  const file = body?.file
  if (typeof file !== 'string' || !path.isAbsolute(file) || !/\.(glb|gltf)$/i.test(file)) {
    throw new Error('MODEL_PROBE_INVALID:file')
  }
  let isFile = false
  try { isFile = statSync(file).isFile() } catch { /* missing */ }
  if (!isFile) throw new Error('MODEL_PROBE_INVALID:missing')
  return withPage(async (page, origin, warnings, network, localAssetUrls) => {
    const result = await page.evaluate(probeInPage, {
      moduleUrl: HEADLESS_MODULE,
      modelUrl: localAssetUrls.model,
      dracoDecoderPath: `${origin}/draco/`,
    })
    return { ...result, warnings, blocked: network.blocked }
  }, { localAssets: [['model', file]] })
}
