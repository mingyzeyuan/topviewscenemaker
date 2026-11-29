// Topview Director: director-export whitebox video (EXP-01, H3-02), proxy figures (EXP-06, D-13) and export-join (H3-03).
// Job validation always runs; render tests need Playwright Chromium with H.264 WebCodecs and skip with the reason.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { after } from 'node:test'
import { createFrameSnapshot, evaluateFrame, sceneFromDocument } from '@topview/3d-builder/evaluate'
import { runDirector } from '../director.mjs'
import { runDirectorExport, runExportJoin, validateVideoJob } from '../directorExport.mjs'
import { withPage } from '../render.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '../../../..')
const fixtureFile = join(repo, 'agent/topview_3d_cli/contracts/director-v1/fixtures/director-export-scene.json')
const builtinRoot = join(repo, 'builtin-assets')
// Mediabunny reads the MP4s back in Node (demux only, no decode); it is the builder's dependency.
const M = createRequire(join(here, '../../builder/package.json'))('mediabunny')
const HEADLESS = '/node_modules/@topview/3d-builder/dist/headless/index.mjs'

const document = JSON.parse(readFileSync(fixtureFile, 'utf8'))
const localAssets = Object.fromEntries(JSON.parse(readFileSync(join(builtinRoot, 'manifest.json'), 'utf8')).assets
  .filter((entry) => entry.kind === 'character' || entry.kind === 'prop')
  .map((entry) => [String(entry.key).replace(/^\/+/, '').split('?')[0], join(builtinRoot, entry.file)]))

async function chromiumGate() {
  const { chromium } = await import('playwright')
  if (!existsSync(chromium.executablePath())) return 'Playwright Chromium is not installed'
  const ok = await withPage((page) => page.evaluate(async (url) => (await import(url)).canEncodeWhitebox(1376, 768), HEADLESS))
  return ok ? null : 'this Chromium cannot encode H.264 (canEncodeWhitebox(1376, 768) is false)'
}
const skipVideo = await chromiumGate()
const video = { skip: skipVideo ?? false }

const temp = mkdtempSync(join(tmpdir(), 'tvd-export-video-'))
after(() => rmSync(temp, { recursive: true, force: true }))

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const span = (start, end, cameraNodeId, extra = {}) =>
  Array.from({ length: end - start + 1 }, (_, i) => ({ frame: start + i, cameraNodeId, ...extra }))

function clip(file, frames, { tiles = [], width = 1376, height = 768, fps = 24 } = {}) {
  return { file, width, height, fps, bitrate: 8_000_000, keyFrameIntervalSeconds: 1, frames, tiles }
}

function payload(job, outputDir) {
  return { document, fcurves: null, job, outputDir, publicAssetBase: '', localAssets, metadata: { test: true } }
}

