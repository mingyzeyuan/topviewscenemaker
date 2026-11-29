// Topview Director: director-export (whitebox MP4 clips, PNG tiles, contact sheets and grey plate stills rendered in
// one Chromium page)
// and export-join (MP4 concatenation by packet copy). Both run the builder's headless/directorVideo module in the page.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { assetOrigins, localAssetFiles, withPage } from './render.mjs'

const HEADLESS_MODULE = '/node_modules/@topview/3d-builder/dist/headless/index.mjs'
// Passed to the page as an argument, like HEADLESS_MODULE: a literal page-side import would be crawled by
// stage-runtime.mjs as a Node import and resolved to C:\mediaUrl.mjs (ENOENT).
const MEDIA_MODULE = '/mediaUrl.mjs'
// Relative output paths: up to 8 folders, no leading dot (so no `..`), no drive letters or backslashes.
const SAFE_FILE = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}){0,7}$/
// job.figures (D-13): how characters are drawn; a job without it (written before 04-14) gets the mannequin.
const FIGURE_MODES = ['proxy', 'mannequin']
// job.props (10-02, D-08): how props and primitives are drawn; a job without it gets textured.
const PROP_MODES = ['textured', 'clay']
const PAGE_CODE = /(EXPORT_ENCODER_UNAVAILABLE|DIRECTOR_VIDEO_JOB_INVALID:[^\n]*|EXPORT_JOIN_INVALID:[^\n]*)/

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function digest(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function invalid(reason) {
  return new Error(`DIRECTOR_VIDEO_JOB_INVALID:${reason}`)
}

function checkFile(value, where, extension, used) {
  if (typeof value !== 'string' || !SAFE_FILE.test(value) || !value.endsWith(extension)) {
    throw invalid(`${where} must be a relative ${extension} path inside the output folder`)
  }
  const key = value.toLowerCase() // Windows file names are case-insensitive
  if (used.has(key)) throw invalid(`${where} ${value} is used twice`)
  used.add(key)
}

function checkSize(item, at) {
  for (const key of ['width', 'height']) {
    const value = item[key]
    if (!Number.isInteger(value) || value < 16 || value > 4096 || value % 2) {
      throw invalid(`${at}.${key} must be an even integer 16..4096`)
    }
  }
}

// Shape of the job (DirectorVideoJob in builder headless/directorVideo.ts), checked before any browser starts.
export function validateVideoJob(job, document) {
  if (!isPlainObject(job)) throw invalid('job must be an object')
  if (job.figures !== undefined && !FIGURE_MODES.includes(job.figures)) {
    throw invalid(`job.figures must be one of ${FIGURE_MODES.join(', ')}`)
  }
  if (job.props !== undefined && !PROP_MODES.includes(job.props)) {
    throw invalid(`job.props must be one of ${PROP_MODES.join(', ')}`)
  }
  if (!Array.isArray(job.clips) || !job.clips.length) throw invalid('job.clips must be a non-empty array')
  const sheets = job.sheets ?? []
  if (!Array.isArray(sheets)) throw invalid('job.sheets must be an array')
  const nodes = Array.isArray(document?.content?.nodes) ? document.content.nodes : []
  const cameras = new Set(nodes.filter((node) => node?.type === 'camera').map((node) => node.id))
  const used = new Set()
  const tileFiles = new Set()
  for (const [c, clip] of job.clips.entries()) {
    const at = `clips[${c}]`
    if (!isPlainObject(clip)) throw invalid(`${at} must be an object`)
    checkFile(clip.file, `${at}.file`, '.mp4', used)
    checkSize(clip, at)
    if (!Number.isInteger(clip.fps) || clip.fps < 1 || clip.fps > 240) throw invalid(`${at}.fps must be an integer 1..240`)
    if (!Number.isFinite(clip.bitrate) || clip.bitrate <= 0) throw invalid(`${at}.bitrate must be a positive number`)
    if (!Number.isFinite(clip.keyFrameIntervalSeconds) || clip.keyFrameIntervalSeconds <= 0) {
      throw invalid(`${at}.keyFrameIntervalSeconds must be a positive number`)
    }
    if (!Array.isArray(clip.frames) || !clip.frames.length) throw invalid(`${at}.frames must be a non-empty array`)
    for (const [f, item] of clip.frames.entries()) {
      const where = `${at}.frames[${f}]`
      if (!isPlainObject(item) || !Number.isInteger(item.frame) || item.frame < 0) {
        throw invalid(`${where}.frame must be an integer >= 0`)
      }
      if (typeof item.cameraNodeId !== 'string' || !cameras.has(item.cameraNodeId)) {
        throw invalid(`${where}.cameraNodeId ${JSON.stringify(item.cameraNodeId)} is not a camera of the document`)
      }
      if (item.holdCameraAt !== undefined && (!Number.isInteger(item.holdCameraAt) || item.holdCameraAt < 0)) {
        throw invalid(`${where}.holdCameraAt must be an integer >= 0`)
      }
    }
    const tiles = clip.tiles ?? []
    if (!Array.isArray(tiles)) throw invalid(`${at}.tiles must be an array`)
    for (const [t, tile] of tiles.entries()) {
      const where = `${at}.tiles[${t}]`
      if (!isPlainObject(tile) || !Number.isInteger(tile.index) || tile.index < 0 || tile.index >= clip.frames.length) {
        throw invalid(`${where}.index must index ${at}.frames`)
      }
      checkFile(tile.file, `${where}.file`, '.png', used)
      if (typeof tile.label !== 'string') throw invalid(`${where}.label must be a string`)
      tileFiles.add(tile.file)
    }
  }
  const stills = job.stills ?? []
  if (!Array.isArray(stills)) throw invalid('job.stills must be an array')
  for (const [s, still] of stills.entries()) {
    const at = `stills[${s}]`
    if (!isPlainObject(still)) throw invalid(`${at} must be an object`)
    checkFile(still.file, `${at}.file`, '.png', used)
    if (!Number.isInteger(still.frame) || still.frame < 0) throw invalid(`${at}.frame must be an integer >= 0`)
    if (typeof still.cameraNodeId !== 'string' || !cameras.has(still.cameraNodeId)) {
      throw invalid(`${at}.cameraNodeId ${JSON.stringify(still.cameraNodeId)} is not a camera of the document`)
    }
    if (still.hideCharacters !== true) throw invalid(`${at}.hideCharacters must be true`)
    checkSize(still, at)
  }
  for (const [s, sheet] of sheets.entries()) {
    const at = `sheets[${s}]`
    if (!isPlainObject(sheet)) throw invalid(`${at} must be an object`)
    checkFile(sheet.file, `${at}.file`, '.png', used)
    if (typeof sheet.title !== 'string') throw invalid(`${at}.title must be a string`)
    if (!Array.isArray(sheet.tiles) || !sheet.tiles.length) throw invalid(`${at}.tiles must be a non-empty array`)
    for (const file of sheet.tiles) {
      if (!tileFiles.has(file)) throw invalid(`${at}.tiles names ${JSON.stringify(file)}, which is not a tile of the job`)
    }
  }
}

// The export folder is chosen by the caller (Python uses a temporary folder and renames it); it only has to be a
// plain absolute path.
export function resolveExportDir(outputDir, pathApi = path) {
  if (typeof outputDir !== 'string' || !outputDir.trim()) throw new Error('RENDER_OUTPUT_DIR_REQUIRED')
  if (!pathApi.isAbsolute(outputDir) || outputDir.split(/[\\/]+/).some((part) => part === '..' || part === '.')) {
    throw new Error('RENDER_OUTPUT_DIR_INVALID')
  }
  return pathApi.resolve(outputDir)
}

function pageError(error) {
  const match = PAGE_CODE.exec(error instanceof Error ? error.message : String(error))
  return match ? new Error(match[1]) : error
}

async function writeOutput(outputDir, file, buffer) {
  const target = path.join(outputDir, ...file.split('/'))
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, buffer)
}

