// Topview Director: `director` command contract (edit, script, show) on the shared director-scene.json fixture.
// Most cases call runDirector directly; the refusal (exit 0) and unknown-command (exit 1) cases spawn cli.mjs.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runDirector } from '../director.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLI_DIR = join(HERE, '..')
const fixtureRoot = join(HERE, '../../../../agent/topview_3d_cli/contracts/director-v1/fixtures')

function fixture() {
  return JSON.parse(readFileSync(join(fixtureRoot, 'director-scene.json'), 'utf8'))
}

/** The fixture without its own (untagged) wpath_liu, so the script may give 铁头刘 a path. */
function bare() {
  const doc = fixture()
  doc.content.timeline.animation.waypointPathClips = []
  return doc
}

// 掌柜 dialogue lane is busy at [120,167]; 7.5-9 s = [180,215] is free.
const ZHANG_LINE = { op: 'line', character: '掌柜', kind: 'dialogue', text: '客官里边请', start: 7.5, end: 9 }

function tavernScript() {
  return {
    scriptId: 'tavern_s1',
    title: '酒馆 第一场',
    duration: 10,
    paths: [
      {
        character: '铁头刘',
        waypoints: [{ target: { relation: 'front', of: '掌柜', distance: 1 }, facing: '掌柜' }],
      },
    ],
    cuts: [
      { camera: 'camera_1', start: 0, end: 5, shot: { size: 'wide' } },
      { camera: 'camera_1', start: 5, shot: { size: 'close', intent: '掌柜回话' } },
    ],
    script: [
      { character: '铁头刘', kind: 'dialogue', text: '掌柜的，再来一壶！', start: 7.5, end: 8.5, to: '掌柜' },
      { character: '掌柜', kind: 'dialogue', text: '来了来了。', start: 8.625, end: 9.5, offscreen: true },
    ],
  }
}

