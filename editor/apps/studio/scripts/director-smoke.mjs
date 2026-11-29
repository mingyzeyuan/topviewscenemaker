#!/usr/bin/env node
// Topview Director: Studio Director smoke (05-10 v1; later plans add steps as named functions).
//
//   node scripts/smoke-build.mjs && NEXT_DIST_DIR=.next-smoke SMOKE_PORT=3118 node scripts/director-smoke.mjs
//
// Isolated from the operator's Studio: own port (3118, never 3002), own build folder (.next-smoke), WSL bridge on 3119, temp
// project / cache / drafts. Makes a CLI project from the export fixture, opens it the way `studio open` does
// (`/?project=<id>`), checks it lands in the Director, drag-assigns a camera lane range, splits at the playhead with
// B, undoes / redoes, saves, and compares the saved cut list (GET /api/projects/<id>/state) with the page.
// 05-14: presses C for Free view, drags the first waypoint handle 60 px on the floor, saves, and checks the saved
// waypoint moved and kept its id.
// 05-15: selects the second character by its lane name, clicks the green identity swatch, saves and checks the saved
// node.director.color.
// 05-16: drags across the first character's dialogue row over free frames, types "Hello?" + Enter, saves, checks the
// saved dialogue line, then Ctrl+Z removes it from the page.
// 05-17: back in Cut view, seeks into a dialogue line and a voice-over line and checks the speech bubble / subtitle,
// then the Lines toggle hides and shows them.
// 05-18: opens the export dialog; generic Preview lists one shot row per cut and no prompt; h3 Preview shows the
// ranges mapping block and guard line without <Picture N> (no references), h3-shots puts the guard line in
// subject_definitions; a generic run at short side 256 finishes, its whitebox answers a Range request with 206;
// a second run is cancelled. Never clicks Open folder.
// 05-19: the scene panel has one cast row per character; clicking a 剧本 item moves the playhead and timecode to
// that line's start; a PNG generated here, chosen through the cast row's file input with the description
// "smoke ref", is bound by `director ref` (the saved state carries it within 15 s) and its thumbnail loads (200).
// 05-21 (D-19): Ctrl+Z with focus wherever real clicks leave it (document.activeElement logged before each press):
// after a camera-lane drag + canvas click and after a cut inspector camera Dropdown pick (focus on <body>) in the
// Director; in Scene (switched with the mode switch's first radio) after a tree pick and a position field commit
// with Enter (<body>), Ctrl+Z / Ctrl+Shift+Z, then the same after a canvas click; back to the Director.
// globalUndoButtons: one edit each in Director and Scene, undone / redone with the top bar's text buttons
// (`.t3d-topbar [data-global-undo|redo]`); in Director the toolbar's GlobalUndo pair undoes the same History.
// 05-23 (D-15) cutShotLabel: with the right panel collapsed, clicking a cut block's size · move label opens the
// panel with the side-top slot above the camera preview; picking Close-up in the shot menu sets the size and the
// label, Ctrl+Z restores the previous size.
// 05-24 (D-13, D-14) dragPathStart: in Free view drags the path start handle 40 px; the character's placed position
// x / z moved (y kept) and the character is selected; Ctrl+Z restores it, Ctrl+Shift+Z re-applies, the saved node
// position equals the page. waitFromZero: drags the lane grip of the waypoint without a wait 30 px right (a wait and
// its hold bar appear), then right-click the lane diamond -> Add 1 s wait adds fps frames (or up to the clamp).
// 05-26 (D-16) openDirector: the Director toolbar's mode switch offers Scene and Director, no Film. (D-17)
// trimMoveBar: drags the end of the first move bar with a hold tail 20 px left; the move clip's frameEnd went down,
// its __hold starts at frameEnd + 1, the cut inspector says edited with Recompile. In Scene the move and hold show
// as read-only blocks: a click leaves the upstream selection alone and shows the note; with the selection cleared,
// Delete keeps the clip; the note's Open in Director returns on the cut; Ctrl+Z restores frameEnd and the hold.
// 05.1-01 (D-01, D-03) lockClickThrough: in Scene at scene frame 0 (restored after), nothing is locked at first; a
// two-pass client grid scan (16 px, then 4 px over the props) records the canvas points where
// window.__stage.pickNodeHit hits a prop or primitive; Lock all props locks every prop and primitive (no character
// or camera) and disables itself; the pickAtClient rule re-read at those points gives one pass-through point (a character or camera: the counter in front of zhanggui) and one
// clear point (nothing). After a row pick of another node, a real click selects exactly the expected id (or null); a
// Ctrl+drag marquee over the canvas holds a character or camera and no prop; the locked door's row still selects it;
// one Ctrl+Z unlocks every prop, Ctrl+Shift+Z locks them again; Unlock all leaves no node locked and disables itself.
// 05.1-03 (D-05, D-06), right after colourCharacter (one character with a set colour, the other its default):
// pathToolHidden: in Scene and back in the Director the viewport tool group has no Path button and one capsule-view
// toggle (the smoke project is a director project; normal projects keep Path, checked by the operator at the gate).
// proxyView: the toggle on gives every character root in window.__stage.scene one t3d-proxy, hides its real meshes,
// and the proxy body colour equals the resolved identity colour from GET .../director/show (both sources set and
// default occur); a seek keeps exactly one proxy per root; the toggle off removes them and restores the visible-mesh
// counts; the document JSON never changes (view only, no undo entry). The scene frame is restored after the seek.
// 09-05 (TPL-01, TPL-02, D-03, D-08, D-10, D-11) sceneTemplates, last: the project carries a nested set (group
// smoke-grp-a rotated, smoke-grp-b inside it, primitive smoke-box inside that, high above the stage so no earlier view
// check sees it). The director top bar has no upstream Export button and shows Save as template; the button's name
// dialog saves `smoke-set` into the smoke's own TOPVIEW3D_TEMPLATES_DIR; Insert template in the Director scene panel
// picks it; GET .../state then holds a group named smoke-set, the page's engine has that group object, and the
// inserted copy of smoke-box (now under a flattened template group) has the source's world position within 1e-4.
// One top-bar Undo restores the node ids from before the insert and drops the smoke-set row from the Object panel;
// Redo brings it back.
// 10-05 (LIB-02, LIB-03; D-03, D-07, D-10, D-11) modelLibrary, last, with the smoke's own TOPVIEW3D_LIBRARY_DIR: the
// Models button is in the Director and Scene top bars and not in Film; POST /api/library/import gives lib_smoke_box;
// the drawer lists it with its cover (GET cover 200 image/png); a card click places it as library:lib_smoke_box, saved
// in GET state, and its file resolves; the Props tab search lists it; DELETE is refused (409 LIBRARY_MODEL_IN_USE naming
// the smoke project) and the card menu shows the refusal; a .txt drop on the 3D view is left alone, a .glb drop opens
// the import dialog (cancelled); a picker import to This project is placed at once with a local/props reference and the
// library list is unchanged; the Director export dialog has the Props row and takes Clay.
// Exits non-zero on any failure and always stops its own server. SMOKE_SCREENSHOT=path saves the last frame.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { chromium } from 'playwright'

const studioDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(studioDir, '..', '..', '..')
const PORT = Number(process.env.SMOKE_PORT || 3118)
const BRIDGE_PORT = '3119'
const DIST = process.env.NEXT_DIST_DIR || '.next-smoke'
const FIXTURE = path.join(repoRoot, 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json')
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

let checks = 0
function check(ok, message) {
  if (!ok) throw new Error(`director smoke: ${message}`)
  checks += 1
}

// ---- CLI and project

function cliCommand() {
  const python = process.env.TOPVIEW3D_PYTHON?.trim()
  if (python) return { command: python, prefix: ['-m', 'topview_3d_cli'] }
  const venv = path.join(repoRoot, 'agent', '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  if (existsSync(venv)) return { command: venv, prefix: ['-m', 'topview_3d_cli'] }
  return { command: 'topview-3d-cli', prefix: [] }
}

function cli(args, input) {
  const { command, prefix } = cliCommand()
  const r = spawnSync(command, [...prefix, ...args], {
    input,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (r.status !== 0) throw new Error(`director smoke: topview-3d-cli ${args[0]} ${args[1]} exit ${r.status}: ${r.stderr}`)
  return JSON.parse(r.stdout.toString('utf8'))
}

/** The export fixture as a CLI project (test_director_export.py make_project, without binding reference images). */
function makeProject(root) {
  const document = JSON.parse(readFileSync(FIXTURE, 'utf8'))
  document.content.nodes.push(...templateSet()) // 09-05: the nested set for sceneTemplates
  cli(['project', 'init', root])
  cli(['project', 'adopt', root, '-'], Buffer.from(JSON.stringify({ document }), 'utf8'))
  for (const ref of document.content.director?.references ?? []) cli(['director', 'ref-remove', root, '--scene', '--id', ref.id])
  // 05-18: the fixture's character bindings have no image file either; export refuses them, so unbind them too
  for (const node of document.content.nodes) if (node.director?.reference) cli(['director', 'ref-remove', root, '--node', node.id])
  check(existsSync(path.join(root, '.topview-3d', 'document.json')), 'project was not created')
}

/** 09-05: group A (rotated 90 degrees about y) > group B > primitive smoke-box, so its world position is composed. */
function templateSet() {
  const transform = (x, y, z, ry = 0) => ({ position: { x, y, z }, rotation: { x: 0, y: ry, z: 0 }, scale: { x: 1, y: 1, z: 1 } })
  const group = (id, children, fields) => ({
    id, type: 'group', name: id, visible: true, locked: false, children,
    group: { appearance: { color: '#cccccc' }, kind: 'group' }, ...fields,
  })
  return [
    group('smoke-grp-a', ['smoke-grp-b'], { transform: transform(-8, 30, -8, 90) }),
    group('smoke-grp-b', ['smoke-box'], { transform: transform(1, 0, 0), parentId: 'smoke-grp-a' }),
    {
      id: 'smoke-box', type: 'primitive', name: 'smoke-box', visible: true, locked: false, parentId: 'smoke-grp-b',
      transform: transform(0.5, 0.25, 0),
      primitive: { kind: 'BoxGeometry', parameters: { width: 0.5, height: 0.5, depth: 0.5 } },
    },
  ]
}

/** studio/projects.txt in the temp cache (local_studio.py); id = 'cli-' + sha256(root) first 16 hex (localProjects.ts). */
function registerProject(cache, root) {
  mkdirSync(path.join(cache, 'studio'), { recursive: true })
  writeFileSync(path.join(cache, 'studio', 'projects.txt'), `${root}\n`, 'utf8')
  return `cli-${createHash('sha256').update(root).digest('hex').slice(0, 16)}`
}

// ---- server

function startServer(env) {
  const next = path.join(studioDir, 'node_modules', 'next', 'dist', 'bin', 'next')
  return spawn(process.execPath, [next, 'start', '--port', String(PORT), '--hostname', '127.0.0.1'], {
    cwd: studioDir,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, ...env, NODE_ENV: 'production', NEXT_DIST_DIR: DIST, TOPVIEW_BRIDGE_PORT: BRIDGE_PORT },
    windowsHide: true,
  })
}

function stopServer(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGKILL')
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
        } catch (error) {
          reject(error)
        }
      })
    }).on('error', reject)
  })
}

async function waitForServer(base, child) {
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`director smoke: next start exited with ${child.exitCode}`)
    try {
      if ((await getJson(`${base}/api/projects`)).status === 200) return
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  throw new Error(`director smoke: server did not start at ${base}`)
}

// ---- page steps

const pageCuts = (page) => page.evaluate(() => {
  const ed = window.__store.getState().doc?.content.editorial
  const seq = ed?.sequences.find((s) => s.id === ed.activeSequenceId)
  return (seq?.clips ?? []).map((c) => ({ id: c.id, camera: c.cameraNodeId, start: c.sourceFrameStart, end: c.sourceFrameEnd }))
})

async function domCutIds(page) {
  return page.locator('[data-director-cut]').evaluateAll((els) => els.map((el) => el.getAttribute('data-director-cut')))
}

async function expectCuts(page, count, what) {
  await page.waitForFunction(
    (n) => document.querySelectorAll('[data-director-cut]').length === n,
    count,
    { timeout: 10_000 },
  ).catch(() => {})
  const cuts = await pageCuts(page)
  check(cuts.length === count, `${what}: expected ${count} cuts, store has ${cuts.length}`)
  const dom = await domCutIds(page)
  check(JSON.stringify(dom) === JSON.stringify(cuts.map((c) => c.id)), `${what}: cut row ${JSON.stringify(dom)} differs from the store ${JSON.stringify(cuts)}`)
  return cuts
}

async function openDirector(page, base, id) {
  await page.goto(`${base}/?project=${encodeURIComponent(id)}`)
  await page.waitForSelector('[data-director-panel]', { timeout: 90_000 })
  await page.waitForFunction(() => window.__store?.getState?.().ready === true, null, { timeout: 60_000 })
  check(await page.locator('[data-director-mode]').isChecked(), 'the Director option is not checked')
  check(await page.locator('[data-director-play]').isVisible(), 'the play button is not visible')
  // a fresh Studio cache starts with the bottom panel folded
  const folded = page.locator('[data-director-panel].is-collapsed .t3d-timeline-fold')
  if (await folded.count()) await folded.click()
  await page.waitForSelector('[data-director-body]', { timeout: 10_000 })
  // D-16: a director project's switch has Scene and Director only
  const option = (v) => page.locator(`.t3d-director-toolbar [data-mode-option="${v}"]`).count()
  check(await option('scene') === 1, 'mode switch: no Scene option')
  check(await option('director') === 1, 'mode switch: no Director option')
  check(await option('film') === 0, 'mode switch: a director project still offers Film (D-16)')
  return expectCuts(page, 4, 'open')
}

/** No move bar (D-17) under the point: lane range drags must start and end on the lane itself. */
async function offBars(page, pt, what) {
  const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-director-move-bar]'), [pt.x, pt.y])
  check(!hit, `${what}: the point (${pt.x.toFixed(0)}, ${pt.y.toFixed(0)}) is on a move bar`)
}