// --- page-side functions (serialized by page.evaluate, so self-contained) ---

async function canEncodeInPage({ moduleUrl, sizes }) {
  const { canEncodeWhitebox } = await import(moduleUrl)
  const results = []
  for (const size of sizes) results.push(await canEncodeWhitebox(size.width, size.height, size.bitrate))
  return results
}

async function loadRendererInPage({ moduleUrl, mediaModuleUrl, directorDocument, fcurves, figures, props,
  publicAssetBase, dracoDecoderPath, localAssetUrls }) {
  const { createDirectorVideoRenderer } = await import(moduleUrl)
  const { resolveHeadlessMediaUrl } = await import(mediaModuleUrl)
  const renderer = createDirectorVideoRenderer({
    dracoDecoderPath,
    resolveMediaUrl: (ref) => resolveHeadlessMediaUrl(ref, publicAssetBase || '', localAssetUrls),
  })
  await renderer.load(directorDocument, fcurves, { figures, props })
  window.__directorVideo = renderer
}

async function renderClipInPage(clip) {
  const result = await window.__directorVideo.renderClip(clip)
  return {
    mp4: window.bytesToBase64(result.mp4),
    frames: result.frames,
    tiles: result.tiles.map((tile) => ({ file: tile.file, png: window.bytesToBase64(tile.png) })),
  }
}

