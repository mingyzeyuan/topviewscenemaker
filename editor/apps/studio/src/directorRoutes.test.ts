// Topview Director: node --test coverage of the director route helpers (EXP-05, D-06). Local gate (Node 24 type
// stripping), not CI: `cd editor/apps/studio && node --test src/directorRoutes.test.ts`.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { CliResult, CliRunOptions } from './cliRunner'
import { runCli } from './cliRunner.ts'
import { attachDirectorHost, createDirectorClient, directorFileUrl } from './directorClient.ts'
import {
  checkReferenceUpload,
  checkWriteRequest,
  cliJson,
  cliReply,
  contentTypeOf,
  createJobRegistry,
  exportArgs,
  inboxName,
  isLoopbackHost,
  jobRegistry,
  jobReply,
  libraryId,
  libraryImportArgs,
  libraryUpdateArgs,
  listInbox,
  MAX_REFERENCE_BYTES,
  openFolderCommand,
  parseRange,
  projectNewArgs,
  readRefusal,
  refusalReply,
  resolveDirectorFile,
  resolveExportFolder,
  resolveInboxFile,
  resolveTemplateThumb,
  settingsSetArgs,
  sniffImage,
  sniffModel,
  templateInsertArgs,
  templateName,
  templateNewArgs,
  templateRenameArgs,
  templateSaveArgs,
} from './directorRoutes.ts'

const ROOT = 'C:/projects/scene'

function headers(values: Record<string, string>): { get(name: string): string | null } {
  const lower = new Map(Object.entries(values).map(([k, v]) => [k.toLowerCase(), v]))
  return { get: (name) => lower.get(name.toLowerCase()) ?? null }
}

function request(values: Record<string, string>, method = 'POST') {
  return { method, headers: headers(values) }
}

test('exportArgs: {} -> director export root; flags in table order; dryRun adds --dry-run', () => {
  assert.deepEqual(exportArgs(ROOT, {}, { dryRun: false }), { ok: true, args: ['director', 'export', ROOT] })
  assert.deepEqual(exportArgs(ROOT, {}, { dryRun: true }), { ok: true, args: ['director', 'export', ROOT, '--dry-run'] })
  assert.deepEqual(exportArgs(ROOT, { profile: 'h3', group: 'scene', plates: 'anchor', max: '362f' }, { dryRun: false }), {
    ok: true,
    args: ['director', 'export', ROOT, '--profile', 'h3', '--plates', 'anchor', '--max', '362f', '--group', 'scene'],
  })
  assert.deepEqual(
    exportArgs(ROOT, { profile: 'generic', figures: 'mannequin', shortSide: 512, name: 'take-2' }, { dryRun: true }),
    { ok: true, args: ['director', 'export', ROOT, '--profile', 'generic', '--figures', 'mannequin', '--short-side', '512',
      '--name', 'take-2', '--dry-run'] },
  )
  assert.deepEqual(
    exportArgs(ROOT, { profile: 'h3', lang: 'zh', promptStyle: 'h3-shots' }, { dryRun: false }),
    { ok: true, args: ['director', 'export', ROOT, '--profile', 'h3', '--lang', 'zh', '--prompt-style', 'h3-shots'] },
  )
})

test('exportArgs: bad choices, sizes, tokens, unknown keys and h3-only options on generic are refused by field', () => {
  const refused = (input: unknown, field: string) => {
    const r = exportArgs(ROOT, input, { dryRun: false })
    assert.equal(r.ok, false, JSON.stringify(input))
    if (!r.ok) {
      assert.equal(r.field, field, JSON.stringify(input))
      assert.ok(r.reason.length > 0)
    }
  }
  refused({ profile: 'x' }, 'profile')
  refused({ figures: 'robot' }, 'figures')
  refused({ plates: 'all' }, 'plates')
  refused({ shortSide: 1.5 }, 'shortSide')
  refused({ shortSide: -2 }, 'shortSide')
  refused({ shortSide: 0 }, 'shortSide')
  refused({ shortSide: '768' }, 'shortSide')
  refused({ name: '-x' }, 'name')
  refused({ name: 'a b' }, 'name')
  refused({ name: '' }, 'name')
  refused({ name: 7 }, 'name')
  refused({ evil: 1 }, 'evil')
  refused({ max: '1s', profile: 'generic' }, 'max')
  refused({ max: '1s' }, 'max')
  refused({ lang: 'en' }, 'lang')
  refused({ promptStyle: 'ranges', profile: 'generic' }, 'promptStyle')
  refused({ group: 'scene' }, 'group')
  refused({ profile: 'h3', max: '--dry-run' }, 'max')
  refused(null, 'body')
  refused([], 'body')
  refused('profile=h3', 'body')
  assert.equal(exportArgs(ROOT, { shortSide: 3000 }, { dryRun: false }).ok, true, 'the CLI decides on sizes')
})

test('isLoopbackHost: 127.0.0.1, localhost and [::1] with or without a port', () => {
  for (const host of ['127.0.0.1:3002', 'localhost:3118', '[::1]:3002', '127.0.0.1', 'localhost']) {
    assert.equal(isLoopbackHost(host), true, host)
  }
  for (const host of ['192.168.1.5:3002', 'evil.example', '127.0.0.1.evil.example', 'localhost:abc', '', null]) {
    assert.equal(isLoopbackHost(host), false, String(host))
  }
})