/** x on screen of frame edge `edge` in a track that carries data-first / data-px-per-frame / data-left. */
async function edgeX(track, edge) {
  const box = await track.boundingBox()
  const attrs = await track.evaluate((el) => ({
    first: Number(el.dataset.first), ppf: Number(el.dataset.pxPerFrame), left: Number(el.dataset.left),
  }))
  return { x: box.x + attrs.left + (edge - attrs.first) * attrs.ppf, y: box.y + box.height / 2 }
}

async function dragAssign(page, cuts) {
  const first = cuts[0]
  const lanes = await page.locator('[data-director-lane]').evaluateAll((els) => els.map((el) => el.dataset.directorLane))
  const camera = lanes.find((id) => id !== first.camera)
  check(!!camera, 'no second camera lane')
  const lane = page.locator(`[data-director-lane="${camera}"]`)
  await lane.scrollIntoViewIfNeeded()
  const a = await edgeX(lane, first.start + 20)
  const b = await edgeX(lane, first.start + 60)
  await offBars(page, a, 'drag-assign start')
  await offBars(page, b, 'drag-assign end')
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y)
  await page.mouse.up()
  const after = await expectCuts(page, cuts.length + 2, 'drag-assign')
  const assigned = after.find((c) => c.camera === camera && c.start === first.start + 20)
  check(!!assigned && assigned.end === first.start + 59, `drag-assign range: ${JSON.stringify(after.slice(0, 3))}`)
  return after
}

async function splitAtPlayhead(page, cuts) {
  const target = cuts[cuts.length - 1]
  const frame = Math.floor((target.start + target.end) / 2)
  const ruler = page.locator('[data-director-ruler]')
  const at = await edgeX(ruler, frame + 0.5)
  await ruler.click({ position: { x: at.x - (await ruler.boundingBox()).x, y: 8 } })
  const playhead = await page.evaluate(() => Number(document.querySelector('[data-director-playhead]')?.getAttribute('data-director-playhead')))
  check(playhead === frame, `ruler click: playhead ${playhead}, expected ${frame}`)
  await page.keyboard.press('b')
  const after = await expectCuts(page, cuts.length + 1, 'split (B)')
  check(after.some((c) => c.start === frame && c.camera === target.camera), 'split: no cut starts at the playhead')
  return after
}

async function undoRedo(page, cuts) {
  await page.keyboard.press('Control+z')
  await expectCuts(page, cuts.length - 1, 'undo')
  await page.keyboard.press('Control+Shift+z')
  return expectCuts(page, cuts.length, 'redo')
}

// ---- 05-22 toolbar cut actions and the cut row + insert (D-10, D-12)

const playheadOf = (page) => page.evaluate(() => Number(document.querySelector('[data-director-playhead]')?.getAttribute('data-director-playhead')))
const laneCameras = (page) => page.locator('[data-director-lane]').evaluateAll((els) => els.map((el) => el.dataset.directorLane))

/** No two visible toolbar controls overlap and nothing overflows the toolbar (05-21 toolbar width note). */
async function toolbarFits(page) {
  const r = await page.evaluate(() => {
    const bar = document.querySelector('.t3d-director-toolbar')
    const els = [...bar.querySelectorAll('button, input, [data-director-timecode]')]
      .map((el) => ({ el, b: el.getBoundingClientRect() }))
      .filter(({ el, b }) => b.width > 0 && getComputedStyle(el).visibility !== 'hidden')
    const hits = []
    for (let i = 0; i < els.length; i += 1) {
      for (let j = i + 1; j < els.length; j += 1) {
        const a = els[i]
        const c = els[j]
        if (a.el.contains(c.el) || c.el.contains(a.el)) continue
        const x = Math.min(a.b.right, c.b.right) - Math.max(a.b.left, c.b.left)
        const y = Math.min(a.b.bottom, c.b.bottom) - Math.max(a.b.top, c.b.top)
        if (x > 0.5 && y > 0.5) hits.push(`${a.el.textContent.trim() || a.el.className} / ${c.el.textContent.trim() || c.el.className}`)
      }
    }
    const box = bar.getBoundingClientRect()
    const out = els.filter(({ b }) => b.left < box.left - 0.5 || b.right > box.right + 0.5).map(({ el }) => el.textContent.trim() || el.className)
    // the centre may wrap on a narrower toolbar (director.css); at the smoke widths it must stay one row
    const centre = bar.querySelector('.t3d-film-toolbar-center')
    const tops = new Set([...centre.children].filter((el) => el.getBoundingClientRect().width > 0)
      .map((el) => Math.round(el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2)))
    const rows = Math.max(...tops) - Math.min(...tops) > 8 ? 2 : 1
    const w = (el) => el.getBoundingClientRect().width.toFixed(1)
    const sizes = [...bar.children].map((g) => `${w(g)} [${[...g.children].map(w).join(' ')}]`).join(' | ')
    return { width: Math.round(box.width), hits, out, rows, sizes }
  })
  check(r.hits.length === 0, `toolbar (${r.width} px): overlapping controls ${r.hits.join('; ')}`)
  check(r.out.length === 0, `toolbar (${r.width} px): controls outside the toolbar ${r.out.join('; ')}`)
  check(r.rows === 1, `toolbar (${r.width} px): the centre wrapped to a second row: ${r.sizes}`)
  return r.width
}

/** Opens the camera picker with `opener` and picks `camera`. */
async function pickFromPicker(page, opener, camera, what) {
  await opener.click()
  const option = page.locator(`[data-director-camera-picker] [data-director-camera-option="${camera}"]`)
  await option.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
  check(await option.count() === 1, `${what}: the camera picker has no option ${camera}`)
  check(await option.isEnabled(), `${what}: picker option ${camera} is disabled`)
  await option.click()
}

async function toolbarAddShot(page, cuts) {
  await toolbarFits(page)
  const target = [...cuts].sort((x, y) => (y.end - y.start) - (x.end - x.start))[0]
  const frame = target.start + Math.floor((target.end - target.start) / 2)
  check(frame > target.start, 'toolbarAddShot: the longest cut has no inner frame')
  await seekRuler(page, frame)
  check(await playheadOf(page) === frame, `toolbarAddShot: playhead ${await playheadOf(page)}, expected ${frame}`)
  const camera = (await laneCameras(page)).find((c) => c !== target.camera)
  const button = page.locator('.t3d-director-toolbar [data-director-action="add-shot"]')
  check(((await button.textContent()) ?? '').trim().length > 0, 'toolbarAddShot: Add shot has no text')
  await pickFromPicker(page, button, camera, 'toolbarAddShot')
  const after = await expectCuts(page, cuts.length + 1, 'toolbar Add shot')
  const added = after.find((c) => c.start === frame)
  check(!!added && added.camera === camera && added.end === target.end,
    `toolbar Add shot: expected ${camera} ${frame}-${target.end}, got ${JSON.stringify(added)}`)
  return after
}

async function insertBetweenCuts(page, cuts) {
  const next = cuts[1]
  const fps = await page.evaluate(() => window.__store.getState().doc.content.timeline.fps)
  const min = Math.ceil(0.5 * fps)
  const length = Math.min(Math.round(2 * fps), next.end - next.start + 1 - min)
  check(length >= min, `insertBetweenCuts: cut 2 (${next.start}-${next.end}) is too short for an insert`)
  const camera = (await laneCameras(page)).find((c) => c !== next.camera)
  const plus = page.locator('[data-director-insert="0"]')
  check(await plus.count() === 1, 'insertBetweenCuts: no + button on the first boundary')
  await pickFromPicker(page, plus, camera, 'insertBetweenCuts')
  const after = await expectCuts(page, cuts.length + 1, '+ insert')
  const added = after[1]
  check(added.start === next.start && added.end === next.start + length - 1 && added.camera === camera,
    `+ insert: expected ${camera} ${next.start}-${next.start + length - 1}, got ${JSON.stringify(added)}`)
  check(after[2].start === next.start + length && after[2].id === next.id, `+ insert: the next cut now ${JSON.stringify(after[2])}`)
  check(await page.locator(`[data-director-cut="${added.id}"].is-selected`).count() === 1, '+ insert: the new cut is not selected')
  return after
}

async function toolbarSplit(page, cuts) {
  const target = [...cuts].sort((x, y) => (y.end - y.start) - (x.end - x.start))[0]
  const frame = target.start + Math.floor((target.end - target.start) / 2)
  await seekRuler(page, frame)
  check(await playheadOf(page) === frame, `toolbarSplit: playhead ${await playheadOf(page)}, expected ${frame}`)
  await page.locator('.t3d-director-toolbar [data-director-action="split"]').click()
  const after = await expectCuts(page, cuts.length + 1, 'toolbar Split')
  check(after.some((c) => c.start === frame && c.camera === target.camera), 'toolbar Split: no cut starts at the playhead')
  return after
}

async function toolbarDelete(page, cuts) {
  const target = cuts[2]
  await page.locator(`[data-director-cut="${target.id}"]`).click()
  const button = page.locator('.t3d-director-toolbar [data-director-action="delete"]')
  await page.waitForFunction(() => !document.querySelector('.t3d-director-toolbar [data-director-action="delete"]')?.disabled, null, { timeout: 5_000 }).catch(() => {})
  check(await button.isEnabled(), 'toolbarDelete: Delete stays disabled with a selected cut')
  await button.click()
  const after = await expectCuts(page, cuts.length - 1, 'toolbar Delete')
  check(!after.some((c) => c.id === target.id), `toolbar Delete: ${target.id} is still there`)
  return after
}