function runCli(payload) {
  const dir = mkdtempSync(join(tmpdir(), 'director-cli-'))
  try {
    const file = join(dir, 'payload.json')
    writeFileSync(file, JSON.stringify(payload), 'utf8')
    return spawnSync(process.execPath, ['cli.mjs', 'director', file], { cwd: CLI_DIR, encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const lines = (doc) => doc.content.timeline.animation.scriptClips ?? []

test('director edit: a dialogue line is staged with seconds + frames and listed in written', async () => {
  const input = fixture()
  const before = JSON.stringify(input)
  const r = await runDirector({ command: 'edit', document: input, fcurves: null, edits: [ZHANG_LINE] })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(JSON.stringify(input), before, 'input must not be mutated')
  const clip = lines(r.document).find((c) => c.text === '客官里边请')
  assert.ok(clip, 'new script clip')
  assert.deepEqual([clip.frameStart, clip.frameEnd, clip.target.nodeId], [180, 215, 'char_zhang'])
  assert.equal(r.resolved[0].kind, 'line')
  assert.equal(r.resolved[0].range.prompt, '[0:07.5-0:09]')
  assert.deepEqual(r.resolved[0].range.start, { seconds: 7.5, frame: 180 })
  assert.ok(r.written.includes(clip.id))
  assert.deepEqual(r.recreated, [])
  assert.ok(Array.isArray(r.warnings))
})

test('director edit: tombstoned ids are skipped by auto ids and reported when recreated', async () => {
  const deleted = [{ id: 'line_1', by: 'cli' }]
  const auto = await runDirector({ command: 'edit', document: fixture(), fcurves: null, edits: [ZHANG_LINE], deleted })
  assert.equal(auto.ok, true, JSON.stringify(auto))
  assert.ok(lines(auto.document).some((c) => c.id === 'line_2'))
  assert.ok(!lines(auto.document).some((c) => c.id === 'line_1'))
  assert.deepEqual(auto.recreated, [])

  const explicit = await runDirector({
    command: 'edit', document: fixture(), fcurves: null, edits: [{ ...ZHANG_LINE, id: 'line_1' }], deleted,
  })
  assert.equal(explicit.ok, true, JSON.stringify(explicit))
  assert.deepEqual(explicit.recreated, ['line_1'])
})

test('director edit: a fast leg writes and warns with PATH_LEG_SPEED_FAST for that path (D-07, D-09)', async () => {
  // 掌柜 walks 6 m straight back in 2 s: 3 m/s average.
  const edit = { op: 'path', character: '掌柜', waypoints: [{ x: 3, z: -6, at: 2 }] }
  const r = await runDirector({ command: 'edit', document: fixture(), fcurves: null, edits: [edit] })
  assert.equal(r.ok, true, JSON.stringify(r))
  const path = r.document.content.timeline.animation.waypointPathClips.find((c) => c.target.nodeId === 'char_zhang')
  assert.ok(path, 'path for 掌柜')
  assert.ok(r.written.includes(path.id))
  const fast = r.warnings.filter((w) => w.code === 'PATH_LEG_SPEED_FAST')
  assert.equal(fast.length, 1, JSON.stringify(r.warnings))
  assert.equal(fast[0].clipId, path.id)
  assert.equal(fast[0].severity, 'warning')
  assert.ok(Math.abs(fast[0].value - 3) < 0.05, `speed ${fast[0].value}`)
  assert.ok(fast[0].message.length > 0 && fast[0].hint.length > 0)
  // Unrelated items are not reported: the fixture's own wpath_liu ratio warning stays out.
  assert.ok(r.warnings.every((w) => w.code !== 'PATH_LEG_SPEED_RATIO'), JSON.stringify(r.warnings))
  // The resolved leg speed is the same average lint warns about and `show` reports (the eased peak is secondary).
  const leg = r.resolved.find((item) => item.kind === 'path').legs[0]
  assert.equal(leg.metresPerSecond, fast[0].value)
  assert.ok(leg.cruiseMetresPerSecond > leg.metresPerSecond)
  const shown = (await runDirector({ command: 'show', document: r.document, fcurves: null })).paths
    .find((p) => p.id === path.id)
  assert.deepEqual(shown.legs.map((l) => l.metresPerSecond), [leg.metresPerSecond])
})

test('director edit refusal: one JSON line on stdout, exit 0, issues carry message + hint', () => {
  // 5-6 s = [120,143] overlaps 掌柜's own dialogue [120,167].
  const edit = { ...ZHANG_LINE, start: 5, end: 6 }
  const out = runCli({ command: 'edit', document: fixture(), fcurves: null, edits: [edit] })
  assert.equal(out.status, 0, out.stderr)
  const text = out.stdout.trim()
  assert.equal(text.split('\n').length, 1)
  const r = JSON.parse(text)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'DIRECTOR_STRUCTURE_INVALID')
  assert.ok(r.message.length > 0)
  const issue = r.details.issues[0]
  assert.equal(issue.code, 'SCRIPT_LANE_OVERLAP')
  assert.ok(issue.message.length > 0 && issue.hint.length > 0, JSON.stringify(issue))
})

test('director edit refusal: target errors keep their registered code', async () => {
  const r = await runDirector({
    command: 'edit', document: fixture(), fcurves: null, edits: [{ ...ZHANG_LINE, character: '无名氏' }],
  })
  assert.equal(r.ok, false)
  assert.equal(r.code, 'DIRECTOR_TARGET_NOT_FOUND')
  assert.ok(r.details && typeof r.details === 'object')
})

test('director script: first apply owns its items; re-applying on its own output is idempotent', async () => {
  const first = await runDirector({ command: 'script', document: bare(), fcurves: null, script: tavernScript(), force: false })
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.deepEqual(first.owned, {
    paths: ['tavern_s1__p_char_liu'],
    lines: ['tavern_s1__l_1', 'tavern_s1__l_2'],
    cuts: ['tavern_s1__c_1', 'tavern_s1__c_2'],
    sequenceId: 'tavern_s1',
  })
  assert.deepEqual(first.skipped, [])
  assert.deepEqual(first.removed, [])
  assert.ok(Array.isArray(first.warnings))

  const staged = JSON.parse(JSON.stringify(first.document))
  const again = await runDirector({ command: 'script', document: staged, fcurves: null, script: tavernScript(), force: false })
  assert.equal(again.ok, true, JSON.stringify(again))
  assert.deepEqual(again.document, staged)
  assert.deepEqual(again.written, [])
  assert.deepEqual(again.skipped, [])
})

test('director show: characters, cameras, path times, cuts and script lines in seconds + frames', async () => {
  const s = await runDirector({ command: 'show', document: fixture(), fcurves: null })
  assert.equal(s.fps, 24)
  assert.deepEqual(s.timeline.start, { seconds: 0, frame: 0 })
  assert.deepEqual(s.timeline.end, { seconds: 9.9583, frame: 239 })
  assert.equal(s.timeline.durationSeconds, 10)
  assert.deepEqual(s.characters.find((c) => c.id === 'char_zhang'), {
    id: 'char_zhang', name: '掌柜', x: 3, z: 0, yaw: -90, color: { hex: '#D92B2B', name: 'red', source: 'default' },
    locked: false,
  })
  assert.deepEqual(s.cameras.map(({ fov, focalLength, ...c }) => c), [
    { id: 'camera_1', name: '主相机', framing: null, locked: false, owner: null, edited: false },
  ])
  assert.ok(s.cameras[0].fov > 0 && s.cameras[0].focalLength > 0)
  assert.deepEqual(s.props, [])
  const p = s.paths[0]
  assert.deepEqual([p.id, p.characterId, p.characterName, p.owner], ['wpath_liu', 'char_liu', '铁头刘', null])
  assert.deepEqual(p.waypoints[1].arrive, { seconds: 3.5, frame: 84 })
  assert.deepEqual(p.waypoints[1].wait, { seconds: 1, frame: 24 })
  assert.deepEqual(p.waypoints[1].facing, { kind: 'node', nodeId: 'char_zhang' })
  assert.equal(p.legs.length, 3)
  assert.ok(p.legs.every((l) => typeof l.metresPerSecond === 'number' && l.metresPerSecond > 0))
  assert.equal(s.cuts.sequenceId, null)
  assert.deepEqual(s.cuts.list, [])
  assert.equal(s.script.length, 4)
  const liuLine = s.script.find((l) => l.id === 'script_liu_line')
  assert.deepEqual(
    [liuLine.characterName, liuLine.kind, liuLine.tone, liuLine.addressee, liuLine.offscreen, liuLine.owner],
    ['铁头刘', 'dialogue', '愤怒', 'char_zhang', false, null],
  )
  assert.equal(liuLine.range.prompt, '[0:03.5-0:04.5]')
  assert.deepEqual(s.owners, [])
})

test('director show: setting is null until set, then {text, seed} (seed null when unset) (D-16)', async () => {
  assert.equal((await runDirector({ command: 'show', document: fixture(), fcurves: null })).setting, null)
  const text = 'a dim wooden village tavern at night, lit by oil lamps'
  const seeded = await runDirector({ command: 'edit', document: fixture(), fcurves: null, edits: [{ op: 'setting', text, seed: 7 }] })
  assert.equal(seeded.ok, true, JSON.stringify(seeded))
  assert.deepEqual((await runDirector({ command: 'show', document: seeded.document, fcurves: null })).setting, { text, seed: 7 })
  const plain = await runDirector({ command: 'edit', document: fixture(), fcurves: null, edits: [{ op: 'setting', text }] })
  assert.deepEqual((await runDirector({ command: 'show', document: plain.document, fcurves: null })).setting, { text, seed: null })
})

test('director show: script-owned paths, lines and cuts are grouped under their scriptId', async () => {
  const applied = await runDirector({ command: 'script', document: bare(), fcurves: null, script: tavernScript(), force: false })
  const s = await runDirector({ command: 'show', document: applied.document, fcurves: null })
  assert.equal(s.cuts.sequenceId, 'tavern_s1')
  assert.deepEqual(s.cuts.sequences, [{ id: 'tavern_s1', name: '酒馆 第一场', owner: 'tavern_s1', active: true }])
  assert.deepEqual(s.cuts.list.map((c) => [c.id, c.cameraName, c.range.start.frame, c.range.end.frame, c.shot?.size, c.owner]), [
    ['tavern_s1__c_1', '主相机', 0, 119, 'wide', 'tavern_s1'],
    ['tavern_s1__c_2', '主相机', 120, 239, 'close', 'tavern_s1'],
  ])
  assert.equal(s.script.find((l) => l.id === 'tavern_s1__l_2').offscreen, true)
  assert.deepEqual(s.owners, [{
    scriptId: 'tavern_s1',
    paths: ['tavern_s1__p_char_liu'],
    lines: ['tavern_s1__l_1', 'tavern_s1__l_2'],
    cuts: ['tavern_s1__c_1', 'tavern_s1__c_2'],
  }])
})

test('director edit: the character op sets and clears an identity colour; show reports set / default (D-09)', async () => {
  const before = await runDirector({ command: 'show', document: fixture(), fcurves: null })
  assert.deepEqual(before.characters.map((c) => [c.id, c.color]), [
    ['char_liu', { hex: '#1F5FE0', name: 'blue', source: 'default' }],
    ['char_zhang', { hex: '#D92B2B', name: 'red', source: 'default' }],
  ])
  const set = await runDirector({ command: 'edit', document: fixture(), fcurves: null, edits: [{ op: 'character', character: '铁头刘', color: 'red' }] })
  assert.equal(set.ok, true, JSON.stringify(set))
  assert.deepEqual(set.document.content.nodes.find((n) => n.id === 'char_liu').director.color, { hex: '#D92B2B', name: 'red' })
  assert.deepEqual(set.written, ['char_liu'])
  // the answer resolves the colour the character now shows, with its source
  assert.deepEqual(set.resolved, [{ kind: 'character', id: 'char_liu', name: '铁头刘', color: { hex: '#D92B2B', name: 'red', source: 'set' } }])
  const after = await runDirector({ command: 'show', document: set.document, fcurves: null })
  assert.deepEqual(after.characters.map((c) => [c.id, c.color]), [
    ['char_liu', { hex: '#D92B2B', name: 'red', source: 'set' }],
    // red is taken by an explicit colour: the default moves to the next free palette entry
    ['char_zhang', { hex: '#1F5FE0', name: 'blue', source: 'default' }],
  ])
  const cleared = await runDirector({ command: 'edit', document: set.document, fcurves: null, edits: [{ op: 'character', character: 'char_liu', color: null }] })
  assert.equal(cleared.ok, true, JSON.stringify(cleared))
  assert.deepEqual(cleared.resolved[0].color, { hex: '#1F5FE0', name: 'blue', source: 'default' })
  assert.equal(cleared.document.content.nodes.find((n) => n.id === 'char_liu').director.color, undefined)
})

test('director edit: an invalid colour or a camera target is refused with the registered codes', async () => {
  const bad = await runDirector({ command: 'edit', document: fixture(), fcurves: null, edits: [{ op: 'character', character: '铁头刘', color: 'orange' }] })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'DIRECTOR_EDIT_INVALID')
  const camera = await runDirector({ command: 'edit', document: fixture(), fcurves: null, edits: [{ op: 'character', character: 'camera_1', color: 'blue' }] })
  assert.equal(camera.ok, false)
  assert.equal(camera.code, 'DIRECTOR_TARGET_NOT_FOUND')
})

test('director: an unknown command exits 1 with DIRECTOR_COMMAND_INVALID on stderr', () => {
  const out = runCli({ command: 'nope', document: fixture(), fcurves: null })
  assert.equal(out.status, 1)
  assert.match(out.stderr, /DIRECTOR_COMMAND_INVALID:nope/)
  assert.equal(out.stdout, '')
})