test('checkWriteRequest: loopback + same-origin + content type', () => {
  const host = '127.0.0.1:3002'
  const json = { host, 'content-type': 'application/json; charset=utf-8' }
  assert.deepEqual(checkWriteRequest(request({ ...json, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }), 'json'), { ok: true })
  assert.deepEqual(checkWriteRequest(request(json), 'json'), { ok: true }, 'no Origin / Sec-Fetch-Site (CLI, http.client)')
  assert.deepEqual(checkWriteRequest(request({ ...json, 'sec-fetch-site': 'none' }), 'json'), { ok: true })
  assert.deepEqual(checkWriteRequest(request({ ...json, origin: 'http://evil.example' }), 'json'), { ok: false, status: 403, reason: 'origin' })
  assert.deepEqual(checkWriteRequest(request({ ...json, origin: 'null' }), 'json'), { ok: false, status: 403, reason: 'origin' })
  assert.deepEqual(checkWriteRequest(request({ ...json, origin: 'http://localhost:3002' }), 'json'), { ok: false, status: 403, reason: 'origin' })
  assert.deepEqual(checkWriteRequest(request({ ...json, 'sec-fetch-site': 'cross-site' }), 'json'), { ok: false, status: 403, reason: 'fetch-site' })
  assert.deepEqual(checkWriteRequest(request({ ...json, 'sec-fetch-site': 'same-site' }), 'json'), { ok: false, status: 403, reason: 'fetch-site' })
  assert.deepEqual(checkWriteRequest(request({ host, 'content-type': 'text/plain' }), 'json'), { ok: false, status: 415, reason: 'content-type' })
  assert.deepEqual(checkWriteRequest(request({ host }), 'json'), { ok: false, status: 415, reason: 'content-type' })
  assert.deepEqual(checkWriteRequest(request({ ...json, host: '192.168.1.5:3002' }), 'json'), { ok: false, status: 403, reason: 'host' })
  assert.deepEqual(checkWriteRequest(request({ host: 'localhost:3118' }), 'json'), { ok: false, status: 415, reason: 'content-type' })
})

test('checkWriteRequest: multipart kind and body-less none kind', () => {
  const host = 'localhost:3118'
  const multipart = { host, 'content-type': 'multipart/form-data; boundary=----x' }
  assert.deepEqual(checkWriteRequest(request(multipart), 'multipart'), { ok: true })
  assert.deepEqual(checkWriteRequest(request({ host, 'content-type': 'application/json' }), 'multipart'), { ok: false, status: 415, reason: 'content-type' })
  assert.deepEqual(checkWriteRequest(request({ host }, 'DELETE'), 'none'), { ok: true })
  assert.deepEqual(checkWriteRequest(request({ host, 'content-type': 'text/plain' }, 'DELETE'), 'none'), { ok: true })
  assert.deepEqual(checkWriteRequest(request({ host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }, 'DELETE'), 'none'), { ok: true })
  assert.deepEqual(checkWriteRequest(request({ host, origin: 'http://evil.example' }, 'DELETE'), 'none'), { ok: false, status: 403, reason: 'origin' })
  assert.deepEqual(checkWriteRequest(request({ host, 'sec-fetch-site': 'cross-site' }, 'DELETE'), 'none'), { ok: false, status: 403, reason: 'fetch-site' })
  assert.deepEqual(checkWriteRequest(request({ host: 'evil.example' }, 'DELETE'), 'none'), { ok: false, status: 403, reason: 'host' })
})

function project(): { root: string; outside: string; cleanup: () => void } {
  const base = mkdtempSync(path.join(tmpdir(), 'director-routes-'))
  const root = path.join(base, 'scene')
  const store = path.join(root, '.topview-3d')
  mkdirSync(path.join(store, 'references'), { recursive: true })
  mkdirSync(path.join(store, 'exports', 'demo'), { recursive: true })
  writeFileSync(path.join(store, 'references', 'a.png'), 'png')
  writeFileSync(path.join(store, 'exports', 'demo', 'whitebox.mp4'), 'mp4')
  writeFileSync(path.join(store, 'entities.json'), '{}')
  writeFileSync(path.join(store, 'metadata.json'), '{}')
  const outside = path.join(base, 'outside')
  mkdirSync(outside)
  writeFileSync(path.join(outside, 'secret.txt'), 'secret')
  return { root, outside, cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

test('resolveDirectorFile: only references/ and exports/<id>/ files; traversal, absolute and other files refused', () => {
  const p = project()
  try {
    const ok = resolveDirectorFile(p.root, 'references/a.png')
    assert.equal(ok.ok, true)
    if (ok.ok) assert.equal(path.basename(ok.path), 'a.png')
    assert.equal(resolveDirectorFile(p.root, 'exports/demo/whitebox.mp4').ok, true)
    assert.equal(resolveDirectorFile(p.root, 'exports\\demo\\whitebox.mp4').ok, true, 'Windows separators')
    for (const rel of ['../x', 'exports/../metadata.json', 'C:/x', 'c:\\x', '/etc/passwd', '\\\\server\\share\\x',
      'entities.json', 'exports/demo/../../entities.json', 'exports/demo', 'references', 'references/./a.png',
      'references//a.png', 'metadata.json']) {
      assert.deepEqual(resolveDirectorFile(p.root, rel), { ok: false, status: 403 }, rel)
    }
    assert.deepEqual(resolveDirectorFile(p.root, 'references/missing.png'), { ok: false, status: 404 })
    assert.deepEqual(resolveDirectorFile(p.root, 'exports/nope/whitebox.mp4'), { ok: false, status: 404 })
    assert.deepEqual(resolveDirectorFile(p.root, 'exports/demo'.concat('/')), { ok: false, status: 403 })
    assert.deepEqual(resolveDirectorFile(p.root, ''), { ok: false, status: 400 })
    assert.deepEqual(resolveDirectorFile(p.root, 'references/a\0.png'), { ok: false, status: 400 })
  } finally {
    p.cleanup()
  }
})

test('resolveDirectorFile: a link inside references/ that points outside is refused', () => {
  const p = project()
  try {
    // A junction needs no symlink privilege on Windows; elsewhere it is a plain dir symlink.
    symlinkSync(p.outside, path.join(p.root, '.topview-3d', 'references', 'link'), 'junction')
    assert.deepEqual(resolveDirectorFile(p.root, 'references/link/secret.txt'), { ok: false, status: 403 })
  } finally {
    p.cleanup()
  }
})

// 08-04 (SET-03, D-03): exports/<id>/ resolves in <exportsDir>/<project folder name>/<id> first, then in-project.
function withExportsDir(): { root: string; outside: string; exportsDir: string; cleanup: () => void } {
  const p = project()
  const exportsDir = path.join(path.dirname(p.root), 'exports-folder')
  mkdirSync(exportsDir)
  return { ...p, exportsDir }
}

test('resolveDirectorFile: a file in the exports folder resolves when exportsDir is given', () => {
  const p = withExportsDir()
  try {
    mkdirSync(path.join(p.exportsDir, 'scene', 'e2'), { recursive: true })
    writeFileSync(path.join(p.exportsDir, 'scene', 'e2', 'x.png'), 'png')
    const got = resolveDirectorFile(p.root, 'exports/e2/x.png', { exportsDir: p.exportsDir })
    assert.equal(got.ok && path.relative(p.exportsDir, got.path), path.join('scene', 'e2', 'x.png'))
    assert.deepEqual(resolveDirectorFile(p.root, 'exports/e2/x.png'), { ok: false, status: 404 }, 'no exportsDir')
  } finally {
    p.cleanup()
  }
})

test('resolveDirectorFile: without a folder in the exports folder the in-project bundle resolves (D-03)', () => {
  const p = withExportsDir()
  try {
    const got = resolveDirectorFile(p.root, 'exports/demo/whitebox.mp4', { exportsDir: p.exportsDir })
    assert.equal(got.ok && path.basename(path.dirname(got.path)), 'demo')
    assert.equal(resolveExportFolder(p.root, 'demo', { exportsDir: p.exportsDir }), path.join(p.root, '.topview-3d', 'exports', 'demo'))
  } finally {
    p.cleanup()
  }
})

test('resolveDirectorFile / resolveExportFolder: when both folders exist the exports folder wins', () => {
  const p = withExportsDir()
  try {
    const dir = path.join(p.exportsDir, 'scene', 'demo')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'whitebox.mp4'), 'new')
    const got = resolveDirectorFile(p.root, 'exports/demo/whitebox.mp4', { exportsDir: p.exportsDir })
    assert.equal(got.ok && path.dirname(got.path), dir)
    assert.equal(resolveExportFolder(p.root, 'demo', { exportsDir: p.exportsDir }), dir)
  } finally {
    p.cleanup()
  }
})

