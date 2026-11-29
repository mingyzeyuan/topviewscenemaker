// Topview Director: per-cut review sheets (first/middle/last frame of each cut, one Chromium page).
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { activeCutSequence, formatPromptRange, formatPromptSeconds, framesToSeconds } from '@topview/3d-builder/evaluate'
import { assetOrigins, localAssetFiles, resolveOutputDir, resolveRenderSize, withPage } from './render.mjs'

const SHOT_TITLE_FIELDS = ['size', 'move', 'angle']

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Pure: which frames each cut shows and how its tiles are labelled (D-13). Throws on an
// empty cut list or an unknown cut id; the Python caller maps these to error codes.
export function buildReviewPlan(document, { cutIds } = {}) {
  const sequence = activeCutSequence(document)
  const clips = Array.isArray(sequence?.clips) ? sequence.clips : []
  if (!clips.length) throw new Error('DIRECTOR_NO_CUTS')
  const fps = Math.max(1, Math.round(Number(document?.content?.timeline?.fps) || 24))
  let selected = clips
  if (Array.isArray(cutIds) && cutIds.length) {
    for (const id of cutIds) {
      if (!clips.some((clip) => clip.id === id)) throw new Error(`DIRECTOR_CUT_NOT_FOUND:${id}`)
    }
    selected = clips.filter((clip) => cutIds.includes(clip.id))
  }
  const nodes = Array.isArray(document?.content?.nodes) ? document.content.nodes : []
  const cuts = selected.map((clip) => {
    const camera = nodes.find((node) => node.id === clip.cameraNodeId)
    const cameraName = (typeof camera?.name === 'string' && camera.name.trim()) ? camera.name : clip.cameraNodeId
    const frameStart = clip.sourceFrameStart
    const frameEnd = clip.sourceFrameEnd
    const prompt = formatPromptRange({ frameStart, frameEnd }, fps)
    const shot = isPlainObject(clip.director?.shot) ? clip.director.shot : null
    const notes = shot ? SHOT_TITLE_FIELDS.map((field) => shot[field]).filter(Boolean) : []
    const title = [clip.id, cameraName, prompt, ...(notes.length ? [notes.join(', ')] : [])].join(' · ')
    const picks = [...new Set([frameStart, Math.floor((frameStart + frameEnd) / 2), frameEnd])]
    const frames = picks.map((frame) => {
      const seconds = framesToSeconds(frame, fps)
      return { frame, seconds, label: `${clip.id} · ${cameraName} · ${formatPromptSeconds(seconds)} (${frame}f)` }
    })
    return { cutId: clip.id, cameraNodeId: clip.cameraNodeId, cameraName, frameStart, frameEnd, prompt, shot, title, frames }
  })
  return { fps, sequenceId: sequence.id, cuts }
}