async function renderStillsInPage(stills) {
  const result = await window.__directorVideo.renderStills(stills)
  return result.map((still) => ({ file: still.file, png: window.bytesToBase64(still.png) }))
}

// Title strip on top, tiles in rows of up to 3 with their label at the bottom; long edge capped at 1024 px.
async function composeSheetInPage({ title, tiles }) {
  const images = []
  for (const tile of tiles) {
    const image = new Image()
    image.src = `data:image/png;base64,${tile.base64}`
    await image.decode()
    images.push(image)
  }
  const width = images[0].naturalWidth
  const height = images[0].naturalHeight
  const cols = Math.min(3, images.length)
  const rows = Math.ceil(images.length / cols)
  const naturalWidth = cols * width
  const font = Math.max(14, Math.round(14 / Math.min(1, 1024 / Math.max(naturalWidth, rows * height))))
  const strip = font + 12
  const naturalHeight = strip + rows * height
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
  for (const [index, image] of images.entries()) {
    const x = (index % cols) * width
    const y = strip + Math.floor(index / cols) * height
    ctx.drawImage(image, x, y, width, height)
    ctx.fillStyle = 'rgba(0,0,0,0.8)'
    ctx.fillRect(x, y + height - strip, width, strip)
    ctx.fillStyle = '#ffffff'
    ctx.fillText(tiles[index].label, x + 6, y + height - strip / 2, width - 12)
  }
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  return window.bytesToBase64(await blob.arrayBuffer())
}

async function joinInPage({ moduleUrl, clips }) {
  const { joinMp4Clips } = await import(moduleUrl)
  const bytes = clips.map((base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)))
  const result = await joinMp4Clips(bytes)
  return { ...result, mp4: window.bytesToBase64(result.mp4) }
}