test('resolveDirectorFile: a link inside an exports-folder bundle that points outside is refused', () => {
  const p = withExportsDir()
  try {
    mkdirSync(path.join(p.exportsDir, 'scene', 'e3'), { recursive: true })
    symlinkSync(p.outside, path.join(p.exportsDir, 'scene', 'e3', 'link'), 'junction')
    assert.deepEqual(resolveDirectorFile(p.root, 'exports/e3/link/secret.txt', { exportsDir: p.exportsDir }), { ok: false, status: 403 })
  } finally {
    p.cleanup()
  }
})

test('resolveDirectorFile / resolveExportFolder: a bundle folder that is itself a link out of the exports folder is refused', () => {
  const p = withExportsDir()
  try {
    mkdirSync(path.join(p.exportsDir, 'scene'))
    symlinkSync(p.outside, path.join(p.exportsDir, 'scene', 'e4'), 'junction')
    assert.deepEqual(resolveDirectorFile(p.root, 'exports/e4/secret.txt', { exportsDir: p.exportsDir }), { ok: false, status: 403 })
    assert.equal(resolveExportFolder(p.root, 'e4', { exportsDir: p.exportsDir }), null)
  } finally {
    p.cleanup()
  }
})

test('parseRange: single byte ranges, suffix ranges, unsatisfiable and ignored forms', () => {
  assert.deepEqual(parseRange(null, 1000), { kind: 'full' })
  assert.deepEqual(parseRange('bytes=0-99', 1000), { kind: 'partial', start: 0, end: 99 })
  assert.deepEqual(parseRange('bytes=900-', 1000), { kind: 'partial', start: 900, end: 999 })
  assert.deepEqual(parseRange('bytes=-100', 1000), { kind: 'partial', start: 900, end: 999 })
  assert.deepEqual(parseRange('bytes=-5000', 1000), { kind: 'partial', start: 0, end: 999 })
  assert.deepEqual(parseRange('bytes=990-2000', 1000), { kind: 'partial', start: 990, end: 999 })
  assert.deepEqual(parseRange('bytes=1000-', 1000), { kind: 'unsatisfiable' })
  assert.deepEqual(parseRange('bytes=-0', 1000), { kind: 'unsatisfiable' })
  assert.deepEqual(parseRange('bytes=0-', 0), { kind: 'unsatisfiable' })
  assert.deepEqual(parseRange('bytes=0-99,200-299', 1000), { kind: 'full' })
  assert.deepEqual(parseRange('bytes=50-10', 1000), { kind: 'full' })
  assert.deepEqual(parseRange('items=0-1', 1000), { kind: 'full' })
  assert.deepEqual(parseRange('bytes=-', 1000), { kind: 'full' })
})

test('openFolderCommand per platform', () => {
  assert.deepEqual(openFolderCommand('win32', 'C:/p/.topview-3d/exports/e1'), { command: 'explorer.exe', args: ['C:\\p\\.topview-3d\\exports\\e1'] })
  assert.deepEqual(openFolderCommand('darwin', '/p/exports/e1'), { command: 'open', args: ['/p/exports/e1'] })
  assert.deepEqual(openFolderCommand('linux', '/p/exports/e1'), { command: 'xdg-open', args: ['/p/exports/e1'] })
})

function result(exitCode: number, stdout: string, stderr = '', extra: Partial<CliResult> = {}): CliResult {
  return { exitCode, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr), timedOut: false, outputTooLarge: false, aborted: false, ...extra }
}