async function mp4Info(file) {
  const input = new M.Input({ source: new M.BufferSource(readFileSync(file)), formats: M.ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  const stats = await track.computePacketStats()
  const audio = await input.getPrimaryAudioTrack()
  return {
    codec: track.codec,
    width: track.codedWidth,
    height: track.codedHeight,
    packets: stats.packetCount,
    seconds: await track.computeDuration(),
    audio: audio ? { codec: audio.codec, seconds: await audio.computeDuration(), sampleRate: audio.sampleRate } : null,
  }
}

// Job A: a 48-frame clip through the follow camera (c1), a 24-frame clip through the wide (c2), a short clip at the
// bundle size (1366x768), and one sheet over three tiles from two clips.
const JOB_A = {
  clips: [
    clip('segments/01/whitebox.mp4', span(0, 47, 'cam_follow'), {
      tiles: [{ index: 0, file: 'segments/01/f0.png', label: 'c1 f0' }, { index: 47, file: 'segments/01/f47.png', label: 'c1 f47' }],
    }),
    clip('segments/02/whitebox.mp4', span(144, 167, 'cam_master'), {
      tiles: [{ index: 0, file: 'segments/02/f0.png', label: 'c2 f0' }],
    }),
    clip('whitebox.mp4', span(0, 11, 'cam_follow'), { width: 1366, height: 768 }),
  ],
  sheets: [{ file: 'sheets/a.png', title: 'job A', tiles: ['segments/01/f0.png', 'segments/01/f47.png', 'segments/02/f0.png'] }],
}

test('job validation: refuses bad jobs before launching a browser', async () => {
  const good = () => structuredClone(JOB_A)
  const cases = [
    ['no clips', (job) => { job.clips = [] }],
    ['frame without camera', (job) => { delete job.clips[0].frames[3].cameraNodeId }],
    ['odd width', (job) => { job.clips[0].width = 1375 }],
    ['zero fps', (job) => { job.clips[0].fps = 0 }],
    ['negative fps', (job) => { job.clips[0].fps = -24 }],
    ['empty frame list', (job) => { job.clips[1].frames = [] }],
    ['escaping file', (job) => { job.clips[0].file = '../escape.mp4' }],
    ['absolute file', (job) => { job.clips[0].file = 'C:/x/whitebox.mp4' }],
    ['tile index out of range', (job) => { job.clips[1].tiles[0].index = 24 }],
    ['duplicate file', (job) => { job.clips[1].file = 'segments/01/whitebox.mp4' }],
    ['sheet names an unknown tile', (job) => { job.sheets[0].tiles.push('segments/09/f0.png') }],
    ['unknown camera', (job) => { job.clips[0].frames[0].cameraNodeId = 'cam_missing' }],
    ['camera id of a character', (job) => { job.clips[0].frames[0].cameraNodeId = 'tietou_liu' }],
    ['bad hold frame', (job) => { job.clips[0].frames[0].holdCameraAt = -1 }],
    ['unknown figures', (job) => { job.figures = 'capsule' }],
    ['figures not a string', (job) => { job.figures = true }],
  ]
  for (const [name, mutate] of cases) {
    const job = good()
    mutate(job)
    assert.throws(() => validateVideoJob(job, document), /^Error: DIRECTOR_VIDEO_JOB_INVALID:/, name)
    const outputDir = join(temp, `invalid-${name.replace(/\W+/g, '-')}`)
    await assert.rejects(runDirectorExport(payload(job, outputDir)), /^Error: DIRECTOR_VIDEO_JOB_INVALID:/, name)
    assert.equal(existsSync(outputDir), false, `${name}: nothing written`)
  }
  assert.doesNotThrow(() => validateVideoJob(good(), document))
  for (const figures of ['proxy', 'mannequin']) assert.doesNotThrow(() => validateVideoJob({ ...good(), figures }, document))
  await assert.rejects(runDirectorExport(payload(good(), 'relative/out')), /RENDER_OUTPUT_DIR_INVALID/)
})

let runA = null

test('render: frame-exact H.264 clips at the requested size, tiles and a sheet', video, async (t) => {
  const outputDir = join(temp, 'a1')
  const started = Date.now()
  const result = await runDirectorExport(payload(JOB_A, outputDir))
  const ms = Date.now() - started
  assert.equal(result.ok, true)
  assert.deepEqual(result.blockedRequests, [])
  assert.deepEqual(result.clips.map((c) => [c.file, c.frames, c.width, c.height, c.codec]), [
    ['segments/01/whitebox.mp4', 48, 1376, 768, 'avc'],
    ['segments/02/whitebox.mp4', 24, 1376, 768, 'avc'],
    ['whitebox.mp4', 12, 1366, 768, 'avc'],
  ])
  const first = await mp4Info(join(outputDir, 'segments/01/whitebox.mp4'))
  assert.deepEqual(first, { codec: 'avc', width: 1376, height: 768, packets: 48, seconds: 2, audio: null })
  const second = await mp4Info(join(outputDir, 'segments/02/whitebox.mp4'))
  assert.equal(second.packets, 24)
  assert.equal(second.seconds, 1)
  const bundle = await mp4Info(join(outputDir, 'whitebox.mp4'))
  assert.deepEqual([bundle.width, bundle.height, bundle.packets], [1366, 768, 12])
  assert.equal(result.clips[0].sizeBytes > 1000, true)
  assert.deepEqual(result.tiles.map((tile) => tile.file), ['segments/01/f0.png', 'segments/01/f47.png', 'segments/02/f0.png'])
  for (const tile of result.tiles) {
    const file = join(outputDir, tile.file)
    assert.equal(sha(file), tile.sha256)
    assert.deepEqual([...readFileSync(file).subarray(1, 4)], [0x50, 0x4e, 0x47])
  }
  // The follow camera moves with 铁头刘 over 2 s: the first and last tile differ.
  assert.notEqual(result.tiles[0].sha256, result.tiles[1].sha256)
  assert.deepEqual(result.sheets.map((sheet) => sheet.file), ['sheets/a.png'])
  assert.equal(sha(join(outputDir, 'sheets/a.png')), result.sheets[0].sha256)
  const frames = result.clips.reduce((sum, c) => sum + c.frames, 0)
  t.diagnostic(`job A: ${frames} frames in ${ms} ms total; per clip ms/frame ${result.clips.map((c) => (c.renderMs / c.frames).toFixed(1)).join(', ')}`)
  runA = { outputDir, result }
})

test('render: the same job twice gives identical tile PNGs', video, async () => {
  assert.ok(runA, 'first run is needed')
  const result = await runDirectorExport(payload(JOB_A, join(temp, 'a2')))
  assert.deepEqual(result.tiles, runA.result.tiles)
})

test('render: pad frames hold the camera of holdCameraAt; without the hold the camera snaps back', video, async () => {
  const held = [...span(350, 359, 'cam_cu_zhang'), ...span(360, 365, 'cam_cu_zhang', { holdCameraAt: 359 })]
  const tiles = (dir) => [{ index: 9, file: `${dir}/f9.png`, label: 'f359' }, { index: 15, file: `${dir}/f15.png`, label: 'f365' }]
  const job = {
    clips: [
      clip('hold/whitebox.mp4', held, { tiles: tiles('hold') }),
      clip('free/whitebox.mp4', span(350, 365, 'cam_cu_zhang'), { tiles: tiles('free') }),
    ],
    sheets: [],
  }
  const result = await runDirectorExport(payload(job, join(temp, 'hold')))
  const hash = Object.fromEntries(result.tiles.map((tile) => [tile.file, tile.sha256]))
  assert.equal(hash['hold/f9.png'], hash['hold/f15.png'], 'held pad frame equals the last cut frame')
  assert.notEqual(hash['free/f9.png'], hash['free/f15.png'], 'without the hold the camera leaves the push-in pose')
  assert.equal(hash['hold/f9.png'], hash['free/f9.png'])
  assert.deepEqual(result.clips.map((c) => c.frames), [16, 16])
})

test('render: D-18 the follow camera holds its move end pose after the cut; without the hold clip it jumps back', video, async () => {
  // move-sync writes the hold of c1 (cam_follow 0..143, no later clip on that camera -> 144..359)
  const synced = runDirector({ command: 'edit', document: structuredClone(document), fcurves: null, edits: [{ op: 'move-sync' }] })
  assert.equal(synced.ok, true, JSON.stringify(synced))
  assert.ok(synced.holds.written.includes('phase31_camera__c_c1__hold'), JSON.stringify(synced.holds))
  const still = structuredClone(synced.document)
  // characters stand still, so only the camera can differ between the two frames
  const anim = still.content.timeline.animation
  for (const key of ['motionClips', 'pathMotionClips', 'waypointPathClips']) if (Array.isArray(anim[key])) anim[key] = []
  const hold = anim.cameraMotionClips.find((c) => c.id === 'phase31_camera__c_c1__hold')
  assert.deepEqual([hold.frameStart, hold.frameEnd, hold.target.nodeId], [144, 359, 'cam_follow'])
  const bare = structuredClone(still)
  bare.content.timeline.animation.cameraMotionClips = anim.cameraMotionClips.filter((c) => c.id !== hold.id)
  const frames = [{ frame: 143, cameraNodeId: 'cam_follow' }, { frame: 200, cameraNodeId: 'cam_follow' }]
  const job = (dir) => ({
    clips: [clip(`${dir}/whitebox.mp4`, frames, { tiles: [{ index: 0, file: `${dir}/f143.png`, label: 'f143' }, { index: 1, file: `${dir}/f200.png`, label: 'f200' }] })],
    sheets: [],
  })
  const hash = async (doc, dir) => {
    const result = await runDirectorExport({ ...payload(job(dir), join(temp, `d18-${dir}`)), document: doc })
    return Object.fromEntries(result.tiles.map((tile) => [tile.file, tile.sha256]))
  }
  const held = await hash(still, 'held')
  assert.equal(held['held/f143.png'], held['held/f200.png'], 'inside the hold the camera shows the move end pose')
  const jumped = await hash(bare, 'bare')
  assert.equal(jumped['bare/f143.png'], held['held/f143.png'])
  assert.notEqual(jumped['bare/f143.png'], jumped['bare/f200.png'], 'without the hold the camera jumps back to its placed pose')
})

test('render: an H.264 size the encoder refuses fails with EXPORT_ENCODER_UNAVAILABLE and writes nothing', video, async () => {
  const outputDir = join(temp, 'too-big')
  const job = { clips: [clip('whitebox.mp4', span(0, 1, 'cam_follow'), { width: 4096, height: 4096 })], sheets: [] }
  await assert.rejects(runDirectorExport(payload(job, outputDir)), /^Error: EXPORT_ENCODER_UNAVAILABLE$/)
  assert.equal(existsSync(outputDir), false)
})

// ---- proxy figures (D-13)

// Page-side probe: loads the fixture with the given figures and reports each character at each frame (in order).
async function probeFigures(figures, frames, doc = document) {
  return withPage((page, origin, _warnings, _network, localAssetUrls) => page.evaluate(async (args) => {
    const { createDirectorVideoRenderer } = await import(args.moduleUrl)
    const { resolveHeadlessMediaUrl } = await import('/mediaUrl.mjs')
    const renderer = createDirectorVideoRenderer({
      dracoDecoderPath: args.draco,
      resolveMediaUrl: (ref) => resolveHeadlessMediaUrl(ref, '', args.localAssetUrls),
    })
    await renderer.load(args.document, null, { figures: args.figures })
    const out = args.frames.map((frame) => ({ frame, figures: renderer.probeFigures(frame) }))
    renderer.dispose()
    return out
  }, { moduleUrl: HEADLESS, draco: `${origin}/draco/`, localAssetUrls, document: doc, figures, frames }),
  { localAssets: Object.entries(localAssets) })
}

function evaluatedRoot(nodeId, frame) {
  const snapshot = createFrameSnapshot()
  const scene = sceneFromDocument(document, { fcurves: null })
  evaluateFrame(scene, frame, snapshot)
  const at = structuredClone(snapshot.transforms.get(nodeId))
  evaluateFrame(scene, frame + 1, snapshot)
  const next = snapshot.transforms.get(nodeId)
  const travelYawDeg = (Math.atan2(next.position.x - at.position.x, next.position.z - at.position.z) * 180) / Math.PI
  return { yawDeg: at.rotation.y, travelYawDeg }
}

const yawGap = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180)

test('proxy: every character gets one t3d-proxy and no visible skinned mesh, across evaluated frames', video, async () => {
  const probes = await probeFigures('proxy', [0, 90, 250, 359, 0])
  for (const { frame, figures } of probes) {
    assert.deepEqual(figures.map((f) => f.nodeId), ['tietou_liu', 'zhanggui'], `frame ${frame}`)
    for (const f of figures) {
      assert.equal(f.proxies, 1, `${f.nodeId} frame ${frame}`)
      assert.equal(f.visibleMeshes, 0, `${f.nodeId} frame ${frame}: skinned meshes stay hidden`)
    }
  }
  const mannequin = await probeFigures('mannequin', [0])
  for (const f of mannequin[0].figures) {
    assert.equal(f.proxies, 0)
    assert.ok(f.visibleMeshes > 0, `${f.nodeId} mannequin is drawn`)
    assert.equal(f.proxyYawDeg, null)
    assert.deepEqual([f.bodyColor, f.headColor], [null, null])
  }
})

test('proxy colour (D-09): body and head take the resolved identity colour, a pinned colour wins', video, async () => {
  const [probe] = await probeFigures('proxy', [0])
  assert.deepEqual(probe.figures.map((f) => [f.nodeId, f.bodyColor, f.headColor]), [
    ['tietou_liu', '#1F5FE0', '#1F5FE0'],
    ['zhanggui', '#D92B2B', '#D92B2B'],
  ])
  const pinned = structuredClone(document)
  const zhang = pinned.content.nodes.find((n) => n.id === 'zhanggui')
  zhang.director = { ...zhang.director, color: { hex: '#1E9E46', name: 'green' } }
  const [green] = await probeFigures('proxy', [0], pinned)
  assert.deepEqual(green.figures.map((f) => f.bodyColor), ['#1F5FE0', '#1E9E46'])
})

test('proxy nose: the world yaw of t3d-proxy equals the evaluated root yaw (travel direction) on the walk', video,
  async (t) => {
    const frames = [30, 90, 250]
    const probes = await probeFigures('proxy', frames)
    for (const { frame, figures } of probes) {
      const liu = figures.find((f) => f.nodeId === 'tietou_liu')
      const root = evaluatedRoot('tietou_liu', frame)
      t.diagnostic(`frame ${frame}: proxy ${liu.proxyYawDeg.toFixed(2)} root ${root.yawDeg.toFixed(2)} travel ${root.travelYawDeg.toFixed(2)}`)
      assert.ok(yawGap(liu.proxyYawDeg, root.yawDeg) <= 0.5, `frame ${frame}: proxy ${liu.proxyYawDeg} vs root ${root.yawDeg}`)
      assert.ok(yawGap(root.yawDeg, root.travelYawDeg) <= 2, `frame ${frame}: walking along the path`)
    }
    // the walk turns: the nose reads two different directions
    assert.ok(yawGap(probes[0].figures[0].proxyYawDeg, probes[2].figures[0].proxyYawDeg) > 90)
  })

test('proxy render: deterministic tiles that differ from the mannequin at the same frames', video, async () => {
  const job = (figures) => ({
    figures,
    clips: [clip('fig/whitebox.mp4', span(0, 11, 'cam_follow'), {
      tiles: [{ index: 0, file: 'fig/f0.png', label: 'f0' }, { index: 11, file: 'fig/f11.png', label: 'f11' }],
    })],
    sheets: [{ file: 'fig/sheet.png', title: figures, tiles: ['fig/f0.png', 'fig/f11.png'] }],
  })
  const first = await runDirectorExport(payload(job('proxy'), join(temp, 'proxy-1')))
  const second = await runDirectorExport(payload(job('proxy'), join(temp, 'proxy-2')))
  const mannequin = await runDirectorExport(payload(job('mannequin'), join(temp, 'mannequin')))
  assert.deepEqual(second.tiles, first.tiles)
  assert.deepEqual(second.sheets, first.sheets)
  for (const [i, tile] of first.tiles.entries()) assert.notEqual(tile.sha256, mannequin.tiles[i].sha256, tile.file)
  // a job without figures is the mannequin (jobs written before 04-14)
  const legacy = await runDirectorExport(payload({ ...job('mannequin'), figures: undefined }, join(temp, 'legacy')))
  assert.deepEqual(legacy.tiles, mannequin.tiles)
})

// ---- editor helpers (04-15 deferred: grid lines on the set floor)

// The fixture's cameras over one 40 x 40 m floor box, so the lower 40 % of the cam_master frame is floor only.
function floorDocument(floorTop, groundOpacity) {
  const doc = structuredClone(document)
  const animation = doc.content.timeline.animation
  doc.content.nodes = doc.content.nodes.filter((node) => node.type === 'camera')
  for (const key of ['motionClips', 'pathMotionClips', 'scriptClips', 'waypointPathClips']) animation[key] = []
  doc.content.environment.display.groundOpacity = groundOpacity
  doc.content.nodes.push({
    id: 'floor', name: '地板', type: 'primitive', visible: true, locked: false,
    primitive: { kind: 'BoxGeometry', parameters: { width: 40, height: 0.1, depth: 40 } },
    transform: { position: { x: 0, y: floorTop - 0.05, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  })
  return doc
}

// Page side: renders frame 0 through cam_master with the export renderer (directorVideo tile) or the upstream
// headless renderer (keeps the grid), and counts dark pixels (luma < 100; the lit #cccccc floor is ~190) in the lower
// 40 % of the frame.
async function floorDarkPixels(docs) {
  return withPage((page, origin) => page.evaluate(async (args) => {
    const { createDirectorVideoRenderer } = await import(args.moduleUrl)
    const width = 1376
    const height = 768
    async function dark(bytes) {
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const ctx = canvas.getContext('2d')
      ctx.drawImage(bitmap, 0, 0)
      const { data } = ctx.getImageData(0, Math.round(bitmap.height * 0.6), bitmap.width, Math.round(bitmap.height * 0.4))
      let count = 0
      for (let i = 0; i < data.length; i += 4) {
        if (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2] < 100) count += 1
      }
      return count
    }
    const out = []
    for (const { doc, renderer: kind } of args.docs) {
      if (kind === 'export') {
        const renderer = createDirectorVideoRenderer({ dracoDecoderPath: args.draco, resolveMediaUrl: () => null })
        await renderer.load(doc, null, { figures: 'proxy' })
        const result = await renderer.renderClip({
          file: 'floor.mp4', width, height, fps: 24, bitrate: 8_000_000, keyFrameIntervalSeconds: 1,
          frames: [{ frame: 0, cameraNodeId: 'cam_master' }], tiles: [{ index: 0, file: 'floor.png', label: 'f0' }],
        })
        renderer.dispose()
        out.push(await dark(result.tiles[0].png))
      } else {
        const renderer = await window.createDirectorRenderer({
          document: doc, fcurves: null, width, height, publicAssetBase: '', dracoDecoderPath: args.draco, localAssetUrls: {},
        })
        const blob = await renderer.renderFrame(0, { cameraId: 'cam_master' })
        renderer.dispose()
        out.push(await dark(new Uint8Array(await blob.arrayBuffer())))
      }
    }
    return out
  }, { moduleUrl: HEADLESS, draco: `${origin}/draco/`, docs }))
}

test('editor helpers: export frames draw no floor grid lines over a set floor (the headless review render does)', video,
  async (t) => {
    // set floor: top 0.01 over the grid at 0.002 (04-15 demo); sunken: top -0.01 under the grid with an invisible
    // ground, so any renderer that keeps the grid shows its lines there.
    const set = floorDocument(0.01, 1)
    const sunken = floorDocument(-0.01, 0)
    const [exportSet, exportSunken, reviewSunken] = await floorDarkPixels([
      { doc: set, renderer: 'export' },
      { doc: sunken, renderer: 'export' },
      { doc: sunken, renderer: 'review' },
    ])
    t.diagnostic(`dark floor pixels: export set ${exportSet}, export sunken ${exportSunken}, review sunken ${reviewSunken}`)
    assert.ok(reviewSunken > 500, `the grid is drawn by the review renderer (${reviewSunken} dark pixels)`)
    assert.equal(exportSet, 0)
    assert.equal(exportSunken, 0)
  })

// ---- grey plates (D-15 part 1, 04-21): renderStills, characters hidden

const setDocument = JSON.parse(readFileSync(join(repo, 'agent/topview_3d_cli/contracts/director-v1/fixtures/director-export-set-scene.json'), 'utf8'))
// the h3 profile (896x512 plates); 04-25 made the neutral generic profile the default
const setPlan = runDirector({ command: 'export-plan', document: setDocument, fcurves: null, options: { profile: 'h3' } })
// The set fixture with every character deleted (and the clips that target them); cameras are baked, so they keep
// their poses.
function withoutCharacters(doc) {
  const out = structuredClone(doc)
  const gone = new Set(out.content.nodes.filter((node) => node.type === 'character').map((node) => node.id))
  out.content.nodes = out.content.nodes.filter((node) => !gone.has(node.id))
  const animation = out.content.timeline.animation
  for (const [key, list] of Object.entries(animation)) {
    if (Array.isArray(list)) animation[key] = list.filter((item) => !gone.has(item?.target?.nodeId ?? item?.nodeId))
  }
  return out
}
// One clip at the still size over the still frames with a tile per frame: the whitebox renders of the same
// (frame, camera).
function tileJob(stills, dir) {
  const frames = stills.map((still) => ({ frame: still.frame, cameraNodeId: still.cameraNodeId }))
  const tiles = stills.map((still, index) => ({ index, file: `${dir}/${index}.png`, label: still.file }))
  const { width, height } = stills[0]
  return { figures: 'proxy', clips: [clip(`${dir}/w.mp4`, frames, { tiles, width, height })], sheets: [] }
}
const setPayload = (doc, job, outputDir) => ({ ...payload(job, outputDir), document: doc })

test('plates: stills in the job are validated before launching a browser', async () => {
  assert.equal(setPlan.ok, true)
  const stills = setPlan.videoJob.stills
  assert.deepEqual(stills.map((s) => [s.file, s.frame, s.cameraNodeId, s.width, s.height]), [
    ['plates/plate_cam_follow_f0.png', 0, 'cam_follow', 896, 512],
    ['plates/plate_cam_follow_f71.png', 71, 'cam_follow', 896, 512],
    ['plates/plate_cam_follow_f143.png', 143, 'cam_follow', 896, 512],
    ['plates/plate_cam_master_f144.png', 144, 'cam_master', 896, 512],
    ['plates/plate_cam_ots_f276.png', 276, 'cam_ots', 896, 512],
    ['plates/plate_cam_cu_zhang_f300.png', 300, 'cam_cu_zhang', 896, 512],
  ])
  assert.doesNotThrow(() => validateVideoJob(setPlan.videoJob, setDocument))
  const good = () => ({ ...structuredClone(JOB_A), stills: structuredClone(stills.slice(0, 2)) })
  const cases = [
    ['stills not a list', (job) => { job.stills = {} }],
    ['still not an object', (job) => { job.stills[0] = 'plates/a.png' }],
    ['still without file', (job) => { delete job.stills[0].file }],
    ['still file not png', (job) => { job.stills[0].file = 'plates/a.jpg' }],
    ['still file escapes', (job) => { job.stills[0].file = '../a.png' }],
    ['still file twice', (job) => { job.stills[1].file = job.stills[0].file }],
    ['still file is a tile', (job) => { job.stills[0].file = 'segments/01/f0.png' }],
    ['still without frame', (job) => { delete job.stills[0].frame }],
    ['still negative frame', (job) => { job.stills[0].frame = -1 }],
    ['still without camera', (job) => { delete job.stills[0].cameraNodeId }],
    ['still camera of a character', (job) => { job.stills[0].cameraNodeId = 'tietou_liu' }],
    ['still shows characters', (job) => { job.stills[0].hideCharacters = false }],
    ['still odd width', (job) => { job.stills[0].width = 1375 }],
    ['still without height', (job) => { delete job.stills[0].height }],
  ]
  for (const [name, mutate] of cases) {
    const job = good()
    mutate(job)
    assert.throws(() => validateVideoJob(job, document), /^Error: DIRECTOR_VIDEO_JOB_INVALID:/, name)
    const outputDir = join(temp, `invalid-${name.replace(/\W+/g, '-')}`)
    await assert.rejects(runDirectorExport(payload(job, outputDir)), /^Error: DIRECTOR_VIDEO_JOB_INVALID:/, name)
    assert.equal(existsSync(outputDir), false, `${name}: nothing written`)
  }
  assert.doesNotThrow(() => validateVideoJob(good(), document))
  assert.doesNotThrow(() => validateVideoJob({ ...good(), stills: [] }, document))
})

test('plates: each still equals the whitebox tile of the set with the characters deleted, not the tile with them',
  video, async (t) => {
    const stills = setPlan.videoJob.stills
    const started = Date.now()
    const plated = await runDirectorExport(setPayload(setDocument, { ...tileJob(stills, 'with'), stills }, join(temp, 'plates')))
    const ms = Date.now() - started
    const empty = await runDirectorExport(setPayload(withoutCharacters(setDocument), tileJob(stills, 'empty'), join(temp, 'plates-empty')))
    t.diagnostic(`6 plates + 6-frame clip: ${ms} ms total, stills ${plated.stillsMs} ms`)
    assert.deepEqual(plated.stills.map((s) => [s.file, s.width, s.height]), stills.map((s) => [s.file, 896, 512]))  // H3 test size (D-22)
    for (const [i, still] of plated.stills.entries()) {
      const file = join(temp, 'plates', still.file)
      assert.equal(sha(file), still.sha256)
      const png = readFileSync(file)
      assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47])
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [896, 512], 'IHDR size')
      assert.equal(still.sha256, empty.tiles[i].sha256, `${still.file} equals the render without characters`)
    }
    // Every plate frame sees a character with them (follow and OTS frame 铁头刘, master both, push-in 掌柜).
    for (const [i, tile] of plated.tiles.entries()) assert.notEqual(tile.sha256, plated.stills[i].sha256, `${tile.file} shows characters`)
    // Props and primitives stay: the set without its primitives renders differently.
    const bare = withoutCharacters(setDocument)
    bare.content.nodes = bare.content.nodes.filter((node) => node.type === 'camera')
    const nothing = await runDirectorExport(setPayload(bare, tileJob(stills.slice(3, 4), 'bare'), join(temp, 'plates-bare')))
    assert.notEqual(nothing.tiles[0].sha256, plated.stills[3].sha256)
    // A job without stills reports none.
    assert.deepEqual(empty.stills, [])
  })