// body = { document, fcurves, job: DirectorVideoJob, outputDir, publicAssetBase, localAssets, metadata }
// Writes every clip, tile, sheet and still of the job below outputDir (paths from the job); no manifest (the caller writes it).
export async function runDirectorExport(body) {
  const job = body?.job
  validateVideoJob(job, body?.document)
  const outputDir = resolveExportDir(body.outputDir)
  const localAssets = localAssetFiles(body)
  const publicAssetBase = body.publicAssetBase || process.env.TOPVIEW3D_DIRECTOR_PUBLIC_ASSET_BASE || ''
  const labels = new Map(job.clips.flatMap((clip) => (clip.tiles ?? []).map((tile) => [tile.file, tile.label])))
  return withPage(async (page, origin, warnings, network, localAssetUrls) => {
    try {
      const sizes = job.clips.map(({ width, height, bitrate }) => ({ width, height, bitrate }))
      const encodable = await page.evaluate(canEncodeInPage, { moduleUrl: HEADLESS_MODULE, sizes })
      if (encodable.some((ok) => !ok)) throw new Error('EXPORT_ENCODER_UNAVAILABLE')
      await page.evaluate(loadRendererInPage, {
        moduleUrl: HEADLESS_MODULE,
        mediaModuleUrl: MEDIA_MODULE,
        directorDocument: body.document,
        fcurves: body.fcurves ?? null,
        figures: job.figures ?? 'mannequin',
        props: job.props ?? 'textured',
        publicAssetBase,
        dracoDecoderPath: `${origin}/draco/`,
        localAssetUrls,
      })
      await mkdir(outputDir, { recursive: true })
      const pngs = new Map()
      const clips = []
      const tiles = []
      // One evaluate per clip: only one clip's MP4 crosses the page boundary at a time.
      for (const clip of job.clips) {
        const started = Date.now()
        const rendered = await page.evaluate(renderClipInPage, clip)
        const renderMs = Date.now() - started
        const mp4 = Buffer.from(rendered.mp4, 'base64')
        await writeOutput(outputDir, clip.file, mp4)
        clips.push({
          file: clip.file, frames: rendered.frames, width: clip.width, height: clip.height, codec: 'avc',
          sizeBytes: mp4.byteLength, sha256: digest(mp4), renderMs,
        })
        for (const tile of rendered.tiles) {
          const png = Buffer.from(tile.png, 'base64')
          await writeOutput(outputDir, tile.file, png)
          pngs.set(tile.file, tile.png)
          tiles.push({ file: tile.file, sha256: digest(png) })
        }
      }
      const sheets = []
      for (const sheet of job.sheets ?? []) {
        const base64 = await page.evaluate(composeSheetInPage, {
          title: sheet.title,
          tiles: sheet.tiles.map((file) => ({ base64: pngs.get(file), label: labels.get(file) })),
        })
        const png = Buffer.from(base64, 'base64')
        await writeOutput(outputDir, sheet.file, png)
        sheets.push({ file: sheet.file, sha256: digest(png) })
      }
      // Plates (D-15): one evaluate for all stills; each PNG is the empty set at the still's size.
      const stills = []
      let stillsMs = 0
      if (job.stills?.length) {
        const started = Date.now()
        const rendered = await page.evaluate(renderStillsInPage, job.stills)
        stillsMs = Date.now() - started
        for (const [s, still] of rendered.entries()) {
          const png = Buffer.from(still.png, 'base64')
          await writeOutput(outputDir, still.file, png)
          stills.push({ file: still.file, width: job.stills[s].width, height: job.stills[s].height, sha256: digest(png) })
        }
      }
      return { ok: true, outputDir, clips, tiles, sheets, stills, stillsMs, blockedRequests: network.blocked, warnings }
    } catch (error) {
      throw pageError(error)
    }
  }, { allowedOrigins: assetOrigins(body), localAssets })
}

function joinInvalid(reason) {
  return new Error(`EXPORT_JOIN_INVALID:${reason}`)
}

function absoluteMp4(value, where) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || !/\.mp4$/i.test(value)) {
    throw joinInvalid(`${where} must be an absolute .mp4 path`)
  }
  return path.resolve(value)
}

// body = { inputs: [absolute mp4 paths], output: absolute mp4 path }. Concatenates the clips by packet copy in a
// page (no re-encode); audio is copied only when every input has the same audio format, otherwise the result is
// video-only and carries a JOIN_AUDIO_DROPPED warning.
export async function runExportJoin(body) {
  const inputs = body?.inputs
  if (!Array.isArray(inputs) || !inputs.length) throw joinInvalid('inputs must be a non-empty list')
  const files = inputs.map((file, index) => absoluteMp4(file, `inputs[${index}]`))
  const output = absoluteMp4(body?.output, 'output')
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)
  if (files.some((file) => same(file, output))) throw joinInvalid('output must not be one of the inputs')
  const clips = []
  for (const [index, file] of files.entries()) {
    try {
      clips.push((await readFile(file)).toString('base64'))
    } catch {
      throw joinInvalid(`inputs[${index}] cannot be read`)
    }
  }
  const joined = await withPage(async (page) => {
    try {
      return await page.evaluate(joinInPage, { moduleUrl: HEADLESS_MODULE, clips })
    } catch (error) {
      throw pageError(error)
    }
  })
  await mkdir(path.dirname(output), { recursive: true })
  await writeFile(output, Buffer.from(joined.mp4, 'base64'))
  return {
    ok: true,
    file: output,
    frames: joined.frames,
    seconds: joined.seconds,
    audio: joined.audio,
    warnings: joined.audio === 'dropped' ? [{ code: 'JOIN_AUDIO_DROPPED', reason: joined.reason }] : [],
  }
}