function deferred() {
  let resolve!: (r: CliResult) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<CliResult>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

test('jobRegistry: running -> done with the last stdout JSON line', async () => {
  const reg = createJobRegistry()
  const d = deferred()
  const calls: { args: string[]; options?: CliRunOptions }[] = []
  const job = reg.start(['director', 'export', ROOT], (args, options) => {
    calls.push({ args, options })
    return d.promise
  })
  assert.equal(job.state, 'running')
  assert.ok(job.elapsedMs >= 0 && job.startedAt > 0)
  assert.deepEqual(calls[0].args, ['director', 'export', ROOT])
  assert.ok(calls[0].options?.signal instanceof AbortSignal)
  assert.equal(reg.get(job.jobId)?.state, 'running')
  d.resolve(result(0, 'noise\n{"ok": true, "exportDir": "x"}\n'))
  await tick()
  const done = reg.get(job.jobId)
  assert.equal(done?.state, 'done')
  assert.deepEqual(done?.result, { ok: true, exportDir: 'x' })
  assert.equal(done?.error, undefined)
})

test('jobRegistry: exit 1 + stderr JSON -> failed with the CLI code; other failures -> EXPORT_FAILED', async () => {
  const reg = createJobRegistry()
  const a = reg.start([], async () => result(1, '', '{"ok": false, "code": "EXPORT_SCENE_TOO_LONG", "error": "too long", "details": {"frames": 9}}\n'))
  const b = reg.start([], async () => result(2, '', 'Traceback: boom'))
  const c = reg.start([], async () => { throw new Error('spawn ENOENT') })
  const e = reg.start([], async () => result(0, 'not json'))
  await tick()
  assert.deepEqual(reg.get(a.jobId)?.error, { code: 'EXPORT_SCENE_TOO_LONG', message: 'too long', details: { frames: 9 } })
  assert.equal(reg.get(a.jobId)?.state, 'failed')
  assert.equal(reg.get(b.jobId)?.error?.code, 'EXPORT_FAILED')
  assert.match(reg.get(b.jobId)?.error?.message ?? '', /boom/)
  assert.equal(reg.get(c.jobId)?.error?.code, 'EXPORT_FAILED')
  assert.match(reg.get(c.jobId)?.error?.message ?? '', /ENOENT/)
  assert.equal(reg.get(e.jobId)?.state, 'failed')
})

test('jobRegistry: cancel aborts the signal given to run and the job stays cancelled; unknown id -> null', async () => {
  const reg = createJobRegistry()
  let signal: AbortSignal | undefined
  const job = reg.start([], (_args, options) => {
    signal = options?.signal
    return new Promise<CliResult>((resolve) => {
      options?.signal?.addEventListener('abort', () => resolve(result(1, '', '', { aborted: true })))
    })
  })
  assert.equal(signal?.aborted, false)
  assert.equal(reg.cancel(job.jobId), true)
  assert.equal(signal?.aborted, true)
  assert.equal(reg.get(job.jobId)?.state, 'cancelled')
  await tick()
  assert.equal(reg.get(job.jobId)?.state, 'cancelled')
  assert.equal(reg.cancel(job.jobId), false, 'not running any more')
  assert.equal(reg.get('nope'), null)
  assert.equal(reg.cancel('nope'), false)
})

test('jobRegistry: finished jobs are kept 30 minutes; elapsed stops at the finish', async () => {
  let now = 1_000_000
  const reg = createJobRegistry(() => now)
  const d = deferred()
  const job = reg.start([], () => d.promise)
  now += 5000
  assert.equal(reg.get(job.jobId)?.elapsedMs, 5000)
  d.resolve(result(0, '{}'))
  await tick()
  now += 60_000
  assert.equal(reg.get(job.jobId)?.elapsedMs, 5000)
  now += 30 * 60_000
  assert.equal(reg.get(job.jobId), null)
})

test('jobRegistry(): one registry on globalThis (survives HMR module reloads)', () => {
  const reg = jobRegistry()
  assert.equal(jobRegistry(), reg)
  assert.equal((globalThis as Record<string, unknown>).__topviewDirectorJobs, reg)
})

test('runCli: an aborted signal tree-kills a long-running child and resolves with aborted true', async () => {
  const controller = new AbortController()
  const started = Date.now()
  const running = runCli(['-e', 'setTimeout(() => {}, 60000)'], {
    command: { command: process.execPath, prefix: [] },
    signal: controller.signal,
    timeoutMs: 60_000,
  })
  setTimeout(() => controller.abort(), 300)
  const r = await running
  assert.equal(r.aborted, true)
  assert.equal(r.timedOut, false)
  assert.ok(Date.now() - started < 20_000, 'ended well before the child timer')
})

test('runCli: a signal aborted before the start still resolves aborted', async () => {
  const controller = new AbortController()
  controller.abort()
  const r = await runCli(['-e', 'setTimeout(() => {}, 60000)'], {
    command: { command: process.execPath, prefix: [] },
    signal: controller.signal,
  })
  assert.equal(r.aborted, true)
})

// ---- 05-09: DirectorHost client (LocalHostAdapter attaches it for CLI projects only)

function fakeFetch(reply: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    return reply(url, init)
  }
  return { calls, fetchImpl }
}

test('attachDirectorHost: a project adapter passes directorHostOf, a draft adapter gets null', async () => {
  const { directorHostOf } = await import('@topview/3d-builder')
  const { fetchImpl } = fakeFetch(() => Response.json({}))
  const project = attachDirectorHost({ readOnly: false }, 'project', fetchImpl)
  assert.equal(directorHostOf(project), project)
  const draft = attachDirectorHost({ readOnly: false }, 'draft', fetchImpl)
  assert.equal(directorHostOf(draft), null)
  assert.equal(directorHostOf(createDirectorClient(fetchImpl)) !== null, true)
})

test('directorFileUrl encodes each path segment', () => {
  assert.equal(directorFileUrl('abc123', 'exports/demo 1/whitebox.mp4'), '/api/projects/abc123/director/file/exports/demo%201/whitebox.mp4')
  assert.equal(directorFileUrl('abc123', 'references\\ref_a.png'), '/api/projects/abc123/director/file/references/ref_a.png')
})