function digest(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

// Cut ids become file names; anything outside [A-Za-z0-9_-] is replaced and clashes get a suffix.
function fileStems(cuts) {
  const used = new Set()
  return cuts.map((cut, index) => {
    let stem = `cut-${String(cut.cutId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100)}`
    if (used.has(stem)) stem = `${stem}-${index}`
    used.add(stem)
    return stem
  })
}

// Runs in the page: renders every planned frame from its cut's camera with ONE renderer and
// composes one sheet per cut (header strip with the cut title, one row of up to 3 labelled tiles).
async function renderReviewInPage({ plan, directorDocument, fcurves, width, height, publicAssetBase, dracoDecoderPath,
  localAssetUrls }) {
  async function composeSheet(title, tiles) {
    const cols = Math.max(1, tiles.length)
    const naturalWidth = cols * width
    // Font size in tile pixels, chosen so the label is ~14 px after the sheet is scaled down.
    const font = Math.max(14, Math.round(14 / Math.min(1, 1024 / Math.max(naturalWidth, height))))
    const strip = font + 12
    const naturalHeight = strip + height
    // Long edge capped at 1024 px so the sheet stays cheap to persist and to read back.
    const scale = Math.min(1, 1024 / Math.max(naturalWidth, naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    ctx.scale(canvas.width / naturalWidth, canvas.height / naturalHeight)
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, naturalWidth, naturalHeight)
    ctx.font = `${font}px sans-serif`
    ctx.textBaseline = 'middle'
    ctx.fillStyle = '#ffffff'
    ctx.fillText(title, 8, strip / 2, naturalWidth - 16)
    for (const [index, tile] of tiles.entries()) {
      const image = new Image()
      image.src = `data:image/png;base64,${tile.base64}`
      await image.decode()
      const x = index * width
      ctx.drawImage(image, x, strip, width, height)
      ctx.fillStyle = 'rgba(0,0,0,0.8)'
      ctx.fillRect(x, strip + height - strip, width, strip)
      ctx.fillStyle = '#ffffff'
      ctx.fillText(tile.label, x + 6, strip + height - strip / 2, width - 12)
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
    return window.bytesToBase64(await blob.arrayBuffer())
  }

  const renderer = await window.createDirectorRenderer({
    document: directorDocument, fcurves, width, height, publicAssetBase, dracoDecoderPath, localAssetUrls,
  })
  try {
    const cuts = []
    for (const cut of plan.cuts) {
      const tiles = []
      for (const item of cut.frames) {
        const blob = await renderer.renderFrame(item.frame, { cameraId: cut.cameraNodeId })
        const buffer = await blob.arrayBuffer()
        tiles.push({ frame: item.frame, label: item.label, base64: window.bytesToBase64(buffer), bytes: buffer.byteLength })
      }
      cuts.push({ cutId: cut.cutId, tiles, sheet: await composeSheet(cut.title, tiles) })
    }
    return cuts
  } finally {
    renderer.dispose()
  }
}

// body = { document, fcurves, sceneSequence, outputDir, width?, height?, cutIds?, localAssets, publicAssetBase, metadata? }
// Writes cut-<id>-f<frame>.png, cut-<id>.png and render.json (kind director-review) into outputDir.
export async function runDirectorReview(body) {
  const plan = buildReviewPlan(body?.document, { cutIds: body?.cutIds })
  const outputDir = resolveOutputDir(body.outputDir)
  const { width, height } = resolveRenderSize(body)
  await mkdir(outputDir, { recursive: true })
  const localAssets = localAssetFiles(body)
  const publicAssetBase = body.publicAssetBase || process.env.TOPVIEW3D_DIRECTOR_PUBLIC_ASSET_BASE || ''
  return withPage(async (page, origin, warnings, network, localAssetUrls) => {
    const rendered = await page.evaluate(renderReviewInPage, {
      plan,
      directorDocument: body.document,
      fcurves: body.fcurves ?? null,
      width,
      height,
      publicAssetBase,
      dracoDecoderPath: `${origin}/draco/`,
      localAssetUrls,
    })
    const stems = fileStems(plan.cuts)
    const cuts = []
    let blank = false
    for (const [index, cut] of plan.cuts.entries()) {
      const output = rendered[index]
      const frames = []
      for (const [tileIndex, tile] of output.tiles.entries()) {
        if (tile.bytes < 256) blank = true
        const buffer = Buffer.from(tile.base64, 'base64')
        const file = path.join(outputDir, `${stems[index]}-f${tile.frame}.png`)
        await writeFile(file, buffer)
        const planned = cut.frames[tileIndex]
        frames.push({
          frame: tile.frame, seconds: planned.seconds, label: planned.label,
          path: file, sha256: digest(buffer), sizeBytes: buffer.byteLength,
        })
      }
      const sheetBuffer = Buffer.from(output.sheet, 'base64')
      const sheetFile = path.join(outputDir, `${stems[index]}.png`)
      await writeFile(sheetFile, sheetBuffer)
      cuts.push({
        cutId: cut.cutId,
        cameraNodeId: cut.cameraNodeId,
        cameraName: cut.cameraName,
        title: cut.title,
        sheet: { path: sheetFile, sha256: digest(sheetBuffer), sizeBytes: sheetBuffer.byteLength },
        frames,
      })
    }
    const manifestFile = path.join(outputDir, 'render.json')
    const first = cuts[0].sheet
    // frames/contactSheet keep the upstream render.json shape, so `renders list` / `renders show` work unchanged.
    await writeFile(manifestFile, `${JSON.stringify({
      version: 1,
      kind: 'director-review',
      runId: path.basename(outputDir),
      createdAt: new Date().toISOString(),
      width,
      height,
      cameraNodeId: null,
      sceneSequence: body.sceneSequence,
      frames: cuts.flatMap((cut) => cut.frames.map((frame) => ({
        frame: frame.frame,
        cutId: cut.cutId,
        cameraNodeId: cut.cameraNodeId,
        file: path.basename(frame.path),
        sha256: frame.sha256,
        sizeBytes: frame.sizeBytes,
        mimeType: 'image/png',
      }))),
      contactSheet: { file: path.basename(first.path), sha256: first.sha256, sizeBytes: first.sizeBytes, mimeType: 'image/png' },
      cuts: cuts.map((cut) => ({
        cutId: cut.cutId,
        cameraNodeId: cut.cameraNodeId,
        cameraName: cut.cameraName,
        title: cut.title,
        sheet: { file: path.basename(cut.sheet.path), sha256: cut.sheet.sha256 },
        frames: cut.frames.map((frame) => frame.frame),
      })),
      blank,
      blockedRequests: network.blocked,
      ...(isPlainObject(body.metadata) ? { metadata: body.metadata } : {}),
    }, null, 2)}\n`)
    return {
      outputDir,
      manifest: manifestFile,
      sceneSequence: body.sceneSequence,
      cuts,
      blank,
      blockedRequests: network.blocked,
      warnings,
    }
  }, { allowedOrigins: assetOrigins(body), localAssets })
}