async function toolbarUndoRedo(page, before, after) {
  const order = await page.evaluate(() => {
    const bar = document.querySelector('.t3d-director-toolbar')
    const del = bar.querySelector('[data-director-action="delete"]')
    const follows = (sel) => {
      const el = bar.querySelector(sel)
      return !!el && !!(del.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    }
    return { undo: follows('[data-global-undo]'), redo: follows('[data-global-redo]') }
  })
  check(order.undo && order.redo, `toolbar Undo / Redo do not follow Delete: ${JSON.stringify(order)}`)
  await clickHistory(page, '.t3d-director-toolbar [data-global-undo]', { ...sameCuts, arg: JSON.stringify(before) }, 'toolbar Undo after Delete')
  await expectCuts(page, before.length, 'toolbar Undo')
  await clickHistory(page, '.t3d-director-toolbar [data-global-redo]', { ...sameCuts, arg: JSON.stringify(after) }, 'toolbar Redo after Delete')
  return expectCuts(page, after.length, 'toolbar Redo')
}

// ---- 05-23 cut block size · move label and the side-top slot (D-15)

const cutShotSize = (page, id) => page.evaluate((cutId) => {
  const ed = window.__store.getState().doc?.content.editorial
  const seq = ed?.sequences.find((s) => s.id === ed.activeSequenceId)
  return seq?.clips.find((c) => c.id === cutId)?.director?.shot?.size ?? null
}, id)

/** Collapsed panel, click a cut's label: the panel opens with size / move above the preview; pick Close-up, Ctrl+Z. */
async function cutShotLabel(page, cuts) {
  if (!(await page.locator('.t3d-side.is-collapsed').count())) await page.locator('.t3d-side-toggle').click()
  await page.waitForSelector('.t3d-side.is-collapsed', { timeout: 5_000 })
  const sizes = await Promise.all(cuts.map((c) => cutShotSize(page, c.id)))
  const index = sizes.findIndex((s) => s !== 'close')
  check(index >= 0, 'cutShotLabel: every cut is already a close-up')
  const cut = cuts[index]
  const before = sizes[index]
  const label = page.locator(`[data-director-cut-shot="${cut.id}"]`)
  const text = ((await label.textContent()) ?? '').trim()
  check(text.includes('·'), `cutShotLabel: label "${text}" is not "size · move"`)
  await label.click()
  await page.waitForFunction(() => !document.querySelector('.t3d-side')?.classList.contains('is-collapsed'), null, { timeout: 5_000 }).catch(() => {})
  check(!(await page.locator('.t3d-side.is-collapsed').count()), 'cutShotLabel: the right panel stayed collapsed')
  const order = await page.evaluate(() => {
    const top = document.querySelector('[data-director-side-top="cut"]')
    const preview = document.querySelector('.t3d-side .t3d-preview')
    return { top: !!top, preview: !!preview, before: !!top && !!preview && !!(top.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING) }
  })
  check(order.top && order.before, `cutShotLabel: side-top slot missing or not above the camera preview: ${JSON.stringify(order)}`)
  const option = page.locator('[data-director-shot-option="size:close"]')
  check(await option.count() === 1, 'cutShotLabel: the shot menu has no size:close option')
  await option.click()
  await page.waitForFunction(([id, want]) => {
    const ed = window.__store.getState().doc?.content.editorial
    const seq = ed?.sequences.find((s) => s.id === ed.activeSequenceId)
    return seq?.clips.find((c) => c.id === id)?.director?.shot?.size === want
  }, [cut.id, 'close'], { timeout: 5_000 }).catch(() => {})
  check(await cutShotSize(page, cut.id) === 'close', `cutShotLabel: size is ${await cutShotSize(page, cut.id)}, expected close`)
  const changed = ((await label.textContent()) ?? '').trim()
  check(changed !== text, `cutShotLabel: the label text stayed "${text}"`)
  await page.keyboard.press('Control+z')
  await page.waitForFunction(([id, want]) => {
    const ed = window.__store.getState().doc?.content.editorial
    const seq = ed?.sequences.find((s) => s.id === ed.activeSequenceId)
    return (seq?.clips.find((c) => c.id === id)?.director?.shot?.size ?? null) === want
  }, [cut.id, before], { timeout: 5_000 }).catch(() => {})
  check(await cutShotSize(page, cut.id) === before, `cutShotLabel: Ctrl+Z left size ${await cutShotSize(page, cut.id)}, expected ${before}`)
  return { cutId: cut.id, from: before, label: text, picked: changed }
}

// ---- 05-21 Ctrl+Z after real clicks (D-19): only mouse clicks before the key, focus logged before every press

const undoKeyLog = []
const undoKeyFailures = []

/** document.activeElement as tag.class (first two classes), the element the keydown goes to. */
const activeInfo = (page) => page.evaluate(() => {
  const el = document.activeElement
  if (!el) return 'none'
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : ''
  return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`
})

/** One click on the viewport canvas, low left (floor, away from the characters). */
async function clickCanvas(page) {
  const box = await page.locator('.t3d-viewport-canvas').boundingBox()
  await page.mouse.click(box.x + box.width * 0.12, box.y + box.height * 0.88)
}

/** Presses the shortcut, waits for `done`, records the focus state; a miss is collected and repaired via the store. */
async function shortcut(page, what, keys, done, repair) {
  const active = await activeInfo(page)
  await page.keyboard.press(keys)
  const ok = await page.waitForFunction(done.fn, done.arg, { timeout: 3_000 }).then(() => true, () => false)
  undoKeyLog.push(`${what} [${active}] ${ok ? 'ok' : 'FAILED'}`)
  if (!ok) {
    undoKeyFailures.push(`${what} with focus on ${active}`)
    await page.evaluate(repair)
  }
  checks += 1
  return ok
}

const sameCuts = {
  fn: (want) => {
    const ed = window.__store.getState().doc?.content.editorial
    const seq = ed?.sequences.find((s) => s.id === ed.activeSequenceId)
    const now = (seq?.clips ?? []).map((c) => ({ id: c.id, camera: c.cameraNodeId, start: c.sourceFrameStart, end: c.sourceFrameEnd }))
    return JSON.stringify(now) === want
  },
}

async function undoKeyDirector(page, cuts) {
  const before = JSON.stringify(cuts)
  // (a) drag across another camera's lane inside the longest cut, click the canvas, Ctrl+Z
  const target = [...cuts].sort((x, y) => (y.end - y.start) - (x.end - x.start))[0]
  const lanes = await page.locator('[data-director-lane]').evaluateAll((els) => els.map((el) => el.dataset.directorLane))
  const camera = lanes.find((c) => c !== target.camera)
  const lane = page.locator(`[data-director-lane="${camera}"]`)
  await lane.scrollIntoViewIfNeeded()
  const a = await edgeX(lane, target.start + 10)
  const b = await edgeX(lane, target.start + 30)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y)
  await page.mouse.up()
  await page.waitForFunction((n) => document.querySelectorAll('[data-director-cut]').length !== n, cuts.length, { timeout: 10_000 }).catch(() => {})
  check(JSON.stringify(await pageCuts(page)) !== before, 'undoKeyDirector: the lane drag changed nothing')
  await clickCanvas(page)
  await shortcut(page, 'Director lane drag + canvas click, Ctrl+Z', 'Control+z', { ...sameCuts, arg: before },
    () => window.__store.getState().undo())
  // (b) re-assign a cut's camera in the cut inspector Dropdown (the menu closes), Ctrl+Z
  await pickCutCamera(page, cuts[cuts.length - 1], before, 'undoKeyDirector')
  await shortcut(page, 'Director cut inspector camera Dropdown, Ctrl+Z', 'Control+z', { ...sameCuts, arg: before },
    () => window.__store.getState().undo())
  check(JSON.stringify(await pageCuts(page)) === before, 'undoKeyDirector: the cut list was not restored')
}

/** Selects `cut` on the cut row and picks another camera in its inspector's Dropdown (real clicks only). */
async function pickCutCamera(page, cut, before, what) {
  await page.locator(`[data-director-cut="${cut.id}"]`).click()
  if (await page.locator('.t3d-side.is-collapsed').count()) await page.locator('.t3d-side-toggle').click()
  const inspector = page.locator(`[data-director-cut-inspector="${cut.id}"]`)
  await inspector.waitFor({ state: 'visible', timeout: 10_000 })
  await inspector.locator('.t3d-dropdown-trigger').first().click()
  await page.locator('.t3d-dropdown-menu [role="option"][aria-selected="false"]:not([disabled])').first().click()
  await page.waitForFunction(([id, cam]) => {
    const ed = window.__store.getState().doc?.content.editorial
    const seq = ed?.sequences.find((s) => s.id === ed.activeSequenceId)
    const c = seq?.clips.find((x) => x.id === id)
    return !!c && c.cameraNodeId !== cam
  }, [cut.id, cut.camera], { timeout: 10_000 }).catch(() => {})
  const after = JSON.stringify(await pageCuts(page))
  check(after !== before, `${what}: the camera Dropdown changed nothing`)
  return after
}

const doorX = (page) => page.evaluate(() => window.__store.getState().doc?.content.nodes.find((n) => n.id === 'door')?.transform.position.x)
const doorAt = { fn: (x) => window.__store.getState().doc?.content.nodes.find((n) => n.id === 'door')?.transform.position.x === x }

/** Scene = the first radio of the mode switch in the Director toolbar. */
async function toScene(page) {
  await page.locator('.t3d-director-toolbar .t3d-film-toolbar-left [role="radiogroup"] [role="radio"]').first().click()
  await page.waitForFunction(() => window.__store.getState().workspaceMode === 'scene'
    && !document.querySelector('[data-director-body]'), null, { timeout: 10_000 })
}

/** Back to the Director: Scene keeps its timeline (and the mode switch) behind the viewport's timeline button. */
async function toDirector(page) {
  if (!(await page.locator('[data-director-mode]').count())) await page.locator('.t3d-timeline-hint-anchor .t3d-gizmo-btn').click()
  await page.locator('[data-director-mode]').click()
  await page.waitForSelector('[data-director-body]', { timeout: 10_000 })
}

/** Scene: picks the door in the object tree and types `x` into its position X field, committed with Enter. */
async function editDoorX(page, x, what) {
  if (await page.locator('.t3d-leftrail-content.is-collapsed').count()) await page.locator('.t3d-leftrail .t3d-leftrail-expand').click()
  await page.locator('.t3d-leftrail-tree-main', { hasText: '门' }).click()
  const selected = await page.evaluate(() => window.__store.getState().selection?.nodeId ?? null)
  check(selected === 'door', `${what}: the tree click selected ${selected}, expected door`)
  if (await page.locator('.t3d-side.is-collapsed').count()) await page.locator('.t3d-side-toggle').click()
  await page.locator('.t3d-side .t3d-inspector-xyz input').first().click()
  await page.keyboard.type(String(x))
  await page.keyboard.press('Enter')
  await page.waitForFunction(doorAt.fn, x, { timeout: 10_000 }).catch(() => {})
  const edited = await doorX(page)
  check(edited === x, `${what}: door position x ${edited}, expected ${x}`)
  return edited
}

async function undoKeyScene(page) {
  await toScene(page)
  const from = await doorX(page)
  const edited = await editDoorX(page, from + 0.5, 'undoKeyScene')
  const undo = () => window.__store.getState().undo()
  const redo = () => window.__store.getState().redo()
  // right after the field commit (Enter blurs the field), then again after a canvas click
  await shortcut(page, 'Scene position field Enter, Ctrl+Z', 'Control+z', { ...doorAt, arg: from }, undo)
  await shortcut(page, 'Scene position field Enter, Ctrl+Shift+Z', 'Control+Shift+z', { ...doorAt, arg: edited }, redo)
  await clickCanvas(page)
  await shortcut(page, 'Scene canvas click, Ctrl+Z', 'Control+z', { ...doorAt, arg: from }, undo)
  await shortcut(page, 'Scene canvas click, Ctrl+Shift+Z', 'Control+Shift+z', { ...doorAt, arg: edited }, redo)
  check(await doorX(page) === edited, 'undoKeyScene: redo did not bring the value back')
  await toDirector(page)
  console.log(`director smoke: Ctrl+Z focus states:\n  ${undoKeyLog.join('\n  ')}`)
  check(undoKeyFailures.length === 0, `Ctrl+Z / Ctrl+Shift+Z did not reach the editor: ${undoKeyFailures.join('; ')}`)
  return { from, edited }
}

// ---- 05-21 global Undo / Redo buttons (D-19): top bar in Director and Scene, plus the Director toolbar pair

/** Clicks `selector`, then waits for `done`; the buttons must carry visible text. */
async function clickHistory(page, selector, done, what) {
  const button = page.locator(selector)
  check(await button.count() === 1, `${what}: ${await button.count()} buttons match ${selector}`)
  check(((await button.textContent()) ?? '').trim().length > 0, `${what}: ${selector} has no text`)
  check(await button.isEnabled(), `${what}: ${selector} is disabled`)
  await button.click()
  const ok = await page.waitForFunction(done.fn, done.arg, { timeout: 5_000 }).then(() => true, () => false)
  const now = ok ? null : await page.evaluate(() => {
    const st = window.__store.getState()
    return { canUndo: st.canUndo, canRedo: st.canRedo, door: st.doc?.content.nodes.find((n) => n.id === 'door')?.transform.position, active: document.activeElement?.className }
  })
  check(ok, `${what}: ${selector} did not change the document (${JSON.stringify(now)})`)
}

async function globalUndoButtons(page, cuts, scene) {
  const before = JSON.stringify(cuts)
  // Director: one camera re-assign, top-bar Undo / Redo, then the toolbar's Undo (same History)
  const after = await pickCutCamera(page, cuts[0], before, 'globalUndoButtons')
  await toolbarFits(page)
  await clickHistory(page, '.t3d-topbar [data-global-undo]', { ...sameCuts, arg: before }, 'Director top-bar Undo')
  await clickHistory(page, '.t3d-topbar [data-global-redo]', { ...sameCuts, arg: after }, 'Director top-bar Redo')
  await clickHistory(page, '.t3d-director-toolbar [data-global-undo]', { ...sameCuts, arg: before }, 'Director toolbar Undo')
  // Scene: one position edit, top-bar Undo / Redo
  await toScene(page)
  check(await page.locator('.t3d-director-toolbar [data-global-undo]').count() === 0, 'Scene still shows the Director toolbar pair')
  // History merges same-key edits within 1 s of the top entry (MERGE_WINDOW_MS, key transform:door): the redo in
  // undoKeyScene can be that recent, so wait it out to make this edit its own undo step
  await page.waitForTimeout(1_100)
  const edited = await editDoorX(page, scene.edited + 0.5, 'globalUndoButtons')
  await clickHistory(page, '.t3d-topbar [data-global-undo]', { ...doorAt, arg: scene.edited }, 'Scene top-bar Undo')
  await clickHistory(page, '.t3d-topbar [data-global-redo]', { ...doorAt, arg: edited }, 'Scene top-bar Redo')
  await toDirector(page)
  return { director: before !== after, scene: [scene.edited, edited] }
}

// ---- 05.1-01 lock click-through, Lock all props / Unlock all (D-01, D-03)

const PROP_TYPES = ['prop', 'primitive']

/** Lock state and type of every node, from the store. */
const lockState = (page) => page.evaluate(() =>
  (window.__store.getState().doc?.content.nodes ?? []).map((n) => ({ id: n.id, type: n.type, locked: !!n.locked })))

/**
 * Integer client points on the canvas itself whose pickNodeHit is a prop or primitive: a 16 px grid over the canvas
 * finds the props, then a 4 px grid over their bounding box (+16 px) catches thin bands of what stands behind them.
 */
const scanPropPoints = (page) => page.evaluate(() => {
  const canvas = document.querySelector('.t3d-viewport-canvas')
  const rect = canvas.getBoundingClientRect()
  const types = new Map((window.__store.getState().doc?.content.nodes ?? []).map((n) => [n.id, n.type]))
  const scan = (left, top, right, bottom, s) => {
    const points = []
    for (let y = Math.ceil(top); y < bottom; y += s) {
      for (let x = Math.ceil(left); x < right; x += s) {
        if (document.elementFromPoint(x, y) !== canvas) continue
        const ndc = window.__stage.ndcFromClient(canvas, x, y)
        const hit = window.__stage.pickNodeHit(ndc.x, ndc.y)
        if (hit && ['prop', 'primitive'].includes(types.get(hit.id))) points.push({ x, y, prop: hit.id })
      }
    }
    return points
  }
  const coarse = scan(rect.left + 16, rect.top + 16, rect.right - 16, rect.bottom - 16, 16)
  if (coarse.length === 0) return coarse
  const xs = coarse.map((p) => p.x)
  const ys = coarse.map((p) => p.y)
  return scan(
    Math.max(rect.left + 2, Math.min(...xs) - 16), Math.max(rect.top + 2, Math.min(...ys) - 16),
    Math.min(rect.right - 2, Math.max(...xs) + 16), Math.min(rect.bottom - 2, Math.max(...ys) + 16), 4,
  )
})

/** The id a click at each client point selects, by useViewportInteractions' pickAtClient rule (camera, path, body). */
const expectedAt = (page, points) => page.evaluate((pts) => {
  const canvas = document.querySelector('.t3d-viewport-canvas')
  const stage = window.__stage
  return pts.map((p) => {
    const ndc = stage.ndcFromClient(canvas, p.x, p.y)
    const body = stage.pickNodeHit(ndc.x, ndc.y)
    const cam = stage.pickCameraHit(ndc.x, ndc.y)
    if (cam && (!body || cam.dist <= body.dist)) return { ...p, expected: cam.id }
    const pathHit = stage.pickPathHit(ndc.x, ndc.y)
    if (pathHit && (!body || pathHit.dist <= body.dist)) return { ...p, expected: pathHit.id }
    return { ...p, expected: body?.id ?? null }
  })
}, points)

const selectionOf = (page) => page.evaluate(() => window.__store.getState().selection ?? null)

/** Clicks the Lock all props button and waits until every prop and primitive is locked. */
async function lockAllProps(page, what) {
  const button = page.locator('[data-object-lock-props]')
  check(await button.count() === 1, `${what}: ${await button.count()} Lock all props buttons`)
  check(((await button.textContent()) ?? '').trim().length > 0, `${what}: Lock all props has no text`)
  check(await button.isEnabled(), `${what}: Lock all props is disabled before locking`)
  await button.click()
  await page.waitForFunction((types) => (window.__store.getState().doc?.content.nodes ?? [])
    .every((n) => !types.includes(n.type) || n.locked), PROP_TYPES, { timeout: 10_000 }).catch(() => {})
  const nodes = await lockState(page)
  const props = nodes.filter((n) => PROP_TYPES.includes(n.type))
  check(props.length > 0 && props.every((n) => n.locked), `${what}: props not all locked ${JSON.stringify(props)}`)
  const others = nodes.filter((n) => ['character', 'camera'].includes(n.type) && n.locked)
  check(others.length === 0, `${what}: Lock all props locked ${others.map((n) => n.id).join(', ')}`)
  check(await button.isDisabled(), `${what}: Lock all props still enabled with every prop locked`)
}

/** Clicks Unlock all and waits until no node is locked; the button is then disabled. */
async function unlockAll(page, what) {
  const button = page.locator('[data-object-unlock-all]')
  check(await button.count() === 1 && await button.isEnabled(), `${what}: Unlock all missing or disabled`)
  await button.click()
  await page.waitForFunction(() => (window.__store.getState().doc?.content.nodes ?? []).every((n) => !n.locked), null, { timeout: 10_000 }).catch(() => {})
  const locked = (await lockState(page)).filter((n) => n.locked)
  check(locked.length === 0, `${what}: still locked after Unlock all: ${locked.map((n) => n.id).join(', ')}`)
  check(await button.isDisabled(), `${what}: Unlock all still enabled with nothing locked`)
}

/** Object panel row click (real click); the selection must be exactly `id`. */
async function selectRow(page, name, id, what) {
  await page.locator('.t3d-leftrail-tree-main', { hasText: name }).first().click()
  const selected = (await selectionOf(page))?.nodeId ?? null
  check(selected === id, `${what}: the ${name} row selected ${selected}, expected ${id}`)
}

async function lockClickThrough(page) {
  await toScene(page)
  if (await page.locator('.t3d-leftrail-content.is-collapsed').count()) await page.locator('.t3d-leftrail .t3d-leftrail-expand').click()
  check((await lockState(page)).every((n) => !n.locked), 'lockClickThrough: a node is locked by default')
  check(await page.locator('[data-object-unlock-all]').isDisabled(), 'lockClickThrough: Unlock all enabled with nothing locked')
  // the characters walk: scan at scene frame 0, where the counter stands in front of zhanggui (view state only,
  // restored at the end)
  const frame = await page.evaluate(() => window.__store.getState().frame)
  await page.evaluate(() => window.__store.getState().setFrame(0))
  // settle the layout first (a row click opens the inspector), so the scanned client points stay valid
  await selectRow(page, '门', 'door', 'lockClickThrough pre-select')
  await page.waitForTimeout(300)
  const points = await scanPropPoints(page)
  check(points.length > 0, 'lockClickThrough: the grid scan found no prop or primitive point')
  await lockAllProps(page, 'lockClickThrough')
  const types = new Map((await lockState(page)).map((n) => [n.id, n.type]))
  const after = await expectedAt(page, points)
  const pass = after.find((p) => p.expected && ['character', 'camera'].includes(types.get(p.expected)))
  const clear = after.find((p) => p.expected === null)
  if (!pass) {
    const counts = {}
    for (const p of after) counts[`${p.prop}->${p.expected}`] = (counts[`${p.prop}->${p.expected}`] ?? 0) + 1
    const view = await page.evaluate(() => {
      const c = window.__stage.viewCamera ?? window.__stage.editorCamera
      return c ? [c.position.x, c.position.y, c.position.z].map((v) => v.toFixed(2)) : null
    })
    check(false, `lockClickThrough: no pass-through point among ${points.length} prop points (${JSON.stringify(counts)}, view camera ${JSON.stringify(view)})`)
  }
  check(!!clear, `lockClickThrough: no clear point among ${points.length} prop points`)
  // click-through and clear: pre-select another node from its row, then click; expected is re-read right before
  for (const [kind, point] of [['pass-through', pass], ['clear', clear]]) {
    await selectRow(page, '门', 'door', `lockClickThrough ${kind} pre-select`)
    const [{ expected }] = await expectedAt(page, [point])
    check(expected === point.expected, `lockClickThrough ${kind}: expected pick moved from ${point.expected} to ${expected}`)
    await page.mouse.click(point.x, point.y)
    await page.waitForFunction((want) => (window.__store.getState().selection?.nodeId ?? null) === want, expected, { timeout: 3_000 }).catch(() => {})
    const selection = await selectionOf(page)
    if (expected === null) check(selection === null, `lockClickThrough clear: selection ${JSON.stringify(selection)}, expected null`)
    else check(selection?.nodeId === expected, `lockClickThrough pass-through (${point.prop}): selected ${selection?.nodeId}, expected ${expected}`)
  }
  // marquee: Ctrl+drag across the whole canvas never picks a locked prop
  const box = await page.locator('.t3d-viewport-canvas').boundingBox()
  const corners = await page.evaluate(({ x, y, width, height }) => {
    const canvas = document.querySelector('.t3d-viewport-canvas')
    const at = (fx, fy) => ({ x: Math.round(x + width * fx), y: Math.round(y + height * fy) })
    const options = [[at(0.03, 0.03), at(0.97, 0.97)], [at(0.97, 0.03), at(0.03, 0.97)], [at(0.03, 0.97), at(0.97, 0.03)], [at(0.97, 0.97), at(0.03, 0.03)]]
    return options.find(([a]) => document.elementFromPoint(a.x, a.y) === canvas) ?? null
  }, box)
  check(!!corners, 'lockClickThrough marquee: no canvas corner to start the drag on')
  const [a, b] = corners
  await page.keyboard.down('Control')
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  for (let i = 1; i <= 10; i += 1) await page.mouse.move(a.x + ((b.x - a.x) * i) / 10, a.y + ((b.y - a.y) * i) / 10)
  await page.mouse.up()
  await page.keyboard.up('Control')
  const marquee = (await selectionOf(page))?.nodeIds ?? []
  const picked = marquee.map((id) => types.get(id))
  check(marquee.length > 0 && picked.some((t) => t === 'character' || t === 'camera'),
    `lockClickThrough marquee: selection ${JSON.stringify(marquee)} has no character or camera`)
  check(!picked.some((t) => PROP_TYPES.includes(t)), `lockClickThrough marquee: selection ${JSON.stringify(marquee)} holds a locked prop`)
  // a locked node stays selectable from its Object panel row
  await selectRow(page, '门', 'door', 'lockClickThrough locked row')
  // one undo step each way (D-03)
  const propsLocked = (want) => (window.__store.getState().doc?.content.nodes ?? [])
    .filter((n) => n.type === 'prop' || n.type === 'primitive').every((n) => !!n.locked === want)
  await clickCanvas(page)
  await page.keyboard.press('Control+z')
  check(await page.waitForFunction(propsLocked, false, { timeout: 3_000 }).then(() => true, () => false),
    'lockClickThrough: one Ctrl+Z did not unlock every prop')
  await page.keyboard.press('Control+Shift+z')
  check(await page.waitForFunction(propsLocked, true, { timeout: 3_000 }).then(() => true, () => false),
    'lockClickThrough: Ctrl+Shift+Z did not lock the props again')
  await unlockAll(page, 'lockClickThrough')
  await page.evaluate((f) => window.__store.getState().setFrame(f), frame)
  await toDirector(page)
  return { points: points.length, pass: `${pass.prop} -> ${pass.expected}`, marquee: marquee.length }
}

// ---- 05-26 move bars on the camera lanes, read-only Director clips in Scene (D-17)

const camClipOf = (page, id) => page.evaluate((c) => {
  const clip = window.__store.getState().doc?.content.timeline.animation.cameraMotionClips.find((x) => x.id === c)
  return clip ? { start: clip.frameStart, end: clip.frameEnd, camera: clip.target.nodeId } : null
}, id)

async function trimMoveBar(page) {
  const clipId = await page.evaluate(() => {
    const bars = [...document.querySelectorAll('[data-director-move-bar]')].map((b) => b.dataset.directorMoveBar)
    return bars.find((id) => document.querySelector(`[data-director-move-hold="${id}"]`)) ?? null
  })
  check(!!clipId, 'trimMoveBar: no move bar with a hold tail on the camera lanes')
  const cutId = clipId.replace(/__move$/, '')
  const holdId = `${cutId}__hold`
  const before = await camClipOf(page, clipId)
  const holdBefore = await camClipOf(page, holdId)
  check(!!before && !!holdBefore && holdBefore.start === before.end + 1, `trimMoveBar: ${clipId} ${JSON.stringify(before)} hold ${JSON.stringify(holdBefore)}`)

  // drag the end edge 20 px left
  const edge = page.locator(`[data-director-move-bar="${clipId}"] [data-director-move-edge="end"]`)
  await edge.scrollIntoViewIfNeeded()
  const box = await edge.boundingBox()
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(x - (20 * i) / 8, y)
  await page.mouse.up()
  await page.waitForFunction(([c, e]) => {
    const clip = window.__store.getState().doc?.content.timeline.animation.cameraMotionClips.find((x) => x.id === c)
    return !!clip && clip.frameEnd < e
  }, [clipId, before.end], { timeout: 10_000 }).catch(() => {})
  const after = await camClipOf(page, clipId)
  check(after.start === before.start && after.end < before.end, `trimMoveBar: ${clipId} ${JSON.stringify(before)} -> ${JSON.stringify(after)}`)
  const hold = await camClipOf(page, holdId)
  check(!!hold && hold.start === after.end + 1 && hold.end === holdBefore.end, `trimMoveBar: hold ${JSON.stringify(holdBefore)} -> ${JSON.stringify(hold)}, move end ${after.end}`)
  await page.waitForSelector('[data-director-move-status="edited"]', { timeout: 5_000 }).catch(() => {})
  check(await page.locator(`[data-director-cut="${cutId}"].is-selected`).count() === 1, `trimMoveBar: cut ${cutId} is not selected`)
  check(await page.locator('[data-director-move-status="edited"]').count() === 1, 'trimMoveBar: the cut inspector does not say edited')
  check(await page.locator('[data-director-recompile]').count() === 1, 'trimMoveBar: no Recompile button')

  // Scene: the move and its hold are read-only blocks
  await toScene(page)
  const block = page.locator(`[data-director-scene-clip="${clipId}"]`)
  if (!(await block.count())) {
    const node = page.locator(`[data-timeline-node="${after.camera}"]`)
    if (!(await node.count())) await page.locator('.t3d-timeline-hint-anchor .t3d-gizmo-btn').click()
    const twisty = node.locator('.t3d-timeline-twisty').first()
    await twisty.scrollIntoViewIfNeeded()
    if ((await twisty.getAttribute('aria-expanded')) !== 'true') await twisty.click()
  }
  await block.waitFor({ timeout: 10_000 })
  check(await page.locator(`[data-director-scene-clip="${holdId}"]`).count() === 1, `trimMoveBar: no Scene block for ${holdId}`)
  check(await page.locator(`[data-clip-id="${clipId}"], [data-clip-id="${holdId}"]`).count() === 0, 'trimMoveBar: Scene renders an editable ClipBlock for a Director clip')
  await block.scrollIntoViewIfNeeded()
  await block.click()
  const selection = await page.evaluate(() => window.__store.getState().selection)
  check(selection?.kind !== 'clip', `trimMoveBar: a Scene click selected the clip upstream (${JSON.stringify(selection)})`)
  await page.waitForSelector('[data-director-menu-note]', { timeout: 5_000 }).catch(() => {})
  check(await page.locator('[data-director-menu-note]').isVisible(), 'trimMoveBar: no read-only note after the click')
  check(await page.locator('[data-director-menu="open-director"]').count() === 1, 'trimMoveBar: no Open in Director button')
  // a character may still be selected from dragPathStart: clear it, so Delete has nothing upstream to remove
  await page.evaluate(() => window.__store.getState().select(null))
  check(await page.evaluate(() => window.__store.getState().selection) === null, 'trimMoveBar: the upstream selection did not clear')
  await page.keyboard.press('Escape')
  check(await page.locator('[data-director-menu-note]').count() === 0, 'trimMoveBar: Escape did not close the note')
  await page.keyboard.press('Delete')
  check(JSON.stringify(await camClipOf(page, clipId)) === JSON.stringify(after), 'trimMoveBar: Delete in Scene changed the Director clip')

  // Open in Director: back in the Director on that cut, playhead at its start
  await block.click()
  await page.locator('[data-director-menu="open-director"]').click()
  await page.waitForSelector('[data-director-body]', { timeout: 10_000 })
  const cut = (await pageCuts(page)).find((c) => c.id === cutId)
  await page.waitForFunction((f) => Number(document.querySelector('[data-director-playhead]')?.getAttribute('data-director-playhead')) === f, cut.start, { timeout: 5_000 }).catch(() => {})
  check(await page.locator(`[data-director-cut="${cutId}"].is-selected`).count() === 1, `trimMoveBar: Open in Director did not select ${cutId}`)
  check(await playheadOf(page) === cut.start, `trimMoveBar: Open in Director playhead ${await playheadOf(page)}, expected ${cut.start}`)

  // Ctrl+Z restores frameEnd and the hold
  const restored = {
    fn: ([c, h, e, hs]) => {
      const clips = window.__store.getState().doc?.content.timeline.animation.cameraMotionClips ?? []
      return clips.find((x) => x.id === c)?.frameEnd === e && clips.find((x) => x.id === h)?.frameStart === hs
    },
    arg: [clipId, holdId, before.end, holdBefore.start],
  }
  await shortcut(page, 'Director move bar trim, Ctrl+Z', 'Control+z', restored, () => window.__store.getState().undo())
  check((await camClipOf(page, clipId)).end === before.end, 'trimMoveBar: Ctrl+Z did not restore frameEnd')
  return { clipId, from: before.end, to: after.end, hold: hold.start }
}

async function saveAndCompare(page, base, id, cuts) {
  const error = await page.evaluate(() => window.__store.getState().save({ captureCover: false }))
  check(!error, `save failed: ${error}`)
  const state = await getJson(`${base}/api/projects/${encodeURIComponent(id)}/state`)
  check(state.status === 200, `GET state: HTTP ${state.status}`)
  const ed = state.body.document.content.editorial
  const seq = ed.sequences.find((s) => s.id === ed.activeSequenceId)
  const saved = seq.clips.map((c) => ({ id: c.id, camera: c.cameraNodeId, start: c.sourceFrameStart, end: c.sourceFrameEnd }))
  check(JSON.stringify(saved) === JSON.stringify(cuts), `saved cut list differs:\n${JSON.stringify(saved)}\n${JSON.stringify(cuts)}`)
}

const pageWaypoint = (page, clipId, waypointId) => page.evaluate(([c, w]) => {
  const clips = window.__store.getState().doc?.content.timeline.animation.waypointPathClips ?? []
  return clips.find((clip) => clip.id === c)?.waypoints.find((wp) => wp.id === w) ?? null
}, [clipId, waypointId])

async function dragWaypoint(page, base, id) {
  await page.keyboard.press('c')
  await page.waitForSelector('[data-director-badge="free"]', { timeout: 10_000 })
  const handle = page.locator('[data-director-waypoint]').first()
  await handle.waitFor({ state: 'visible', timeout: 10_000 })
  const [clipId, waypointId] = (await handle.getAttribute('data-director-waypoint')).split(':')
  const before = await pageWaypoint(page, clipId, waypointId)
  check(!!before, `waypoint ${clipId}:${waypointId} not in the store`)
  const box = await handle.boundingBox()
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 10; i += 1) await page.mouse.move(x + 6 * i, y)
  await page.mouse.up()
  await page.waitForFunction(([c, w, bx, bz]) => {
    const clips = window.__store.getState().doc?.content.timeline.animation.waypointPathClips ?? []
    const wp = clips.find((clip) => clip.id === c)?.waypoints.find((p) => p.id === w)
    return !!wp && (wp.x !== bx || wp.z !== bz)
  }, [clipId, waypointId, before.x, before.z], { timeout: 10_000 }).catch(() => {})
  const after = await pageWaypoint(page, clipId, waypointId)
  check(!!after && (after.x !== before.x || after.z !== before.z), `waypoint drag: store ${JSON.stringify(before)} -> ${JSON.stringify(after)}`)
  check(after.frame === before.frame, `waypoint drag changed the time: ${before.frame} -> ${after.frame}`)
  const error = await page.evaluate(() => window.__store.getState().save({ captureCover: false }))
  check(!error, `save after the waypoint drag failed: ${error}`)
  const state = await getJson(`${base}/api/projects/${encodeURIComponent(id)}/state`)
  check(state.status === 200, `GET state: HTTP ${state.status}`)
  const saved = (state.body.document.content.timeline.animation.waypointPathClips ?? [])
    .find((clip) => clip.id === clipId)?.waypoints.find((wp) => wp.id === waypointId)
  check(!!saved, `saved path lost waypoint ${clipId}:${waypointId}`)
  check(saved.x !== before.x || saved.z !== before.z, `saved waypoint did not move: ${JSON.stringify(saved)}`)
  check(saved.x === after.x && saved.z === after.z, `saved waypoint ${JSON.stringify(saved)} differs from the page ${JSON.stringify(after)}`)
  return { clipId, waypointId, from: [before.x, before.z], to: [saved.x, saved.z] }
}

const nodePosition = (page, nodeId) => page.evaluate((n) => {
  const node = window.__store.getState().doc?.content.nodes.find((nd) => nd.id === n)
  return node ? { ...node.transform.position } : null
}, nodeId)

const samePosition = {
  fn: ([n, want]) => {
    const p = window.__store.getState().doc?.content.nodes.find((nd) => nd.id === n)?.transform.position
    return !!p && p.x === want.x && p.y === want.y && p.z === want.z
  },
}

async function dragPathStart(page, base, id) {
  await page.waitForSelector('[data-director-badge="free"]', { timeout: 10_000 })
  const handle = page.locator('[data-director-start-handle]').first()
  await handle.waitFor({ state: 'visible', timeout: 10_000 })
  const clipId = await handle.getAttribute('data-director-start-handle')
  const nodeId = await page.evaluate((c) => (window.__store.getState().doc?.content.timeline.animation.waypointPathClips ?? [])
    .find((clip) => clip.id === c)?.target.nodeId ?? null, clipId)
  check(!!nodeId, `dragPathStart: path ${clipId} has no character`)
  const before = await nodePosition(page, nodeId)
  const box = await handle.boundingBox()
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 10; i += 1) await page.mouse.move(x + 4 * i, y)
  await page.mouse.up()
  await page.waitForFunction(([n, b]) => {
    const p = window.__store.getState().doc?.content.nodes.find((nd) => nd.id === n)?.transform.position
    return !!p && (p.x !== b.x || p.z !== b.z)
  }, [nodeId, before], { timeout: 10_000 }).catch(() => {})
  const after = await nodePosition(page, nodeId)
  check(!!after && (after.x !== before.x || after.z !== before.z), `dragPathStart: ${nodeId} ${JSON.stringify(before)} -> ${JSON.stringify(after)}`)
  check(after.y === before.y, `dragPathStart: y changed ${before.y} -> ${after.y}`)
  const selected = await page.evaluate(() => window.__store.getState().selection)
  check(selected?.kind === 'node' && selected.nodeId === nodeId, `dragPathStart: selection ${JSON.stringify(selected)}, expected the character`)
  const back = await shortcut(page, 'Director path start drag, Ctrl+Z', 'Control+z', { ...samePosition, arg: [nodeId, before] },
    () => window.__store.getState().undo())
  check(back, 'dragPathStart: Ctrl+Z did not restore the placed position')
  const again = await shortcut(page, 'Director path start drag, Ctrl+Shift+Z', 'Control+Shift+z', { ...samePosition, arg: [nodeId, after] },
    () => window.__store.getState().redo())
  check(again, 'dragPathStart: Ctrl+Shift+Z did not re-apply the placed position')
  const error = await page.evaluate(() => window.__store.getState().save({ captureCover: false }))
  check(!error, `save after the start drag failed: ${error}`)
  const state = await getJson(`${base}/api/projects/${encodeURIComponent(id)}/state`)
  check(state.status === 200, `GET state: HTTP ${state.status}`)
  const saved = state.body.document.content.nodes.find((nd) => nd.id === nodeId)?.transform.position
  check(!!saved && saved.x === after.x && saved.y === after.y && saved.z === after.z,
    `saved ${nodeId} position ${JSON.stringify(saved)} differs from the page ${JSON.stringify(after)}`)
  return { clipId, nodeId, from: [before.x, before.z], to: [after.x, after.z] }
}

const counterWait = (page, clipId) => page.evaluate((c) => {
  const clips = window.__store.getState().doc?.content.timeline.animation.waypointPathClips ?? []
  return clips.find((clip) => clip.id === c)?.waypoints.find((w) => w.id === 'counter')?.wait ?? 0
}, clipId)

async function waitFromZero(page, clipId) {
  const key = `${clipId}:counter`
  const before = await pageWaypoint(page, clipId, 'counter')
  check(!!before && (before.wait ?? 0) === 0, `waitFromZero: ${key} should start without a wait: ${JSON.stringify(before)}`)
  const grip = page.locator(`[data-director-hold-grip="${key}"]`)
  await grip.scrollIntoViewIfNeeded()
  const box = await grip.boundingBox()
  check(!!box, `waitFromZero: no grip for ${key}`)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 10; i += 1) await page.mouse.move(x + 3 * i, y)
  await page.mouse.up()
  await page.waitForFunction(([c]) => {
    const clips = window.__store.getState().doc?.content.timeline.animation.waypointPathClips ?? []
    return (clips.find((clip) => clip.id === c)?.waypoints.find((w) => w.id === 'counter')?.wait ?? 0) > 0
  }, [clipId], { timeout: 10_000 }).catch(() => {})
  const dragged = await pageWaypoint(page, clipId, 'counter')
  check((dragged?.wait ?? 0) > 0, `waitFromZero: grip drag left ${JSON.stringify(dragged)}`)
  check(dragged.frame === before.frame, `waitFromZero: the arrival moved ${before.frame} -> ${dragged.frame}`)
  check(await page.locator(`[data-director-hold="${key}"]`).count() === 1, `waitFromZero: no hold bar for ${key}`)

  await page.locator(`[data-director-marker="${key}"]`).click({ button: 'right' })
  const item = page.locator('[data-director-menu="add-wait"]')
  await item.waitFor({ state: 'visible', timeout: 5_000 })
  await item.click()
  const fps = await page.evaluate(() => window.__store.getState().doc.content.timeline.fps)
  const clip = await page.evaluate((c) => (window.__store.getState().doc?.content.timeline.animation.waypointPathClips ?? [])
    .find((cl) => cl.id === c), clipId)
  const index = clip.waypoints.findIndex((w) => w.id === 'counter')
  const next = clip.waypoints[index + 1]
  // addWaitSeconds: + fps frames, clamped like setWaypointWait (the next arrival stays later)
  const want = next ? Math.min(dragged.wait + fps, next.frame - dragged.frame - 1) : dragged.wait + fps
  await page.waitForFunction(([c, w]) => {
    const clips = window.__store.getState().doc?.content.timeline.animation.waypointPathClips ?? []
    return clips.find((cl) => cl.id === c)?.waypoints.find((p) => p.id === 'counter')?.wait === w
  }, [clipId, want], { timeout: 5_000 }).catch(() => {})
  const added = await counterWait(page, clipId)
  check(added === want, `waitFromZero: Add 1 s wait left ${added}, expected ${want}`)
  check(await item.count() === 0, 'waitFromZero: the menu stayed open')
  return { key, dragged: dragged.wait, added }
}

async function colourCharacter(page, base, id) {
  const names = page.locator('[data-director-character]')
  check((await names.count()) >= 2, 'fewer than two character lanes')
  const nodeId = await names.nth(1).getAttribute('data-director-character')
  await names.nth(1).scrollIntoViewIfNeeded()
  await names.nth(1).click()
  const selected = await page.evaluate(() => window.__store.getState().selection?.nodeId ?? null)
  check(selected === nodeId, `lane name click selected ${selected}, expected ${nodeId}`)
  const swatch = page.locator(`[data-director-identity="${nodeId}"] [data-director-swatch="green"]`)
  await swatch.waitFor({ state: 'visible', timeout: 10_000 })
  await swatch.click()
  await page.waitForFunction((n) => {
    const node = window.__store.getState().doc?.content.nodes.find((x) => x.id === n)
    return node?.director?.color?.name === 'green'
  }, nodeId, { timeout: 10_000 }).catch(() => {})
  const color = await page.evaluate((n) => window.__store.getState().doc?.content.nodes.find((x) => x.id === n)?.director?.color ?? null, nodeId)
  check(color?.name === 'green' && color?.hex === '#1E9E46', `identity colour in the store: ${JSON.stringify(color)}`)
  const error = await page.evaluate(() => window.__store.getState().save({ captureCover: false }))
  check(!error, `save after the colour change failed: ${error}`)
  const state = await getJson(`${base}/api/projects/${encodeURIComponent(id)}/state`)
  check(state.status === 200, `GET state: HTTP ${state.status}`)
  const saved = state.body.document.content.nodes.find((n) => n.id === nodeId)?.director?.color
  check(saved?.name === 'green', `saved identity colour: ${JSON.stringify(saved)}`)
  return { nodeId, color: saved }
}

const pageLines = (page, nodeId) => page.evaluate((n) =>
  (window.__store.getState().doc?.content.timeline.animation.scriptClips ?? [])
    .filter((c) => c.target?.nodeId === n && c.kind === 'dialogue')
    .map((c) => ({ id: c.id, text: c.text, start: c.frameStart, end: c.frameEnd })), nodeId)

async function addDialogue(page, base, id) {
  const nodeId = await page.locator('[data-director-character]').first().getAttribute('data-director-character')
  const row = page.locator(`[data-director-script-row="${nodeId}:dialogue"]`)
  await row.scrollIntoViewIfNeeded()
  const before = await pageLines(page, nodeId)
  const busy = (f) => before.some((c) => c.start <= f && f <= c.end)
  let from = 20
  while (busy(from) || busy(from + 40)) from += 10
  const a = await edgeX(row, from)
  const b = await edgeX(row, from + 40)
  await page.mouse.move(a.x + 1, a.y)
  await page.mouse.down()
  for (let i = 1; i <= 8; i += 1) await page.mouse.move(a.x + 1 + ((b.x - a.x) * i) / 8, a.y)
  await page.mouse.up()
  const input = page.locator('[data-director-line-input]')
  await input.waitFor({ state: 'visible', timeout: 10_000 })
  await input.fill('Hello?')
  await input.press('Enter')
  await page.waitForFunction((n) => (window.__store.getState().doc?.content.timeline.animation.scriptClips ?? [])
    .some((c) => c.target?.nodeId === n && c.kind === 'dialogue' && c.text === 'Hello?'), nodeId, { timeout: 10_000 }).catch(() => {})
  const line = (await pageLines(page, nodeId)).find((c) => c.text === 'Hello?')
  check(!!line, `no "Hello?" dialogue line for ${nodeId} in the store`)
  check(line.start === from && line.end === from + 39, `new line range ${line.start}..${line.end}, expected ${from}..${from + 39}`)
  check(await page.locator(`[data-director-line="${line.id}"]`).count() === 1, 'the new line block is not on the lane')
  const error = await page.evaluate(() => window.__store.getState().save({ captureCover: false }))
  check(!error, `save after adding the line failed: ${error}`)
  const state = await getJson(`${base}/api/projects/${encodeURIComponent(id)}/state`)
  check(state.status === 200, `GET state: HTTP ${state.status}`)
  const saved = (state.body.document.content.timeline.animation.scriptClips ?? []).find((c) => c.id === line.id)
  check(saved?.kind === 'dialogue' && saved.text === 'Hello?' && saved.target?.nodeId === nodeId,
    `saved line: ${JSON.stringify(saved)}`)
  await page.locator('[data-director-body]').click({ position: { x: 5, y: 5 } }).catch(() => {})
  await page.keyboard.press('Control+z')
  await page.waitForFunction((lid) => !(window.__store.getState().doc?.content.timeline.animation.scriptClips ?? [])
    .some((c) => c.id === lid), line.id, { timeout: 10_000 }).catch(() => {})
  check(!(await pageLines(page, nodeId)).some((c) => c.id === line.id), 'Ctrl+Z did not remove the new line')
  check(await page.locator(`[data-director-line="${line.id}"]`).count() === 0, 'the line block is still on the lane after Ctrl+Z')
  return { nodeId, line }
}

// ---- 05.1-03 Path tool hidden, capsule view (D-05, D-06)

async function pathToolHidden(page) {
  const counts = () => page.evaluate(() => ({
    path: document.querySelectorAll('.t3d-gizmo-toolbar .t3d-path-draw-btn').length,
    toggle: document.querySelectorAll('.t3d-gizmo-toolbar [data-proxy-view]').length,
  }))
  await toScene(page)
  const scene = await counts()
  check(scene.path === 0, `pathToolHidden Scene: ${scene.path} Path buttons in the tool group`)
  check(scene.toggle === 1, `pathToolHidden Scene: ${scene.toggle} capsule-view toggles in the tool group`)
  await toDirector(page)
  const director = await counts()
  check(director.path === 0, `pathToolHidden Director: ${director.path} Path buttons in the tool group`)
  check(director.toggle === 1, `pathToolHidden Director: ${director.toggle} capsule-view toggles in the tool group`)
}

/** Per character root of the doc: proxies, visible real meshes, proxy body colour (#RRGGBB). */
const proxyState = (page) => page.evaluate(() => {
  const doc = window.__store.getState().doc
  const ids = (doc?.content.nodes ?? []).filter((n) => n.type === 'character').map((n) => n.id)
  return ids.map((id) => {
    const root = window.__stage.scene.children.find((c) => c.name === id && c.userData.isRiggedCharacter)
    if (!root) return { id, root: false, proxies: 0, visible: 0, body: null }
    const proxies = root.children.filter((c) => c.name === 't3d-proxy')
    let visible = 0
    for (const child of root.children) {
      if (child.name === 't3d-proxy') continue
      child.traverse((o) => { if (o.isMesh && o.visible) visible += 1 })
    }
    const body = proxies[0]?.getObjectByName('t3d-proxy-body')?.material?.color
    return { id, root: true, proxies: proxies.length, visible, body: body ? `#${body.getHexString().toUpperCase()}` : null }
  })
})
const docJson = (page) => page.evaluate(() => JSON.stringify(window.__store.getState().doc))