test('plates: characters stay hidden over several stills and come back for the next clip of the same renderer', video,
  async () => {
    const stills = setPlan.videoJob.stills.slice(0, 2)
    const shas = await withPage((page, origin, _warnings, _network, localAssetUrls) => page.evaluate(async (args) => {
      const { createDirectorVideoRenderer } = await import(args.moduleUrl)
      const { resolveHeadlessMediaUrl } = await import('/mediaUrl.mjs')
      const renderer = createDirectorVideoRenderer({
        dracoDecoderPath: args.draco,
        resolveMediaUrl: (ref) => resolveHeadlessMediaUrl(ref, '', args.localAssetUrls),
      })
      await renderer.load(args.document, null, { figures: 'proxy' })
      const hash = async (bytes) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        (b) => b.toString(16).padStart(2, '0')).join('')
      const first = await renderer.renderStills(args.stills)
      const clip = await renderer.renderClip({
        file: 'c.mp4', width: args.stills[0].width, height: args.stills[0].height, fps: 24, bitrate: 8_000_000, keyFrameIntervalSeconds: 1,
        frames: [{ frame: 0, cameraNodeId: 'cam_follow' }], tiles: [{ index: 0, file: 'c.png', label: 'f0' }],
      })
      const again = await renderer.renderStills(args.stills)
      renderer.dispose()
      return {
        first: await Promise.all(first.map((s) => hash(s.png))),
        tile: await hash(clip.tiles[0].png),
        again: await Promise.all(again.map((s) => hash(s.png))),
      }
    }, { moduleUrl: HEADLESS, draco: `${origin}/draco/`, localAssetUrls, document: setDocument, stills }),
    { localAssets: Object.entries(localAssets) })
    const plates = await runDirectorExport(setPayload(setDocument, { ...tileJob(stills, 'ref'), stills }, join(temp, 'plates-ref')))
    assert.deepEqual(shas.first, plates.stills.map((s) => s.sha256), 'plates rendered before any clip')
    assert.deepEqual(shas.again, shas.first, 'plates after a clip')
    assert.equal(shas.tile, plates.tiles[0].sha256, 'the clip after plates shows the characters again')
  })