test('client: requests per method; failures reject with code and details', async () => {
  const { calls, fetchImpl } = fakeFetch((url, init) => {
    if (url.endsWith('/show')) return Response.json({ error: 'no', code: 'DIRECTOR_X', details: { a: 1 } }, { status: 409 })
    if (init?.method === 'DELETE' || url.endsWith('/open')) return new Response(null, { status: 204 })
    if (url.includes('?job=')) return Response.json({ jobId: 'j1', state: 'running', elapsedMs: 5 })
    return Response.json(init?.method === 'POST' && String(init.body).includes('dryRun') ? { dryRun: true } : { jobId: 'j1' }, { status: 202 })
  })
  const host = createDirectorClient(fetchImpl)
  assert.deepEqual(await host.directorExportPreview('p', { profile: 'h3' }), { dryRun: true })
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { dryRun: true, options: { profile: 'h3' } })
  assert.deepEqual(await host.directorExportStart('p', {}), { jobId: 'j1' })
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { options: {} })
  assert.equal((await host.directorExportStatus('p', 'j 1')).state, 'running')
  assert.equal(calls[2].url, '/api/projects/p/director/export?job=j%201')
  await host.directorExportCancel('p', 'j1')
  assert.equal(calls[3].init?.method, 'DELETE')
  await host.directorOpenFolder('p', 'e1')
  assert.deepEqual([calls[4].url, JSON.parse(String(calls[4].init?.body))], ['/api/projects/p/director/open', { exportId: 'e1' }])
  await host.directorBindReference('p', { nodeId: 'n1', description: 'a man', file: new Blob([new Uint8Array([0x89])]) })
  const form = calls[5].init?.body as FormData
  assert.deepEqual([form.get('nodeId'), form.get('description'), form.get('file') instanceof Blob], ['n1', 'a man', true])
  await assert.rejects(host.directorShow('p'), (error: Error & { code?: string; details?: unknown }) => {
    assert.deepEqual([error.message, error.code, error.details], ['no', 'DIRECTOR_X', { a: 1 }])
    return true
  })
})

// ---- 05-09: route pieces (translator injected; T: marks a translated catalog key)

const t = (key: string, params?: Record<string, string | number>) => `T:${key}${params ? JSON.stringify(params) : ''}`
const translated = (reply: { body?: unknown }) => String((reply.body as { error: string }).error).startsWith('T:')

test('CLI output: indent=2 JSON (local_cli.py) parses whole; jobs finish done with it', async () => {
  const pretty = JSON.stringify({ ok: true, exportId: 'e1' }, null, 2)
  assert.deepEqual(cliJson(Buffer.from(pretty)), { ok: true, exportId: 'e1' })
  assert.deepEqual(cliJson(Buffer.from('noise line' + String.fromCharCode(10) + '{"a":1}')), { a: 1 })
  assert.equal(cliJson(Buffer.from('')), undefined)
  const reg = createJobRegistry()
  const job = reg.start(['x'], async () => result(0, pretty))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual([reg.get(job.jobId)!.state, reg.get(job.jobId)!.result], ['done', { ok: true, exportId: 'e1' }])
})

test('cliReply: exit 0 -> 200 JSON; CLI errors keep code/details with exit 2 -> 400, 1 -> 409, else 500', () => {
  assert.deepEqual(cliReply(result(0, '{"deleted": []}'), t), { status: 200, body: { deleted: [] } })
  const bad = cliReply(result(0, ''), t)
  assert.deepEqual([bad.status, (bad.body as { code: string }).code, translated(bad)], [500, 'CLI_OUTPUT_INVALID', true])
  const err = (code: number) => cliReply(result(code, '', '{"ok": false, "code": "EXPORT_EXISTS", "error": "taken", "details": {"id": "x"}}'), t)
  assert.deepEqual(err(2), { status: 400, body: { error: 'taken', code: 'EXPORT_EXISTS', details: { id: 'x' } } })
  assert.equal(err(1).status, 409)
  assert.equal(err(3).status, 500)
  const crash = cliReply(result(1, '', 'Traceback: boom'), t)
  assert.deepEqual([crash.status, crash.body], [500, { error: 'Traceback: boom', code: 'CLI_FAILED' }])
  assert.equal(cliReply(result(0, '{}', '', { timedOut: true }), t).status, 500)
})

test('jobReply: only the registry failure EXPORT_FAILED gets the translated prefix', () => {
  const base = { jobId: 'j', startedAt: 0, elapsedMs: 1 }
  const own = jobReply({ ...base, state: 'failed', error: { code: 'EXPORT_FAILED', message: 'exit code 1' } }, t)
  assert.ok(own.error!.message.startsWith('T:'), own.error!.message)
  assert.ok(own.error!.message.includes('exit code 1'))
  const cli = { ...base, state: 'failed' as const, error: { code: 'EXPORT_EXISTS', message: 'taken' } }
  assert.deepEqual(jobReply(cli, t), cli)
})

test('refusals: every write handler shape refuses cross-site and wrong content types, translated', () => {
  const cases: [string, 'json' | 'multipart' | 'none'][] = [['export POST', 'json'], ['export DELETE', 'none'], ['reference', 'multipart'], ['open', 'json']]
  for (const [name, kind] of cases) {
    const type = kind === 'multipart' ? 'multipart/form-data; boundary=x' : 'application/json'
    for (const evil of [{ origin: 'http://evil.example' }, { 'sec-fetch-site': 'cross-site' }]) {
      const check = checkWriteRequest(request({ host: '127.0.0.1:3002', 'content-type': type, ...evil }), kind)
      assert.ok(!check.ok, `${name} ${JSON.stringify(evil)}`)
      if (!check.ok) {
        const reply = refusalReply(check, t)
        assert.deepEqual([reply.status, (reply.body as { code: string }).code, translated(reply)], [403, 'DIRECTOR_ROUTE_FORBIDDEN', true])
      }
    }
    if (kind !== 'none') {
      const check = checkWriteRequest(request({ host: '127.0.0.1:3002', 'content-type': 'text/plain' }), kind)
      assert.ok(!check.ok && refusalReply(check, t).status === 415, name)
    }
  }
  assert.equal(readRefusal('127.0.0.1:3002', t), null)
  assert.equal(readRefusal('evil.example', t)!.status, 403)
  assert.equal(readRefusal(null, t)!.status, 403)
})

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG = [0xff, 0xd8, 0xff, 0xe0]
const WEBP = [0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]
const GIF = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]