async function proxyView(page, base, id) {
  const toggle = page.locator('.t3d-gizmo-toolbar [data-proxy-view]')
  check((await toggle.getAttribute('data-proxy-view')) === 'off', 'proxyView: the capsule view is not off at first')
  const before = await docJson(page)
  const start = await proxyState(page)
  check(start.length >= 2 && start.every((r) => r.root && r.proxies === 0 && r.visible > 0),
    `proxyView: character roots before the toggle ${JSON.stringify(start)}`)
  const show = await getJson(`${base}/api/projects/${encodeURIComponent(id)}/director/show`)
  check(show.status === 200, `proxyView: GET director show HTTP ${show.status}`)
  const resolved = new Map((show.body.characters ?? []).map((c) => [c.id, c.color]))

  await toggle.click()
  await page.waitForFunction(() => {
    const doc = window.__store.getState().doc
    return (doc?.content.nodes ?? []).filter((n) => n.type === 'character').every((n) => {
      const root = window.__stage.scene.children.find((c) => c.name === n.id && c.userData.isRiggedCharacter)
      return root?.children.some((c) => c.name === 't3d-proxy')
    })
  }, null, { timeout: 10_000 }).catch(() => {})
  check((await toggle.getAttribute('data-proxy-view')) === 'on', 'proxyView: data-proxy-view is not on after the click')
  const on = await proxyState(page)
  for (const r of on) {
    check(r.proxies === 1, `proxyView on: ${r.id} has ${r.proxies} proxies`)
    check(r.visible === 0, `proxyView on: ${r.id} still shows ${r.visible} real meshes`)
    const color = resolved.get(r.id)
    check(!!color && r.body === color.hex, `proxyView on: ${r.id} body ${r.body}, identity ${JSON.stringify(color)}`)
  }
  const sources = new Set(on.map((r) => resolved.get(r.id)?.source))
  check(sources.has('set') && sources.has('default'), `proxyView: colour sources ${[...sources].join(', ')} (need set and default)`)
  check((await docJson(page)) === before, 'proxyView: the toggle changed the document')

  const frame = await page.evaluate(() => window.__store.getState().frame)
  await seekRuler(page, frame > 40 ? 20 : 60)
  await page.waitForFunction((f) => window.__store.getState().frame !== f, frame, { timeout: 5_000 }).catch(() => {})
  await page.waitForTimeout(300)
  const seeked = await proxyState(page)
  check(seeked.every((r) => r.proxies === 1 && r.visible === 0), `proxyView after a seek: ${JSON.stringify(seeked)}`)

  await toggle.click()
  await page.waitForFunction(() => document.querySelector('.t3d-gizmo-toolbar [data-proxy-view]')?.getAttribute('data-proxy-view') === 'off',
    null, { timeout: 5_000 }).catch(() => {})
  check((await toggle.getAttribute('data-proxy-view')) === 'off', 'proxyView: data-proxy-view is not off after the second click')
  const off = await proxyState(page)
  for (const r of off) {
    const was = start.find((x) => x.id === r.id)
    check(r.proxies === 0, `proxyView off: ${r.id} keeps ${r.proxies} proxies`)
    check(r.visible === was?.visible, `proxyView off: ${r.id} shows ${r.visible} real meshes, ${was?.visible} before`)
  }
  check((await docJson(page)) === before, 'proxyView: the document changed after the toggle off')
  await page.evaluate((f) => window.__store.getState().setFrame(f), frame)
  return { roots: on.length, colors: on.map((r) => `${r.id} ${r.body} (${resolved.get(r.id)?.source})`) }
}