test('join validation: inputs and output must be absolute .mp4 paths, inputs must exist', async () => {
  const out = join(temp, 'join-invalid', 'preview.mp4')
  const some = join(temp, 'missing.mp4')
  for (const [name, body] of [
    ['no inputs', { inputs: [], output: out }],
    ['inputs not a list', { inputs: some, output: out }],
    ['relative input', { inputs: ['a.mp4'], output: out }],
    ['not mp4', { inputs: [join(temp, 'a.webm')], output: out }],
    ['relative output', { inputs: [some], output: 'preview.mp4' }],
    ['output is an input', { inputs: [some], output: some }],
    ['missing input', { inputs: [some], output: out }],
  ]) {
    await assert.rejects(runExportJoin(body), /^Error: EXPORT_JOIN_INVALID:/, name)
  }
  assert.equal(existsSync(out), false)
})

test('join: video clips are concatenated by packet copy (48 + 24 frames)', video, async () => {
  assert.ok(runA, 'job A run is needed')
  const output = join(temp, 'join', 'preview.mp4')
  const inputs = ['segments/01/whitebox.mp4', 'segments/02/whitebox.mp4'].map((file) => join(runA.outputDir, file))
  const result = await runExportJoin({ inputs, output })
  assert.deepEqual(result, { ok: true, file: output, frames: 72, seconds: 3, audio: 'none', warnings: [] })
  const info = await mp4Info(output)
  assert.deepEqual(info, { codec: 'avc', width: 1376, height: 768, packets: 72, seconds: 3, audio: null })
})