test('reference upload: PNG / JPEG / WebP by magic bytes, GIF refused; 25 MB; description 1..200 one line; node id', () => {
  assert.deepEqual([PNG, JPEG, WEBP, GIF].map((b) => sniffImage(new Uint8Array(b))), ['png', 'jpg', 'webp', null])
  const ok = (over: Partial<Parameters<typeof checkReferenceUpload>[0]> = {}) =>
    checkReferenceUpload({ nodeId: 'char_liu', description: ' a stocky bald man ', size: 100, head: new Uint8Array(PNG), ...over }, t)
  const good = ok()
  assert.deepEqual(good, { ok: true, nodeId: 'char_liu', description: 'a stocky bald man', ext: 'png' })
  const refused = (r: ReturnType<typeof ok>) => (r.ok ? null : [r.reply.status, (r.reply.body as { code: string }).code, translated(r.reply)])
  assert.deepEqual(refused(ok({ head: new Uint8Array(GIF) })), [400, 'DIRECTOR_REFERENCE_INVALID', true])
  assert.deepEqual(refused(ok({ size: MAX_REFERENCE_BYTES + 1 })), [413, 'DIRECTOR_REFERENCE_INVALID', true])
  assert.equal(ok({ size: MAX_REFERENCE_BYTES }).ok, true)
  for (const description of ['', '   ', 'x'.repeat(201), 'two' + String.fromCharCode(10) + 'lines', null]) {
    assert.equal(refused(ok({ description })) !== null, true, JSON.stringify(description))
  }
  assert.equal(ok({ description: 'x'.repeat(200) }).ok, true)
  for (const nodeId of ['', '--scene', null, 7]) assert.equal(ok({ nodeId }).ok, false, JSON.stringify(nodeId))
})