async function seekRuler(page, frame) {
  const ruler = page.locator('[data-director-ruler]')
  await ruler.scrollIntoViewIfNeeded()
  const at = await edgeX(ruler, frame + 0.5)
  await ruler.click({ position: { x: at.x - (await ruler.boundingBox()).x, y: 8 } })
}

async function speechLines(page) {
  const lines = await page.evaluate(() => (window.__store.getState().doc?.content.timeline.animation.scriptClips ?? [])
    .filter((c) => c.kind === 'dialogue')
    .map((c) => ({ id: c.id, start: c.frameStart, end: c.frameEnd, offscreen: c.director?.offscreen === true })))
  const spoken = lines.find((l) => !l.offscreen)
  const voice = lines.find((l) => l.offscreen)
  check(!!spoken && !!voice, `fixture dialogue lines: ${JSON.stringify(lines)}`)
  if ((await page.getAttribute('[data-director-badge]', 'data-director-badge')) !== 'cut') await page.keyboard.press('c')
  await page.waitForSelector('[data-director-badge="cut"]', { timeout: 10_000 })
  await seekRuler(page, Math.floor((spoken.start + spoken.end) / 2))
  const shown = await page.waitForSelector(`[data-director-bubble="${spoken.id}"], [data-director-subtitle="${spoken.id}"]`, { timeout: 10_000 })
    .then(() => true, () => false)
  check(shown, `no bubble or subtitle for ${spoken.id} in Cut view`)
  const bubble = (await page.locator(`[data-director-bubble="${spoken.id}"]`).count()) === 1
  await seekRuler(page, Math.floor((voice.start + voice.end) / 2))
  const sub = await page.waitForSelector(`[data-director-subtitle="${voice.id}"]`, { timeout: 10_000 }).then(() => true, () => false)
  check(sub, `no subtitle for the voice-over ${voice.id}`)
  check(await page.locator(`[data-director-bubble="${voice.id}"]`).count() === 0, 'a voice-over line shows as a bubble')
  await page.locator('[data-director-lines]').click()
  check(await page.locator('[data-director-subtitle], [data-director-bubble]').count() === 0, 'Lines off still shows lines')
  await page.locator('[data-director-lines]').click()
  await page.waitForSelector(`[data-director-subtitle="${voice.id}"]`, { timeout: 10_000 })
  await seekRuler(page, Math.floor((spoken.start + spoken.end) / 2))
  await page.waitForSelector(`[data-director-bubble="${spoken.id}"], [data-director-subtitle="${spoken.id}"]`, { timeout: 10_000 })
  return { spoken: spoken.id, voice: voice.id, bubble }
}