test('join: inputs of different video size are refused before writing', video, async () => {
  assert.ok(runA, 'job A run is needed')
  const output = join(temp, 'join-size', 'preview.mp4')
  const inputs = ['segments/01/whitebox.mp4', 'whitebox.mp4'].map((file) => join(runA.outputDir, file))
  await assert.rejects(runExportJoin({ inputs, output }), /^Error: EXPORT_JOIN_INVALID:input 1 video size 1366x768/)
  assert.equal(existsSync(output), false)
})

// Builds three small MP4s in the page with Mediabunny: two with an audio track (AAC when the browser encodes it,
// else Opus), one without. Stand-ins for H3 clips, which carry audio.
async function makeAudioClips() {
  const mediabunny = '/node_modules/@topview/3d-builder/node_modules/mediabunny/dist/bundles/mediabunny.mjs'
  return withPage((page) => page.evaluate(async (url) => {
    const M = await import(url)
    const sampleRate = 48000
    const codec = (await M.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate })) ? 'aac' : 'opus'
    async function make(frames, withAudio, hue) {
      const canvas = document.createElement('canvas')
      canvas.width = 320
      canvas.height = 192
      const ctx = canvas.getContext('2d')
      const target = new M.BufferTarget()
      const output = new M.Output({ format: new M.Mp4OutputFormat({ fastStart: 'in-memory' }), target })
      const videoSource = new M.CanvasSource(canvas, { codec: 'avc', bitrate: 1_000_000, keyFrameInterval: 1 })
      output.addVideoTrack(videoSource, { frameRate: 24 })
      const audioSource = withAudio ? new M.AudioBufferSource({ codec, bitrate: 128_000 }) : null
      if (audioSource) output.addAudioTrack(audioSource)
      await output.start()
      for (let i = 0; i < frames; i++) {
        ctx.fillStyle = `hsl(${hue + i * 5},50%,50%)`
        ctx.fillRect(0, 0, 320, 192)
        await videoSource.add(i / 24, 1 / 24)
      }
      if (audioSource) {
        const buffer = new AudioBuffer({ length: Math.round((sampleRate * frames) / 24), numberOfChannels: 2, sampleRate })
        for (let c = 0; c < 2; c++) {
          const data = buffer.getChannelData(c)
          for (let i = 0; i < data.length; i++) data[i] = 0.2 * Math.sin((2 * Math.PI * (220 + hue) * i) / sampleRate)
        }
        await audioSource.add(buffer)
      }
      await output.finalize()
      return window.bytesToBase64(target.buffer)
    }
    return { codec, a: await make(48, true, 0), b: await make(24, true, 120), c: await make(24, false, 240) }
  }, mediabunny))
}