test('file content types and export folders for open', () => {
  assert.deepEqual(['a.MP4', 'b.png', 'c.jpeg', 'd.webp', 'e.json', 'f.md', 'g.txt', 'h.bin'].map(contentTypeOf), [
    'video/mp4', 'image/png', 'image/jpeg', 'image/webp', 'application/json; charset=utf-8',
    'text/markdown; charset=utf-8', 'text/plain; charset=utf-8', 'application/octet-stream',
  ])
  const root = mkdtempSync(path.join(tmpdir(), 'tvd-open-'))
  try {
    mkdirSync(path.join(root, '.topview-3d', 'exports', 'e1'), { recursive: true })
    writeFileSync(path.join(root, '.topview-3d', 'exports', 'file.txt'), 'x')
    assert.equal(resolveExportFolder(root, 'e1'), path.join(root, '.topview-3d', 'exports', 'e1'))
    for (const id of ['missing', 'file.txt', '..', '../x', '', null, 'a b']) assert.equal(resolveExportFolder(root, id), null, String(id))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('settingsSetArgs: five folders as --name=value, dryRun flag; cache, unknown names and option-like values refused', () => {
  assert.deepEqual(settingsSetArgs({ exports: 'F:/x/exports', inbox: 'in box', dryRun: true }), {
    ok: true, args: ['--exports=F:/x/exports', '--inbox=in box', '--dry-run'],
  })
  assert.deepEqual(settingsSetArgs({ projects: 'p', templates: 't', library: 'l' }), {
    ok: true, args: ['--projects=p', '--templates=t', '--library=l'],
  })
  for (const body of [{ cache: 'c' }, { exports: 'e', cache: 'c' }, { other: 'x' }, { exports: '-x' }, { exports: '--cache=c' },
    { exports: '' }, { exports: ' ' }, { exports: 'a b' }, { exports: 5 }, { dryRun: true }, {}, null, 'exports']) {
    assert.deepEqual(settingsSetArgs(body), { ok: false, status: 400 }, JSON.stringify(body))
  }
})

// ---- 08-05: the reference inbox (SET-04, D-06)

function inbox(): { dir: string; outside: string; cleanup: () => void } {
  const base = mkdtempSync(path.join(tmpdir(), 'topview-inbox-'))
  const dir = path.join(base, 'inbox')
  const outside = path.join(base, 'outside')
  mkdirSync(dir)
  mkdirSync(outside)
  writeFileSync(path.join(outside, 'secret.png'), 'png')
  return { dir, outside, cleanup: () => rmSync(base, { recursive: true, force: true }) }
}

test('inboxName: png / jpeg / webp names only; separators, drive, reserved, control characters and dot names refused', () => {
  for (const name of ['a.png', '\u7167\u7247.JPG', 'b.webp', 'c d.jpeg']) assert.equal(inboxName(name), true, name)
  for (const name of ['../a.png', 'a/b.png', 'a\\b.png', '.hidden.png', 'a.gif', 'C:a.png', 'a?.png', 'a|b.png',
    'a*.png', 'a"b.png', 'a<b.png', 'a' + String.fromCharCode(1) + '.png', 'a' + String.fromCharCode(0) + '.png', '', null, 7]) {
    assert.equal(inboxName(name), false, JSON.stringify(name))
  }
})

test('resolveInboxFile: a regular file resolves; missing -> 404; a junction named x.png pointing outside -> 403', () => {
  const p = inbox()
  try {
    writeFileSync(path.join(p.dir, 'a.png'), 'png')
    const ok = resolveInboxFile(p.dir, 'a.png')
    assert.equal(ok.ok && path.basename(ok.path), 'a.png')
    assert.deepEqual(resolveInboxFile(p.dir, 'missing.png'), { ok: false, status: 404 })
    assert.deepEqual(resolveInboxFile(p.dir, '../outside/secret.png'), { ok: false, status: 400 })
    symlinkSync(p.outside, path.join(p.dir, 'x.png'), 'junction')
    assert.deepEqual(resolveInboxFile(p.dir, 'x.png'), { ok: false, status: 403 })
    assert.deepEqual(resolveInboxFile(path.join(p.dir, 'nope'), 'a.png'), { ok: false, status: 404 })
  } finally {
    p.cleanup()
  }
})

test('listInbox: matching regular files only, newest first, tooLarge over 25 MB; a missing folder lists nothing', () => {
  const p = inbox()
  try {
    writeFileSync(path.join(p.dir, 'old.png'), 'png')
    utimesSync(path.join(p.dir, 'old.png'), 1000, 1000)
    writeFileSync(path.join(p.dir, 'new.webp'), 'webp')
    writeFileSync(path.join(p.dir, 'big.jpg'), Buffer.alloc(MAX_REFERENCE_BYTES + 1))
    utimesSync(path.join(p.dir, 'big.jpg'), 2000, 2000)
    writeFileSync(path.join(p.dir, 'note.txt'), 'x')
    writeFileSync(path.join(p.dir, '.hidden.png'), 'png')
    mkdirSync(path.join(p.dir, 'folder.png'))
    symlinkSync(p.outside, path.join(p.dir, 'link.png'), 'junction')
    const items = listInbox(p.dir)
    assert.deepEqual(items.map((i) => [i.name, i.type, i.tooLarge]), [
      ['new.webp', 'image/webp', false],
      ['big.jpg', 'image/jpeg', true],
      ['old.png', 'image/png', false],
    ])
    assert.equal(items[2].size, 3)
    assert.equal(listInbox(p.dir, 1).length, 1)
    assert.deepEqual(listInbox(path.join(p.dir, 'nope')), [])
  } finally {
    p.cleanup()
  }
})

// ---- 09-04: scene templates (TPL-01, TPL-02)

test('templateName: the check_project_name rule (bare, Windows-safe folder name), Chinese allowed', () => {
  for (const name of ['Living room', '\u5ba2\u5385', 'a.b', 'x-1']) assert.equal(templateName(name), true, name)
  for (const name of ['', ' a', 'a ', '.x', '-x', 'a/b', 'a\b', 'a:b', 'x.', 'x ', 'CON', 'com1.txt', 'Lpt9',
    'a'.repeat(101), 'a' + String.fromCharCode(1), 'a?b', null, 5]) {
    assert.equal(templateName(name), false, JSON.stringify(name))
  }
  assert.equal(templateName('a'.repeat(100)), true)
})

test('template route args: every name checked before any CLI args are built', () => {
  assert.deepEqual(templateRenameArgs('a', 'b'), { ok: true, args: ['template', 'rename', 'a', 'b'] })
  assert.deepEqual(templateRenameArgs('a', '-x'), { ok: false, code: 'TEMPLATE_NAME_INVALID' })
  assert.deepEqual(templateRenameArgs('../a', 'b'), { ok: false, code: 'TEMPLATE_NAME_INVALID' })
  assert.deepEqual(templateNewArgs({ template: 'a', name: 'p 1' }), { ok: true, args: ['project', 'init', 'p 1', '--template=a'] })
  assert.deepEqual(templateNewArgs({ template: 'a', name: '../b' }), { ok: false, code: 'PROJECT_NAME_INVALID' })
  assert.deepEqual(templateNewArgs({ template: '-a', name: 'b' }), { ok: false, code: 'TEMPLATE_NAME_INVALID' })
  assert.deepEqual(templateNewArgs(null), { ok: false, code: 'TEMPLATE_NAME_INVALID' })
  assert.deepEqual(projectNewArgs({ name: 'scene 1' }), { ok: true, args: ['project', 'init', 'scene 1'] })
  assert.deepEqual(projectNewArgs({ name: '../b' }), { ok: false, code: 'PROJECT_NAME_INVALID' })
  assert.deepEqual(projectNewArgs({ name: '--template=a' }), { ok: false, code: 'PROJECT_NAME_INVALID' })
  assert.deepEqual(projectNewArgs(null), { ok: false, code: 'PROJECT_NAME_INVALID' })
  assert.deepEqual(templateSaveArgs(ROOT, { name: 'a', overwrite: true, thumb: '/tmp/t.png' }), {
    ok: true, args: ['template', 'save', ROOT, 'a', '--overwrite', '--thumb=/tmp/t.png'],
  })
  assert.deepEqual(templateSaveArgs(ROOT, { name: 'a', overwrite: false, thumb: null }), {
    ok: true, args: ['template', 'save', ROOT, 'a', '--no-thumb'],
  })
  assert.deepEqual(templateSaveArgs(ROOT, { name: 'CON', overwrite: false, thumb: null }), { ok: false, code: 'TEMPLATE_NAME_INVALID' })
  assert.deepEqual(templateInsertArgs(ROOT, { name: 'a', expectedSequence: 7 }), {
    ok: true, args: ['template', 'insert', ROOT, 'a', '--expected-sequence=7'],
  })
  assert.deepEqual(templateInsertArgs(ROOT, { name: 'a' }), { ok: true, args: ['template', 'insert', ROOT, 'a'] })
  assert.deepEqual(templateInsertArgs(ROOT, { name: 'a', expectedSequence: -1 }), { ok: true, args: ['template', 'insert', ROOT, 'a'] })
  assert.deepEqual(templateInsertArgs(ROOT, { name: 'a/b' }), { ok: false, code: 'TEMPLATE_NAME_INVALID' })
})

test('resolveTemplateThumb: thumb inside the template resolves; missing 404, bad name 403, not an image 415, link out 403', () => {
  const base = mkdtempSync(path.join(tmpdir(), 'topview-tpl-'))
  try {
    const dir = path.join(base, 't')
    mkdirSync(path.join(dir, 'a'), { recursive: true })
    mkdirSync(path.join(dir, 'b'))
    mkdirSync(path.join(dir, 'c'))
    mkdirSync(path.join(dir, 'd'))
    mkdirSync(path.join(base, 'outside'))
    writeFileSync(path.join(dir, 'a', 'thumb.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))
    writeFileSync(path.join(dir, 'c', 'thumb.jpg'), 'not an image')
    const ok = resolveTemplateThumb(dir, 'a')
    assert.equal(ok.ok && path.basename(ok.path), 'thumb.png')
    assert.deepEqual(resolveTemplateThumb(dir, 'b'), { ok: false, status: 404 })
    assert.deepEqual(resolveTemplateThumb(dir, 'missing'), { ok: false, status: 404 })
    assert.deepEqual(resolveTemplateThumb(dir, '../outside'), { ok: false, status: 403 })
    assert.deepEqual(resolveTemplateThumb(dir, '.backup'), { ok: false, status: 403 })
    assert.deepEqual(resolveTemplateThumb(dir, 'c'), { ok: false, status: 415 })
    let linked = true
    try {
      symlinkSync(path.join(base, 'outside'), path.join(dir, 'd', 'thumb.png'), 'junction')
    } catch {
      linked = false
    }
    if (linked) assert.deepEqual(resolveTemplateThumb(dir, 'd'), { ok: false, status: 403 })
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('attachDirectorHost: template methods only for a project; thumb URL encoded; save sends multipart', async () => {
  const { directorTemplateOf } = await import('@topview/3d-builder')
  const { calls, fetchImpl } = fakeFetch((url) => Response.json(url === '/api/templates' ? { templates: [{ name: 'a' }] } : { groupId: 'g' }))
  const project = attachDirectorHost({}, 'project', fetchImpl)
  const host = directorTemplateOf(project)
  assert.equal(host, project)
  assert.equal(directorTemplateOf(attachDirectorHost({}, 'draft', fetchImpl)), null)
  assert.ok(host)
  assert.deepEqual(await host.directorTemplateList(), [{ name: 'a' }])
  assert.equal(host.directorTemplateThumbUrl('\u5ba2 1'), '/api/templates/%E5%AE%A2%201/thumb')
  await host.directorTemplateSave('p', { name: 'a', overwrite: true, thumb: null })
  const form = calls[1].init?.body as FormData
  assert.deepEqual([calls[1].url, form.get('name'), form.get('overwrite'), form.get('thumb')], ['/api/projects/p/director/template', 'a', 'true', null])
  assert.deepEqual(await host.directorTemplateInsert('p', { name: 'a' }), { groupId: 'g' })
  assert.deepEqual([calls[2].url, JSON.parse(String(calls[2].init?.body))], ['/api/projects/p/director/template-insert', { name: 'a' }])
})

test('exportArgs: props (10-02, D-08) builds --props after --figures; other values are refused', () => {
  assert.deepEqual(exportArgs(ROOT, { figures: 'proxy', props: 'clay' }, { dryRun: false }), {
    ok: true, args: ['director', 'export', ROOT, '--figures', 'proxy', '--props', 'clay'],
  })
  const r = exportArgs(ROOT, { props: 'chalk' }, { dryRun: false })
  assert.equal(r.ok, false)
  if (!r.ok) assert.equal(r.field, 'props')
})

test('libraryId (10-05): lib_ ids only, checked before any spawn', () => {
  assert.equal(libraryId('lib_sofa'), true)
  for (const bad of ['sofa', 'lib_../x', '-lib_x', 'lib_', 'lib_a/b', 1, null]) assert.equal(libraryId(bad), false, String(bad))
})

test('libraryImportArgs / libraryUpdateArgs (10-05): only the given options; bad name, size or extension refused', () => {
  const file = 'C:/tmp/up/sofa.glb'
  assert.deepEqual(libraryImportArgs(file, { name: ' Sofa ', category: 'Furniture', size: 1.5, cover: 'C:/tmp/up/cover.png', project: ROOT }), {
    ok: true,
    args: ['library', 'import', file, '--name=Sofa', '--category=Furniture', '--size=1.5', '--cover=C:/tmp/up/cover.png', `--project=${ROOT}`],
  })
  assert.deepEqual(libraryImportArgs('C:/tmp/up/a.gltf', { name: 'A', category: '', size: '' }), {
    ok: true, args: ['library', 'import', 'C:/tmp/up/a.gltf', '--name=A'],
  })
  assert.deepEqual(libraryImportArgs(file, { name: '  ' }), { ok: false, code: 'LIBRARY_NAME_INVALID' })
  for (const size of [0, Number.NaN, 2000, 'big']) assert.deepEqual(libraryImportArgs(file, { name: 'A', size }), { ok: false, code: 'USAGE_INVALID' })
  assert.deepEqual(libraryImportArgs('C:/tmp/up/a.fbx', { name: 'A' }), { ok: false, code: 'ASSET_IMPORT_INVALID' })
  assert.deepEqual(libraryUpdateArgs('lib_sofa', { name: 'Couch', category: 'Furniture' }), {
    ok: true, args: ['library', 'update', 'lib_sofa', '--name=Couch', '--category=Furniture'],
  })
  assert.deepEqual(libraryUpdateArgs('lib_sofa', {}), { ok: false, code: 'USAGE_INVALID' })
  assert.deepEqual(libraryUpdateArgs('sofa', { name: 'A' }), { ok: false, code: 'USAGE_INVALID' })
  assert.equal(sniffModel('a.glb', new TextEncoder().encode('glTF\u0002')), 'glb')
  assert.equal(sniffModel('a.gltf', new TextEncoder().encode('\ufeff  {"asset"')), 'gltf')
  assert.equal(sniffModel('a.glb', new TextEncoder().encode('{"asset"')), null)
})