// ---- export dialog (05-18). Never clicks Open folder (it would open Explorer on the operator's desktop).

const FIGURE_GUARD = 'The coloured figures in <Video 1> only mark who is who; clothing and appearance come from the pictures.'
const exportState = (page) => page.getAttribute('[data-director-export-dialog]', 'data-director-export-state')
// read without auto-waiting (a locator's textContent() would wait 30 s for an error that is not there)
const exportError = (page) => page.evaluate(() => document.querySelector('[data-director-export-error]')?.textContent ?? '')

async function waitExportState(page, states, timeout, what) {
  const ok = await page.waitForFunction((list) => list.includes(
    document.querySelector('[data-director-export-dialog]')?.getAttribute('data-director-export-state'),
  ), states, { timeout, polling: 250 }).then(() => true, () => false)
  const state = await exportState(page)
  const error = await exportError(page)
  check(ok, `${what}: export state ${state}, expected ${states.join('|')}${error ? ` (${error})` : ''}`)
  return state
}

/** Picks option `index` of the dialog dropdown `key` (labels are localized; the order is ExportOptions' CHOICES). */
async function chooseExportOption(page, key, index) {
  await page.locator(`[data-director-export-option="${key}"] .t3d-dropdown-trigger`).click()
  const option = page.locator('.t3d-dropdown-menu [role="option"]').nth(index)
  await option.waitFor({ state: 'visible', timeout: 5_000 })
  await option.click()
}

async function openExportDialog(page) {
  const button = page.locator('[data-director-export]')
  check(await button.isEnabled(), 'the Export button is disabled for a CLI project')
  await button.click()
  await page.waitForSelector('[data-director-export-dialog]', { timeout: 10_000 })
  check(await exportState(page) === 'options', 'the export dialog does not open on its options')
}

async function runPreview(page, what) {
  const started = Date.now()
  await page.locator('[data-director-export-preview-run]').click()
  await waitExportState(page, ['preview', 'failed'], 120_000, what)
  check(await exportState(page) === 'preview', `${what}: preview failed: ${await exportError(page)}`)
  return Date.now() - started
}

async function exportPreviewGeneric(page) {
  const ms = await runPreview(page, 'generic preview')
  const shots = await page.locator('[data-director-shot]').count()
  const cuts = await page.locator('[data-director-cut]').count()
  check(shots === cuts && shots > 0, `generic preview: ${shots} shot rows for ${cuts} cuts on the page`)
  check(await page.locator('[data-director-prompt]').count() === 0, 'generic preview shows a prompt box')
  return { shots, ms }
}

async function exportPreviewH3(page) {
  await chooseExportOption(page, 'profile', 1) // h3; its default prompt style is ranges (profiles.ts)
  check(await exportState(page) === 'options', 'changing the profile did not return to the options')
  const ms = await runPreview(page, 'h3 preview')
  const prompt = await page.locator('[data-director-prompt]').textContent()
  check(!!prompt, 'h3 preview: no prompt box')
  const figures = prompt.split('\n').filter((line) => /^In <Video 1>, the .+ figure is a person\.$/.test(line))
  check(figures.length >= 1, `h3 ranges prompt: no "In <Video 1>, the … figure is a person." line:\n${prompt.slice(0, 600)}`)
  check(prompt.includes(FIGURE_GUARD), 'h3 ranges prompt: no guard line')
  check(!prompt.includes('<Picture'), 'h3 ranges prompt box carries <Picture N> although the project has no references')
  // the prompt style shapes the segment prompts (the bundle prompt stays time ranges)
  await chooseExportOption(page, 'promptStyle', 2) // h3-shots
  const msShots = await runPreview(page, 'h3-shots preview')
  const segments = await page.locator('[data-director-segment-prompt]').allTextContents()
  check(segments.length > 0, 'h3-shots preview: no segment prompts')
  let guarded = 0
  for (const [i, text] of segments.entries()) {
    const start = text.indexOf('subject_definitions:')
    const end = text.indexOf('detailed_description:')
    check(start === 0 && end > start, `h3-shots segment ${i + 1} is not in the h3-shots form:\n${text.slice(0, 400)}`)
    const defs = text.slice(start, end)
    if (!/ figure/.test(defs.replace(FIGURE_GUARD, ''))) continue // no character in this segment
    check(defs.includes(FIGURE_GUARD), `h3-shots segment ${i + 1}: guard line not in subject_definitions:\n${text.slice(0, 600)}`)
    guarded += 1
  }
  check(guarded > 0, 'h3-shots preview: no segment has a figure line and the guard line')
  return { figures: figures.length, ms, msShots, segments: segments.length }
}

function rangeStatus(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers: { Range: 'bytes=0-1023' } }, (res) => {
      res.resume()
      res.on('end', () => resolve({ status: res.statusCode, range: res.headers['content-range'] }))
    })
    req.on('error', reject)
  })
}

async function exportRun(page, base) {
  await chooseExportOption(page, 'profile', 0) // generic
  await chooseExportOption(page, 'shortSide', 1) // 256, the smallest valid short side
  const started = Date.now()
  await page.locator('[data-director-export-run]').click()
  await waitExportState(page, ['starting', 'running', 'done', 'failed'], 30_000, 'export run start')
  await waitExportState(page, ['done', 'failed', 'cancelled'], 300_000, 'export run')
  check(await exportState(page) === 'done', `export run ended ${await exportState(page)}: ${await exportError(page)}`)
  const ms = Date.now() - started
  const exportId = await page.getAttribute('[data-director-export-result]', 'data-director-export-result')
  const src = await page.getAttribute('[data-director-whitebox]', 'src')
  check(!!src && src.endsWith('/whitebox.mp4'), `whitebox src: ${src}`)
  const res = await rangeStatus(new URL(src, base).href)
  check(res.status === 206 && /^bytes 0-1023\/\d+$/.test(res.range ?? ''), `whitebox Range request: HTTP ${res.status} ${res.range}`)
  check(await page.locator('[data-director-prompt]').count() === 0, 'generic result shows a prompt box')
  return { exportId, ms, range: res.range }
}

/** Bundle folders under .topview-3d/exports (a killed run may leave a hidden .<id>.tmp, listed apart). */
function exportFolders(root) {
  const dir = path.join(root, '.topview-3d', 'exports')
  const names = existsSync(dir) ? readdirSync(dir) : []
  return { bundles: names.filter((n) => !n.startsWith('.')), partial: names.filter((n) => n.startsWith('.')) }
}