test('join: audio is packet-copied when every input has the same audio format, else dropped with a warning', video,
  async (t) => {
    const made = await makeAudioClips()
    const dir = join(temp, 'audio')
    mkdirSync(dir, { recursive: true })
    const files = {}
    for (const key of ['a', 'b', 'c']) {
      files[key] = join(dir, `${key}.mp4`)
      writeFileSync(files[key], Buffer.from(made[key], 'base64'))
    }
    const a = await mp4Info(files.a)
    const b = await mp4Info(files.b)
    assert.equal(a.audio.codec, made.codec)

    const copied = await runExportJoin({ inputs: [files.a, files.b], output: join(dir, 'ab.mp4') })
    const ab = await mp4Info(join(dir, 'ab.mp4'))
    const audioFrame = made.codec === 'aac' ? 1024 / 48000 : 0.02
    t.diagnostic(`audio codec ${made.codec}; inputs audio ${a.audio.seconds}s + ${b.audio.seconds}s; `
      + `joined audio ${ab.audio?.seconds}s, video ${ab.seconds}s, ${ab.packets} frames; result audio ${copied.audio}`)
    assert.equal(copied.frames, 72)
    assert.equal(copied.seconds, 3)
    assert.equal(ab.packets, 72)
    assert.equal(copied.audio, 'copied')
    assert.deepEqual(copied.warnings, [])
    assert.equal(ab.audio.codec, made.codec)
    assert.ok(Math.abs(ab.audio.seconds - (a.audio.seconds + b.audio.seconds)) <= audioFrame + 1e-6,
      `joined audio ${ab.audio.seconds}s vs ${a.audio.seconds + b.audio.seconds}s`)

    const dropped = await runExportJoin({ inputs: [files.a, files.c], output: join(dir, 'ac.mp4') })
    assert.equal(dropped.audio, 'dropped')
    assert.deepEqual(dropped.warnings, [{ code: 'JOIN_AUDIO_DROPPED', reason: 'input 1 has no audio track' }])
    const ac = await mp4Info(join(dir, 'ac.mp4'))
    assert.equal(ac.audio, null)
    assert.equal(ac.packets, 72)
  })