async function exportCancel(page, root) {
  const before = exportFolders(root).bundles.length
  await page.locator('[data-director-export-run]').click()
  // not 'done': right after the click the dialog may still show the previous run's result
  await waitExportState(page, ['running', 'failed', 'cancelled'], 120_000, 'second export start')
  check(await exportState(page) === 'running', `second export did not reach running: ${await exportState(page)}`)
  await page.locator('[data-director-export-cancel]').click()
  await waitExportState(page, ['cancelled', 'done', 'failed'], 30_000, 'cancel')
  check(await exportState(page) === 'cancelled', `cancel ended ${await exportState(page)}`)
  await new Promise((resolve) => setTimeout(resolve, 3_000))
  const after = exportFolders(root)
  check(after.bundles.length === before, `a cancelled run still wrote a bundle: ${after.bundles.join(', ')}`)
  // Escape after Cancel (05-20 fix): the Cancel button is gone, focus must be back in the dialog
  await page.keyboard.press('Escape')
  const closed = await page.waitForSelector('[data-director-export-dialog]', { state: 'detached', timeout: 5_000 })
    .then(() => true, () => false)
  check(closed, 'Escape after Cancel did not close the export dialog')
  return { partial: after.partial }
}

// ---- scene panel (05-19)

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buf) {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** A valid 8x8 RGB PNG generated here (never read from topview-demos). */
function tinyPng() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(8, 0)
  ihdr.writeUInt32BE(8, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  const rows = Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array.from({ length: 8 }, () => [200, 120, 40]).flat()])))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function timecode(frame, fps) {
  const rate = Math.max(1, Math.round(fps))
  const total = Math.max(0, Math.round(frame))
  const pad = (n) => String(n).padStart(2, '0')
  const seconds = Math.floor(total / rate)
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}:${pad(total % rate)}`
}

async function scenePanelCast(page) {
  await page.waitForSelector('[data-director-scene-panel]', { state: 'attached', timeout: 10_000 })
  // the panel shares the library's open flag; a fresh Studio cache may start with it folded
  if (await page.locator('[data-director-scene-panel].is-collapsed').count()) await page.locator('.t3d-director-scene .t3d-leftrail-expand').click()
  await page.waitForSelector('[data-director-scene-panel]', { timeout: 10_000 })
  const characters = await page.evaluate(() => window.__store.getState().doc.content.nodes
    .filter((n) => n.type === 'character').map((n) => n.id))
  const rows = await page.locator('[data-director-cast]').evaluateAll((els) => els.map((el) => el.getAttribute('data-director-cast')))
  check(characters.length > 0 && JSON.stringify(rows) === JSON.stringify(characters),
    `cast rows ${JSON.stringify(rows)}, characters ${JSON.stringify(characters)}`)
  return characters
}

async function scriptTabJump(page) {
  await page.locator('[data-director-tab="script"]').click()
  const items = page.locator('[data-director-item^="line:"]')
  check(await items.count() >= 2, 'the script tab lists fewer than two lines')
  const item = items.nth(1)
  const lineId = (await item.getAttribute('data-director-item')).slice('line:'.length)
  const { start, first, fps } = await page.evaluate((id) => {
    const content = window.__store.getState().doc.content
    const line = content.timeline.animation.scriptClips.find((c) => c.id === id)
    return { start: line.frameStart, first: content.timeline.frameStart, fps: content.timeline.fps }
  }, lineId)
  await item.click()
  await page.waitForFunction((f) => Number(document.querySelector('[data-director-playhead]')?.getAttribute('data-director-playhead')) === f,
    start, { timeout: 10_000 }).catch(() => {})
  const playhead = Number(await page.getAttribute('[data-director-playhead]', 'data-director-playhead'))
  check(playhead === start, `script item ${lineId}: playhead ${playhead}, expected the line start ${start}`)
  const shown = await page.locator('[data-director-timecode]').textContent()
  check(shown.startsWith(timecode(start - first, fps)), `timecode "${shown}" does not start at ${timecode(start - first, fps)}`)
  return { lineId, start }
}

async function bindReference(page, base, id, nodeId) {
  await page.locator(`[data-director-ref-input="${nodeId}"]`).setInputFiles({ name: 'smoke-ref.png', mimeType: 'image/png', buffer: tinyPng() })
  const input = page.locator(`[data-director-ref-description="${nodeId}"]`)
  await input.waitFor({ state: 'visible', timeout: 10_000 })
  await input.fill('smoke ref')
  await input.press('Enter')
  const deadline = Date.now() + 15_000
  let saved = null
  while (Date.now() < deadline) {
    const state = await getJson(`${base}/api/projects/${encodeURIComponent(id)}/state`)
    saved = state.body?.document?.content.nodes.find((n) => n.id === nodeId)?.director?.reference ?? null
    if (saved?.description === 'smoke ref') break
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  check(saved?.description === 'smoke ref', `reference not bound within 15 s: ${JSON.stringify(saved)}`)
  const thumb = page.locator(`[data-director-ref-thumb="${nodeId}"]`)
  await thumb.waitFor({ state: 'visible', timeout: 10_000 })
  await page.waitForFunction((n) => {
    const img = document.querySelector(`[data-director-ref-thumb="${n}"]`)
    return !!img && img.complete && img.naturalWidth > 0
  }, nodeId, { timeout: 10_000 }).catch(() => {})
  const src = await thumb.getAttribute('src')
  check(!!src && src.endsWith(`/references/${saved.file}`), `thumbnail src ${src} for ${saved.file}`)
  const res = await new Promise((resolve, reject) => {
    http.get(new URL(src, base).href, (r) => { r.resume(); r.on('end', () => resolve(r.statusCode)) }).on('error', reject)
  })
  check(res === 200, `thumbnail GET: HTTP ${res}`)
  check(await thumb.evaluate((img) => img.naturalWidth) === 8, 'the thumbnail <img> did not load the 8x8 PNG')
  return { nodeId, file: saved.file }
}

// ---- 09-05 scene templates: save -> insert -> one undo, engine world position (D-03, D-10, D-11)

const worldOf = (page, id) => page.evaluate((nodeId) => {
  const stage = window.__stage
  stage.scene.updateMatrixWorld(true)
  const object = stage.scene.getObjectByName(nodeId)
  if (!object) return null
  const v = object.getWorldPosition(object.position.clone())
  return { x: v.x, y: v.y, z: v.z }
}, id)

const nodeIdsJson = (page) => page.evaluate(() => JSON.stringify((window.__store.getState().doc?.content.nodes ?? []).map((n) => n.id).sort()))

async function waitEnabled(page, selector) {
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel)
    return !!el && !el.disabled
  }, selector, { timeout: 15_000 }).catch(() => {})
}

async function sceneTemplates(page, base, id, templates) {
  check(await page.locator('.t3d-topbar .t3d-topbar-export-btn:not([data-template-save]):not([data-model-library-button])').count() === 0, 'sceneTemplates: the director top bar shows the upstream Export button (D-08)')
  const saveSel = '.t3d-topbar [data-template-save="topbar"]'
  const save = page.locator(saveSel)
  check(await save.count() === 1 && await save.isVisible(), 'sceneTemplates: no Save as template button in the top bar')
  const source = await worldOf(page, 'smoke-box')
  // A at (-8, 30, -8) rotated 90 about y; B at local x 1 -> (-8, 30, -9); box at local (0.5, 0.25, 0) -> (-8, 30.25, -9.5)
  check(!!source && Math.abs(source.x + 8) < 1e-4 && Math.abs(source.y - 30.25) < 1e-4 && Math.abs(source.z + 9.5) < 1e-4,
    `sceneTemplates: source smoke-box world position ${JSON.stringify(source)}, expected (-8, 30.25, -9.5) (D-10)`)
  const before = await nodeIdsJson(page)
  // save through the name dialog
  await waitEnabled(page, saveSel)
  await save.click()
  const input = page.locator('[data-template-save-dialog] .t3d-template-input')
  await input.waitFor({ state: 'visible', timeout: 10_000 })
  await input.fill('smoke-set')
  await page.locator('[data-template-save-confirm]').click()
  const saved = path.join(templates, 'smoke-set', 'template.json')
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline && !existsSync(saved)) await new Promise((resolve) => setTimeout(resolve, 300))
  check(existsSync(saved), 'sceneTemplates: smoke-set/template.json not written within 30 s')
  await page.locator('[data-template-save-dialog]').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {})
  // insert from the Director scene panel
  const insertSel = '[data-director-scene-panel] [data-template-insert="panel"]'
  const insert = page.locator(insertSel)
  check(await insert.count() === 1, `sceneTemplates: ${await insert.count()} Insert template buttons in the Director scene panel`)
  await waitEnabled(page, insertSel)
  await insert.click()
  const card = page.locator('[data-template-card="smoke-set"]')
  await card.waitFor({ state: 'visible', timeout: 10_000 })
  await card.click()
  let groupId = null
  const until = Date.now() + 30_000
  while (Date.now() < until && !groupId) {
    const state = await getJson(`${base}/api/projects/${encodeURIComponent(id)}/state`)
    groupId = state.body?.document?.content.nodes.find((n) => n.type === 'group' && n.name === 'smoke-set')?.id ?? null
    if (!groupId) await new Promise((resolve) => setTimeout(resolve, 300))
  }
  check(!!groupId, 'sceneTemplates: GET state has no group named smoke-set within 30 s')
  const inPage = await page.waitForFunction((g) => (window.__store.getState().doc?.content.nodes ?? []).some((n) => n.id === g)
    && !!window.__stage.scene.getObjectByName(g), groupId, { timeout: 20_000 }).then(() => true, () => false)
  check(inPage, `sceneTemplates: group ${groupId} not in the page document and the engine after the reload`)
  const copy = await page.evaluate((g) => {
    const nodes = window.__store.getState().doc.content.nodes
    const byId = new Map(nodes.map((n) => [n.id, n]))
    const box = nodes.find((n) => n.type === 'primitive' && n.name === 'smoke-box' && n.id !== 'smoke-box')
    const parent = box ? byId.get(box.parentId) : null
    return box ? { id: box.id, parent: parent?.id ?? null, parentType: parent?.type ?? null, wrapper: parent?.parentId ?? null } : null
  }, groupId)
  check(!!copy && copy.parentType === 'group' && copy.wrapper === groupId,
    `sceneTemplates: inserted smoke-box ${JSON.stringify(copy)} is not under a template group inside ${groupId} (D-11)`)
  const placed = await worldOf(page, copy.id)
  const off = placed ? Math.max(...['x', 'y', 'z'].map((k) => Math.abs(placed[k] - source[k]))) : Infinity
  check(off < 1e-4, `sceneTemplates: inserted ${copy.id} world ${JSON.stringify(placed)}, source ${JSON.stringify(source)}`)
  // one undo step (D-03), seen in the Object panel
  await toScene(page)
  if (await page.locator('.t3d-leftrail-content.is-collapsed').count()) await page.locator('.t3d-leftrail .t3d-leftrail-expand').click()
  const row = page.locator('.t3d-leftrail-tree-main', { hasText: 'smoke-set' })
  await row.first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {})
  check(await row.count() > 0, 'sceneTemplates: no smoke-set row in the Object panel after the insert')
  const restored = { fn: (want) => JSON.stringify((window.__store.getState().doc?.content.nodes ?? []).map((n) => n.id).sort()) === want, arg: before }
  await clickHistory(page, '.t3d-topbar [data-global-undo]', restored, 'sceneTemplates one Undo')
  await row.first().waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {})
  check(await row.count() === 0, 'sceneTemplates: the smoke-set row is still in the Object panel after one Undo')
  const back = { fn: (g) => (window.__store.getState().doc?.content.nodes ?? []).some((n) => n.id === g), arg: groupId }
  await clickHistory(page, '.t3d-topbar [data-global-redo]', back, 'sceneTemplates Redo')
  await row.first().waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
  check(await row.count() > 0, 'sceneTemplates: Redo did not bring the smoke-set row back')
  await toDirector(page)
  return { groupId, box: copy.id, off }
}

// ---- 10-05 model library (LIB-02, LIB-03; D-03, D-07, D-10, D-11)

/** A GLB 2.0 with one triangle spanning 2 x 1 x 0.5 m (the 10-01 tiny_glb layout). */
function tinyGlb() {
  const data = Buffer.alloc(36)
  ;[0, 0, 0, 2, 1, 0.5, 2, 0, 0].forEach((v, i) => data.writeFloatLE(v, i * 4))
  const gltf = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 1, 0.5] }],
    bufferViews: [{ buffer: 0, byteLength: data.length }], buffers: [{ byteLength: data.length }],
  }
  let text = Buffer.from(JSON.stringify(gltf), 'utf8')
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)])
  const head = (len, type) => {
    const b = Buffer.alloc(8)
    b.writeUInt32LE(len, 0)
    b.write(type, 4, 'latin1')
    return b
  }
  const body = Buffer.concat([head(text.length, 'JSON'), text, head(data.length, 'BIN\0'), data])
  const header = Buffer.alloc(12)
  header.write('glTF', 0, 'latin1')
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + body.length, 8)
  return Buffer.concat([header, body])
}

function headOf(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      res.resume()
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] ?? '', cache: res.headers['cache-control'] ?? '' }))
    }).on('error', reject)
  })
}

/** A same-origin request from the page (the browser sets Origin and Sec-Fetch-Site, as the panel's own calls do). */
const pageFetch = (page, url, method, body) => page.evaluate(async ([u, m, b]) => {
  const init = { method: m }
  if (b) {
    const form = new FormData()
    for (const [k, v] of Object.entries(b)) {
      if (Array.isArray(v)) form.set(k, new File([new Uint8Array(v[1])], v[0]))
      else form.set(k, v)
    }
    init.body = form
  }
  const res = await fetch(u, init)
  return { status: res.status, body: await res.json().catch(() => null) }
}, [url, method, body])

/** Dispatches dragover + drop of one file named `name` on the 3D view; returns whether each was taken. */
const dropOnViewport = (page, name, type) => page.evaluate(([n, t]) => {
  const target = document.querySelector('.t3d-workspace canvas') ?? document.querySelector('.t3d-workspace')
  const dt = new DataTransfer()
  dt.items.add(new File([new Uint8Array([0x67, 0x6c, 0x54, 0x46])], n, { type: t }))
  const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt })
  target.dispatchEvent(over)
  const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })
  target.dispatchEvent(drop)
  return { over: over.defaultPrevented, drop: drop.defaultPrevented }
}, [name, type])

const modelNode = (page, predicate) => page.waitForFunction((p) => (window.__store.getState().doc?.content.nodes ?? [])
  .find((n) => n.type === 'prop' && (p.exact ? n.metadata?.modelUrl === p.exact : String(n.metadata?.modelUrl ?? '').startsWith(p.prefix)))?.id,
predicate, { timeout: 30_000 }).then((h) => h.jsonValue(), () => null)

async function modelLibrary(page, base, id, root) {
  const button = '.t3d-topbar [data-model-library-button]'
  // (a) the Models button in Director and Scene, absent in Film (D-03)
  check(await page.locator(button).count() === 1, 'modelLibrary: no Models button in the Director top bar')
  await toScene(page)
  check(await page.locator(button).count() === 1, 'modelLibrary: no Models button in the Scene top bar')
  await page.evaluate(() => window.__store.getState().setWorkspaceMode('film'))
  const hidden = await page.waitForFunction((sel) => !document.querySelector(sel), button, { timeout: 5_000 }).then(() => true, () => false)
  await page.evaluate(() => window.__store.getState().setWorkspaceMode('scene'))
  check(hidden, 'modelLibrary: the Models button shows in Film')
  await page.locator(button).waitFor({ state: 'visible', timeout: 5_000 })
  // (b) import through the route (with a browser-style PNG cover)
  const glb = [...tinyGlb()]
  const imported = await pageFetch(page, '/api/library/import', 'POST', {
    file: ['smoke-box.glb', glb], cover: ['cover.png', [...tinyPng()]], name: 'Smoke box', category: 'Smoke',
  })
  check(imported.status === 200 && imported.body?.model?.id === 'lib_smoke_box' && imported.body?.target === 'library',
    `modelLibrary: import HTTP ${imported.status} ${JSON.stringify(imported.body)}`)
  // (c) listed in the drawer with its cover
  await page.locator(button).click()
  const card = page.locator('[data-model-library-drawer] [data-model-card="lib_smoke_box"]')
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  check(await card.locator('img').count() === 1, 'modelLibrary: the lib_smoke_box card has no cover image')
  const cover = await headOf(`${base}/api/local-assets/cover/lib_smoke_box`)
  check(cover.status === 200 && cover.type.startsWith('image/png'), `modelLibrary: cover HTTP ${cover.status} ${cover.type}`)
  // (d) a card click places it; saved as the library reference; the file resolves
  await card.locator('.t3d-model-library-place').click()
  const placed = await modelNode(page, { exact: 'library:lib_smoke_box' })
  check(!!placed, 'modelLibrary: no prop with modelUrl library:lib_smoke_box after the card click')
  const saveError = await page.evaluate(() => window.__store.getState().save({ captureCover: false }))
  check(!saveError, `modelLibrary: save failed: ${saveError}`)
  const state = await getJson(`${base}/api/projects/${encodeURIComponent(id)}/state`)
  check((state.body?.document?.content.nodes ?? []).some((n) => n.metadata?.modelUrl === 'library:lib_smoke_box'),
    'modelLibrary: GET state has no prop with modelUrl library:lib_smoke_box')
  const file = await headOf(`${base}/api/local-assets/file/library%3Alib_smoke_box`)
  check(file.status === 200, `modelLibrary: library file HTTP ${file.status}`)
  // (e) the upstream Props tab search lists it (D-10)
  const search = await getJson(`${base}/api/local-assets/search?kind=prop&keyword=smoke&pageNo=1&pageSize=50`)
  check((search.body?.items ?? []).some((item) => item.id === 'lib_smoke_box'), `modelLibrary: Props search ${JSON.stringify(search.body)}`)
  // (f) delete refused while used: the route (409 naming the project) and the card menu (D-07)
  const refused = await pageFetch(page, '/api/library/lib_smoke_box', 'DELETE')
  const users = refused.body?.details?.projects ?? []
  check(refused.status === 409 && refused.body?.code === 'LIBRARY_MODEL_IN_USE'
    && users.some((p) => path.resolve(String(p.root)).toLowerCase() === path.resolve(root).toLowerCase()),
  `modelLibrary: DELETE HTTP ${refused.status} ${JSON.stringify(refused.body)}`)
  await card.locator('[data-model-card-menu]').click()
  await page.locator('[data-model-menu="delete"]').click()
  await page.locator('[data-model-delete-confirm]').click()
  const inUse = page.locator('[data-model-edit-error="LIBRARY_MODEL_IN_USE"]')
  await inUse.waitFor({ state: 'visible', timeout: 15_000 })
  const inUseText = (await inUse.textContent()) ?? ''
  await page.locator('.t3d-modal-footer .t3d-dialog-ghost').click()
  // D-11: a non-model drop is left alone; a GLB drop on the 3D view is taken and opens the import dialog
  const other = await dropOnViewport(page, 'note.txt', 'text/plain')
  check(!other.over && !other.drop && await page.locator('[data-model-import-dialog]').count() === 0,
    `modelLibrary: a .txt drop on the viewport was taken ${JSON.stringify(other)}`)
  const dropped = await dropOnViewport(page, 'smoke-drop.glb', '')
  await page.locator('[data-model-import-dialog]').waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {})
  check(dropped.over && dropped.drop && await page.locator('[data-model-import-dialog]').count() === 1,
    `modelLibrary: a .glb drop on the viewport did not open the import dialog ${JSON.stringify(dropped)}`)
  check(await page.locator('[data-model-import-name]').inputValue() === 'smoke-drop', 'modelLibrary: the dialog name is not the file name')
  await page.locator('.t3d-modal-footer .t3d-dialog-ghost').click()
  await page.locator('[data-model-import-dialog]').waitFor({ state: 'detached', timeout: 5_000 })
  // (h) the picker + dialog, This project: placed at once with a project reference; the library is unchanged
  if (!(await page.locator('[data-model-library-drawer]').count())) await page.locator(button).click()
  await page.locator('[data-model-import-input]').setInputFiles({ name: 'smoke-crate.glb', mimeType: 'model/gltf-binary', buffer: tinyGlb() })
  await page.locator('[data-model-import-dialog]').waitFor({ state: 'visible', timeout: 5_000 })
  await page.locator('[data-model-import-project]').check()
  await page.locator('[data-model-import-confirm]').click()
  await page.locator('[data-model-import-dialog]').waitFor({ state: 'detached', timeout: 60_000 }).catch(() => {})
  const local = await modelNode(page, { prefix: 'local/props/' })
  const errorText = await page.locator('[data-model-import-error]').textContent().catch(() => null)
  check(!!local, `modelLibrary: This project import placed nothing (${errorText ?? 'no dialog error'})`)
  const list = await getJson(`${base}/api/library`)
  check((list.body?.models ?? []).map((m) => m.id).join() === 'lib_smoke_box', `modelLibrary: library list ${JSON.stringify(list.body?.models)}`)
  await page.keyboard.press('Escape')
  // (g) the Director export dialog has the Props row with Clay (D-08)
  await toDirector(page)
  await openExportDialog(page)
  const row = page.locator('[data-director-export-option="props"]')
  check(await row.count() === 1, 'modelLibrary: no Props row in the export dialog')
  await chooseExportOption(page, 'props', 2)
  const clay = ((await row.locator('.t3d-dropdown-trigger').textContent()) ?? '').trim()
  check(clay.length > 0, 'modelLibrary: the Props row shows no value after picking Clay')
  await page.locator('.t3d-modal-close').last().click()
  await page.locator('[data-director-export-dialog]').waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {})
  check(await page.locator('[data-director-export-dialog]').count() === 0, 'modelLibrary: the export dialog did not close')
  return { placed, local, inUse: inUseText.trim(), clay, drop: dropped }
}

// ---- main

async function main() {
  check(PORT !== 3002, 'SMOKE_PORT must not be 3002 (the operator\'s Studio)')
  check(!['.next', '.next-dev'].includes(DIST), `NEXT_DIST_DIR ${DIST} is reserved for the operator's Studio`)
  check(existsSync(path.join(studioDir, DIST, 'BUILD_ID')), `no build in ${DIST}: run node scripts/smoke-build.mjs first`)
  const temp = mkdtempSync(path.join(tmpdir(), 'tvd-director-smoke-'))
  const root = path.join(temp, 'project')
  const cache = path.join(temp, 'cache')
  const drafts = path.join(temp, 'drafts')
  const templates = path.join(temp, 'templates')
  const library = path.join(temp, 'library') // 10-05: the smoke's own model library (created by the CLI)
  mkdirSync(drafts, { recursive: true })
  mkdirSync(templates, { recursive: true })
  let server = null
  let browser = null
  let page = null
  const external = []
  const pageErrors = []
  try {
    makeProject(root)
    const id = registerProject(cache, root)
    server = startServer({ TOPVIEW3D_CACHE_DIR: cache, TOPVIEW3D_DRAFTS_DIR: drafts, TOPVIEW3D_PROJECTS: '', TOPVIEW3D_TEMPLATES_DIR: templates, TOPVIEW3D_LIBRARY_DIR: library })
    const base = `http://127.0.0.1:${PORT}`
    await waitForServer(base, server)
    browser = await chromium.launch()
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.protocol === 'data:' || url.protocol === 'blob:' || LOCAL_HOSTS.has(url.hostname)) return route.continue()
      external.push(url.href)
      return route.abort('internetdisconnected')
    })
    page = await context.newPage()
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    page.on('console', (msg) => {
      if (msg.type() === 'error' || /Cannot update a component|while rendering a different component/.test(msg.text())) {
        pageErrors.push(`console ${msg.type()}: ${msg.text()}`)
      }
    })

    let cuts = await openDirector(page, base, id)
    cuts = await dragAssign(page, cuts)
    cuts = await splitAtPlayhead(page, cuts)
    cuts = await undoRedo(page, cuts)
    cuts = await toolbarAddShot(page, cuts)
    cuts = await insertBetweenCuts(page, cuts)
    cuts = await toolbarSplit(page, cuts)
    const beforeDelete = cuts
    cuts = await toolbarDelete(page, cuts)
    cuts = await toolbarUndoRedo(page, beforeDelete, cuts)
    const shotLabel = await cutShotLabel(page, cuts)
    const trimmed = await trimMoveBar(page)
    await saveAndCompare(page, base, id, cuts)
    await undoKeyDirector(page, cuts)
    const scene = await undoKeyScene(page)
    const buttons = await globalUndoButtons(page, cuts, scene)
    const locked = await lockClickThrough(page)
    const moved = await dragWaypoint(page, base, id)
    const started = await dragPathStart(page, base, id)
    const waited = await waitFromZero(page, started.clipId)
    const coloured = await colourCharacter(page, base, id)
    await pathToolHidden(page)
    const capsules = await proxyView(page, base, id)
    const spoken = await addDialogue(page, base, id)
    const speech = await speechLines(page)
    await openExportDialog(page)
    const generic = await exportPreviewGeneric(page)
    const h3 = await exportPreviewH3(page)
    const exported = await exportRun(page, base)
    const cancelled = await exportCancel(page, root)
    const cast = await scenePanelCast(page)
    const jumped = await scriptTabJump(page)
    const bound = await bindReference(page, base, id, cast[0])
    const tpl = await sceneTemplates(page, base, id, templates)
    const lib = await modelLibrary(page, base, id, root)
    if (process.env.SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.SMOKE_SCREENSHOT })

    const updateWarnings = pageErrors.filter((e) => /Cannot update a component|while rendering a different component/.test(e))
    check(updateWarnings.length === 0, `React update-while-rendering: ${updateWarnings.join(' | ')}`)
    check(external.length === 0, `external requests: ${external.join(', ')}`)
    if (pageErrors.length) console.warn(`director smoke: page errors (not fatal):\n  ${pageErrors.join('\n  ')}`)
    console.log(`director smoke ok (${checks} checks): ${cuts.length} cuts saved (toolbar Add shot, + insert, Split, Delete, Undo / Redo), cut ${shotLabel.cutId} label "${shotLabel.label}" -> "${shotLabel.picked}" (Ctrl+Z back to ${shotLabel.from}), move ${trimmed.clipId} end ${trimmed.from} -> ${trimmed.to} (hold from ${trimmed.hold}, read-only in Scene, Ctrl+Z), waypoint ${moved.clipId}:${moved.waypointId} ${JSON.stringify(moved.from)} -> ${JSON.stringify(moved.to)}, path start ${started.nodeId} ${JSON.stringify(started.from)} -> ${JSON.stringify(started.to)} (Ctrl+Z / Ctrl+Shift+Z), wait ${waited.key} 0 -> ${waited.dragged} -> ${waited.added} frames (grip, Add 1 s wait), ${coloured.nodeId} colour ${coloured.color.name} ${coloured.color.hex}, line ${spoken.line.id} "${spoken.line.text}" ${spoken.line.start}-${spoken.line.end} for ${spoken.nodeId} (undone), Ctrl+Z / Ctrl+Shift+Z ${undoKeyLog.length} focus states (Scene door x ${scene.from} -> ${scene.edited}), top-bar Undo / Redo in Director + Scene (door x ${buttons.scene.join(' -> ')}), lock click-through ${locked.pass} + clear, Path hidden, capsule view ${capsules.colors.join(' / ')}, marquee ${locked.marquee} unlocked ids, ${locked.points} prop points, ${speech.spoken} as ${speech.bubble ? 'bubble' : 'subtitle'} + voice-over subtitle in Cut view, export preview ${generic.shots} shots ${generic.ms} ms / h3 ${h3.ms} ms (${h3.figures} figure lines) / h3-shots ${h3.msShots} ms, run ${exported.exportId} ${exported.ms} ms (Range ${exported.range}), second run cancelled (no bundle${cancelled.partial.length ? `, partial ${cancelled.partial.join(' ')}` : ''}), scene panel ${cast.length} cast rows, 剧本 ${jumped.lineId} -> frame ${jumped.start}, reference ${bound.file} on ${bound.nodeId}, template smoke-set saved + inserted as ${tpl.groupId} (${tpl.box} world off ${tpl.off.toExponential(1)}, one Undo + Redo), library lib_smoke_box imported + placed as ${lib.placed} (delete refused: "${lib.inUse}"), This project model ${lib.local}, viewport drop ${JSON.stringify(lib.drop)}, Props ${lib.clay}, project ${id}`)
  } catch (error) {
    if (page && process.env.SMOKE_SCREENSHOT) await page.screenshot({ path: process.env.SMOKE_SCREENSHOT }).catch(() => {})
    throw error
  } finally {
    await browser?.close()
    stopServer(server)
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
