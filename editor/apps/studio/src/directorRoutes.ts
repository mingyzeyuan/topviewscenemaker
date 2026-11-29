// Topview Director: server-only helpers for the Studio director routes (EXP-05, D-06). They spawn the CLI and serve
// project files, so every input is checked here: export options become CLI flags only through a whitelist that
// mirrors `director export` (agent/topview_3d_cli/local_director.py), writes must be loopback + same-origin (CSRF),
// files resolve only under references/ or exports/<id>/ (the exports folder or in-project, 08-04), and Range headers
// parse to one byte range.
// No runtime relative imports (only `import type` and node: builtins): `node --test` type stripping runs this file
// as is, and the routes inject the CLI runner and the translator.
import { randomUUID } from 'node:crypto'
import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import type { CliResult, CliRunOptions } from './cliRunner'

export interface DirectorExportOptions {
  profile?: 'generic' | 'h3'
  figures?: 'proxy' | 'mannequin'
  props?: 'textured' | 'clay'
  plates?: 'auto' | 'first' | 'none' | 'anchor'
  shortSide?: number
  max?: string
  lang?: 'en' | 'zh'
  promptStyle?: 'ranges' | 'h3-shots'
  group?: 'cuts' | 'scene'
  name?: string
}

type OptionRule =
  | { flag: string; kind: 'choice'; choices: readonly string[]; h3Only?: true }
  | { flag: string; kind: 'int'; h3Only?: true }
  | { flag: string; kind: 'token'; h3Only?: true }

/** Table order = flag order. Names and choices mirror the `director export` argparse definition. */
const EXPORT_OPTIONS: Record<keyof DirectorExportOptions, OptionRule> = {
  profile: { flag: '--profile', kind: 'choice', choices: ['generic', 'h3'] },
  figures: { flag: '--figures', kind: 'choice', choices: ['proxy', 'mannequin'] },
  props: { flag: '--props', kind: 'choice', choices: ['textured', 'clay'] },
  plates: { flag: '--plates', kind: 'choice', choices: ['auto', 'first', 'none', 'anchor'] },
  shortSide: { flag: '--short-side', kind: 'int' },
  max: { flag: '--max', kind: 'token', h3Only: true },
  lang: { flag: '--lang', kind: 'choice', choices: ['en', 'zh'], h3Only: true },
  promptStyle: { flag: '--prompt-style', kind: 'choice', choices: ['ranges', 'h3-shots'], h3Only: true },
  group: { flag: '--group', kind: 'choice', choices: ['cuts', 'scene'], h3Only: true },
  name: { flag: '--name', kind: 'token' },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * `['director', 'export', root, ...flags, '--dry-run'?]`. Type and choice checks only: the CLI refuses bad sizes,
 * durations and export ids with its own codes. h3-only options are refused unless `profile` is `h3`.
 */
export function exportArgs(
  root: string,
  input: unknown,
  opts: { dryRun: boolean },
): { ok: true; args: string[] } | { ok: false; field: string; reason: string } {
  if (!isRecord(input)) return { ok: false, field: 'body', reason: 'options must be a JSON object' }
  for (const key of Object.keys(input)) {
    if (!(key in EXPORT_OPTIONS)) return { ok: false, field: key, reason: 'unknown option' }
  }
  const args = ['director', 'export', root]
  for (const [key, rule] of Object.entries(EXPORT_OPTIONS) as [keyof DirectorExportOptions, OptionRule][]) {
    const value = input[key]
    if (value === undefined) continue
    if (rule.h3Only && input.profile !== 'h3') return { ok: false, field: key, reason: 'only for the h3 profile' }
    if (rule.kind === 'choice') {
      if (typeof value !== 'string' || !rule.choices.includes(value)) {
        return { ok: false, field: key, reason: `must be one of ${rule.choices.join(', ')}` }
      }
      args.push(rule.flag, value)
    } else if (rule.kind === 'int') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        return { ok: false, field: key, reason: 'must be a positive integer' }
      }
      args.push(rule.flag, String(value))
    } else {
      if (typeof value !== 'string' || value === '' || /\s/.test(value) || value.startsWith('-')) {
        return { ok: false, field: key, reason: 'must be a non-empty string without spaces or a leading -' }
      }
      args.push(rule.flag, value)
    }
  }
  if (opts.dryRun) args.push('--dry-run')
  return { ok: true, args }
}

// DNS-rebinding defence: a page on another origin that resolves to 127.0.0.1 still sends its own Host.
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/

export function isLoopbackHost(host: string | null): boolean {
  return host !== null && LOOPBACK_HOST.test(host)
}

const CONTENT_TYPES = { json: 'application/json', multipart: 'multipart/form-data' } as const

/**
 * State-changing request guard: loopback Host; Origin absent or `http://<Host>`; Sec-Fetch-Site absent or
 * `same-origin` / `none`; body content type for `json` / `multipart` (`none` = body-less, e.g. DELETE). Requests
 * without Origin and Sec-Fetch-Site (CLI, http.client) pass. `method` is not used: every caller is a write.
 */
export function checkWriteRequest(
  request: { method: string; headers: { get(name: string): string | null } },
  kind: 'json' | 'multipart' | 'none',
): { ok: true } | { ok: false; status: 403 | 415; reason: 'host' | 'origin' | 'fetch-site' | 'content-type' } {
  const host = request.headers.get('host')
  if (!isLoopbackHost(host)) return { ok: false, status: 403, reason: 'host' }
  const origin = request.headers.get('origin')
  if (origin !== null && origin !== `http://${host}`) return { ok: false, status: 403, reason: 'origin' }
  const site = request.headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin' && site !== 'none') return { ok: false, status: 403, reason: 'fetch-site' }
  if (kind !== 'none') {
    const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (type !== CONTENT_TYPES[kind]) return { ok: false, status: 415, reason: 'content-type' }
  }
  return { ok: true }
}

function realpathOrNull(file: string): string | null {
  try {
    return realpathSync(file)
  } catch {
    return null
  }
}

/** 08-04: the exports folder from settings (the route passes it; this file reads no settings) and the studio id. */
export interface ExportRootOptions {
  exportsDir?: string | null
  projectId?: string
}

/**
 * The folder of export `<id>` (SET-03, D-03/D-04): `<exportsDir>/<project folder name>/<id>` first, then
 * `<root>/.topview-3d/exports/<id>`. The first candidate that is an existing directory wins; its real path must sit
 * under the real path of its own root (exportsDir, or the in-project exports folder), else 'outside' (a junction or
 * link that points elsewhere). null when neither exists. The folder name follows the CLI rule (basename, else the id).
 */
function exportFolder(root: string, exportId: string, opts?: ExportRootOptions): string | null | 'outside' {
  const inProject = path.join(root, '.topview-3d', 'exports')
  const candidates: Array<{ base: string; dir: string }> = []
  const name = path.basename(root) || opts?.projectId
  if (opts?.exportsDir && name) candidates.push({ base: opts.exportsDir, dir: path.join(opts.exportsDir, name, exportId) })
  candidates.push({ base: inProject, dir: path.join(inProject, exportId) })
  for (const { base, dir } of candidates) {
    let isDir = false
    try {
      isDir = statSync(dir).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir) continue
    const realBase = realpathOrNull(base)
    const realDir = realpathOrNull(dir)
    if (!realBase || !realDir || !realDir.startsWith(realBase + path.sep)) return 'outside'
    return realDir
  }
  return null
}

/**
 * `references/<file...>` under `<root>/.topview-3d/`, or `exports/<id>/<file...>` in the export folder chosen by
 * exportFolder (exports folder first, in-project second). Absolute paths, `.`/`..`/empty segments and other folders
 * -> 403 (checked before any candidate); the real path (links resolved) must stay under the chosen folder -> else
 * 403; a missing file or a folder -> 404; empty or NUL input -> 400.
 */
export function resolveDirectorFile(
  root: string,
  relPath: string,
  opts?: ExportRootOptions,
): { ok: true; path: string } | { ok: false; status: 400 | 403 | 404 } {
  if (typeof relPath !== 'string' || relPath === '' || relPath.includes('\0')) return { ok: false, status: 400 }
  if (/^[A-Za-z]:/.test(relPath) || /^[\\/]/.test(relPath)) return { ok: false, status: 403 }
  const parts = relPath.split(/[\\/]/)
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return { ok: false, status: 403 }
  const store = path.join(root, '.topview-3d')
  let allowed: string
  let rest: string[]
  if (parts[0] === 'references' && parts.length >= 2) {
    allowed = path.join(store, 'references')
    rest = parts.slice(1)
  } else if (parts[0] === 'exports' && parts.length >= 3) {
    const folder = exportFolder(root, parts[1], opts)
    if (folder === null) return { ok: false, status: 404 }
    if (folder === 'outside') return { ok: false, status: 403 }
    allowed = folder
    rest = parts.slice(2)
  } else {
    return { ok: false, status: 403 }
  }
  const realAllowed = realpathOrNull(allowed)
  const real = realpathOrNull(path.join(allowed, ...rest))
  if (!realAllowed || !real) return { ok: false, status: 404 }
  if (!real.startsWith(realAllowed + path.sep)) return { ok: false, status: 403 }
  if (!statSync(real).isFile()) return { ok: false, status: 404 }
  return { ok: true, path: real }
}

/** One `bytes=` range (RFC 9110); several ranges, other units or malformed values -> the full body. */
export function parseRange(
  header: string | null,
  size: number,
): { kind: 'full' } | { kind: 'partial'; start: number; end: number } | { kind: 'unsatisfiable' } {
  const m = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null
  if (!m || (m[1] === '' && m[2] === '')) return { kind: 'full' }
  if (m[1] === '') {
    const suffix = Number(m[2])
    if (suffix === 0 || size === 0) return { kind: 'unsatisfiable' }
    return { kind: 'partial', start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(m[1])
  if (m[2] !== '' && Number(m[2]) < start) return { kind: 'full' }
  if (start >= size) return { kind: 'unsatisfiable' }
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  return { kind: 'partial', start, end }
}

/** The file manager for a folder: explorer.exe (Windows path separators), open, xdg-open. */
export function openFolderCommand(platform: NodeJS.Platform, dir: string): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'explorer.exe', args: [path.win32.normalize(dir)] }
  if (platform === 'darwin') return { command: 'open', args: [dir] }
  return { command: 'xdg-open', args: [dir] }
}

export type CliRun = (args: string[], options?: CliRunOptions) => Promise<CliResult>

export interface JobStatus {
  jobId: string
  state: 'running' | 'done' | 'failed' | 'cancelled'
  startedAt: number
  elapsedMs: number
  result?: unknown
  error?: { code: string; message: string; details?: unknown }
}

export interface JobRegistry {
  start(args: string[], run: CliRun): JobStatus
  get(jobId: string): JobStatus | null
  cancel(jobId: string): boolean
}

/** Finished jobs stay readable this long (the dialog may poll late or be reopened). */
export const JOB_RETENTION_MS = 30 * 60_000

interface JobRecord {
  status: Omit<JobStatus, 'elapsedMs'>
  finishedAt: number | null
  controller: AbortController
}

function lastJsonLine(buffer: Buffer): unknown {
  const line = buffer.toString('utf8').trim().split(/\r?\n/).filter(Boolean).pop()
  if (!line) return undefined
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** The CLI's success output: one JSON document, printed with indent=2 (local_cli.py), or else its last line. */
export function cliJson(buffer: Buffer): unknown {
  const text = buffer.toString('utf8').trim()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return lastJsonLine(buffer)
  }
}

function failureOf(result: CliResult): NonNullable<JobStatus['error']> {
  const body = lastJsonLine(result.stderr)
  if (isRecord(body) && typeof body.code === 'string') {
    const error: NonNullable<JobStatus['error']> = { code: body.code, message: typeof body.error === 'string' ? body.error : body.code }
    if (body.details !== undefined) error.details = body.details
    return error
  }
  const tail = result.stderr.toString('utf8').trim().slice(-2000)
  const why = result.timedOut ? 'timed out' : result.outputTooLarge ? 'output too large' : `exit code ${result.exitCode}`
  return { code: 'EXPORT_FAILED', message: tail ? `${why}: ${tail}` : why }
}

/**
 * Export jobs: running -> done | failed | cancelled. `run` is the injected CLI runner (the route passes runCli);
 * cancel aborts its signal, which tree-kills the process. Messages stay untranslated (the route translates).
 */
export function createJobRegistry(now: () => number = Date.now): JobRegistry {
  const jobs = new Map<string, JobRecord>()
  const prune = () => {
    for (const [id, job] of jobs) {
      if (job.finishedAt !== null && now() - job.finishedAt >= JOB_RETENTION_MS) jobs.delete(id)
    }
  }
  const view = (job: JobRecord): JobStatus => ({
    ...job.status,
    elapsedMs: (job.finishedAt ?? now()) - job.status.startedAt,
  })
  const finish = (job: JobRecord, patch: Partial<JobRecord['status']>) => {
    if (job.status.state !== 'running') return
    Object.assign(job.status, patch)
    job.finishedAt = now()
  }
  return {
    start(args, run) {
      prune()
      const job: JobRecord = {
        status: { jobId: randomUUID(), state: 'running', startedAt: now() },
        finishedAt: null,
        controller: new AbortController(),
      }
      jobs.set(job.status.jobId, job)
      run(args, { signal: job.controller.signal }).then(
        (result) => {
          const clean = result.exitCode === 0 && !result.timedOut && !result.outputTooLarge
          const body = clean ? cliJson(result.stdout) : undefined
          if (body !== undefined) finish(job, { state: 'done', result: body })
          else if (clean) finish(job, { state: 'failed', error: { code: 'EXPORT_FAILED', message: 'the CLI printed no JSON result' } })
          else finish(job, { state: 'failed', error: failureOf(result) })
        },
        (error: unknown) => {
          finish(job, { state: 'failed', error: { code: 'EXPORT_FAILED', message: error instanceof Error ? error.message : String(error) } })
        },
      )
      return view(job)
    },
    get(jobId) {
      prune()
      const job = jobs.get(jobId)
      return job ? view(job) : null
    },
    cancel(jobId) {
      const job = jobs.get(jobId)
      if (!job || job.status.state !== 'running') return false
      finish(job, { state: 'cancelled' })
      job.controller.abort()
      return true
    },
  }
}

/** The process-wide registry, kept on globalThis so a dev-server HMR reload of this module keeps running jobs. */
export function jobRegistry(): JobRegistry {
  const g = globalThis as { __topviewDirectorJobs?: JobRegistry }
  g.__topviewDirectorJobs ??= createJobRegistry()
  return g.__topviewDirectorJobs
}

// ---- 05-09: shared pieces of the route files (translator injected; keys are Studio catalog keys)

/** Request translator of `locale/server` requestT(request).t, injected by the route. */
export type Translate = (key: string, params?: Record<string, string | number>) => string

export interface RouteReply {
  status: number
  body?: unknown
}

/** checkWriteRequest refusal -> a translated `{error, code}` reply (403 / 415). */
export function refusalReply(check: { status: 403 | 415; reason: 'host' | 'origin' | 'fetch-site' | 'content-type' }, t: Translate): RouteReply {
  if (check.reason === 'host') return { status: 403, body: { error: t('仅限本机访问'), code: 'DIRECTOR_ROUTE_FORBIDDEN' } }
  if (check.reason === 'content-type') return { status: 415, body: { error: t('请求类型不支持'), code: 'DIRECTOR_ROUTE_CONTENT_TYPE' } }
  return { status: 403, body: { error: t('跨站请求被拒绝'), code: 'DIRECTOR_ROUTE_FORBIDDEN' } }
}

/** GET guard: loopback Host only. */
export function readRefusal(host: string | null, t: Translate): RouteReply | null {
  return isLoopbackHost(host) ? null : refusalReply({ status: 403, reason: 'host' }, t)
}

/**
 * A finished CLI call -> the HTTP reply (Phase 1 rule): exit 0 -> 200 with the printed JSON; a CLI error ->
 * `{error, code, details?}` with exit 2 -> 400, exit 1 -> 409, else 500 (CLI messages stay as the CLI wrote them);
 * no JSON at all -> 500 CLI_FAILED / CLI_OUTPUT_INVALID.
 */
export function cliReply(result: CliResult, t: Translate): RouteReply {
  const clean = result.exitCode === 0 && !result.timedOut && !result.outputTooLarge
  if (clean) {
    const body = cliJson(result.stdout)
    return body === undefined
      ? { status: 500, body: { error: t('命令行没有返回结果'), code: 'CLI_OUTPUT_INVALID' } }
      : { status: 200, body }
  }
  const error = lastJsonLine(result.stderr)
  const status = result.exitCode === 2 ? 400 : result.exitCode === 1 ? 409 : 500
  if (isRecord(error) && typeof error.code === 'string') {
    const body: Record<string, unknown> = { error: typeof error.error === 'string' ? error.error : error.code, code: error.code }
    if (error.details !== undefined) body.details = error.details
    return { status, body }
  }
  const tail = result.stderr.toString('utf8').trim().slice(-2000)
  return { status: 500, body: { error: tail || t('命令行没有返回结果'), code: 'CLI_FAILED' } }
}

/** A job status for the client: EXPORT_FAILED (the registry's own failure) gets the translated prefix. */
export function jobReply(status: JobStatus, t: Translate): JobStatus {
  if (status.error?.code !== 'EXPORT_FAILED') return status
  return { ...status, error: { ...status.error, message: t('导出失败：{{reason}}', { reason: status.error.message }) } }
}

/** Reference images (director ref): PNG, JPEG or WebP by magic bytes, at most 25 MB; description 1..200, one line. */
export const MAX_REFERENCE_BYTES = 25 * 1024 * 1024

export function sniffImage(bytes: Uint8Array): 'png' | 'jpg' | 'webp' | null {
  const at = (offset: number, sig: number[]) => sig.every((b, i) => bytes[offset + i] === b)
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (at(0, [0xff, 0xd8, 0xff])) return 'jpg'
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return 'webp'
  return null
}

function refuseReference(t: Translate, status: number, key: string): { ok: false; reply: RouteReply } {
  return { ok: false, reply: { status, body: { error: t(key), code: 'DIRECTOR_REFERENCE_INVALID' } } }
}

/** 08-05: the node id and description rules of checkReferenceUpload, shared with the inbox bind route. */
export function checkReferenceFields(
  nodeId: unknown,
  rawDescription: unknown,
  t: Translate,
): { ok: true; nodeId: string; description: string } | { ok: false; reply: RouteReply } {
  if (typeof nodeId !== 'string' || !nodeId.trim() || nodeId.startsWith('-')) return refuseReference(t, 400, '参考图角色无效')
  const description = typeof rawDescription === 'string' ? rawDescription.trim() : ''
  if (description.length < 1 || description.length > 200 || /[\r\n]/.test(description)) {
    return refuseReference(t, 400, '参考图说明无效')
  }
  return { ok: true, nodeId: nodeId.trim(), description }
}

export function checkReferenceUpload(
  input: { nodeId: unknown; description: unknown; size: number; head: Uint8Array },
  t: Translate,
): { ok: true; nodeId: string; description: string; ext: 'png' | 'jpg' | 'webp' } | { ok: false; reply: RouteReply } {
  const fields = checkReferenceFields(input.nodeId, input.description, t)
  if (!fields.ok) return fields
  if (input.size > MAX_REFERENCE_BYTES) return refuseReference(t, 413, '参考图过大')
  const ext = sniffImage(input.head)
  if (!ext) return refuseReference(t, 400, '参考图格式无效')
  return { ok: true, nodeId: fields.nodeId, description: fields.description, ext }
}

const FILE_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

export function contentTypeOf(file: string): string {
  return FILE_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/**
 * An export folder that exists (open folder): the exports folder first, else in-project (exportFolder); a folder
 * whose real path leaves its root -> null. Ids follow the CLI EXPORT_ID pattern.
 */
export function resolveExportFolder(root: string, exportId: unknown, opts?: ExportRootOptions): string | null {
  if (typeof exportId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(exportId)) return null
  const dir = exportFolder(root, exportId, opts)
  return dir === 'outside' ? null : dir
}

// ---- 08-03: settings panel save -> `settings set` flags (the cache is changed only with the CLI, D-08)

const SETTABLE_FOLDERS = ['projects', 'exports', 'inbox', 'templates', 'library'] as const

/**
 * `{projects?, exports?, inbox?, templates?, library?, dryRun?}` -> `--name=value` flags (+ `--dry-run`). The `=` form keeps
 * a value from reading as an option; `cache`, unknown names, empty / NUL / leading `-` values and no folder at all -> 400.
 */
export function settingsSetArgs(body: unknown): { ok: true; args: string[] } | { ok: false; status: 400 } {
  if (!isRecord(body)) return { ok: false, status: 400 }
  const args: string[] = []
  for (const [name, value] of Object.entries(body)) {
    if (name === 'dryRun') continue
    if (!(SETTABLE_FOLDERS as readonly string[]).includes(name)) return { ok: false, status: 400 }
    if (typeof value !== 'string' || !value.trim() || value.includes('\0') || value.startsWith('-')) return { ok: false, status: 400 }
    args.push(`--${name}=${value}`)
  }
  if (!args.length) return { ok: false, status: 400 }
  if (body.dryRun === true) args.push('--dry-run')
  return { ok: true, args }
}

// ---- 08-05: the reference inbox (SET-04, D-06). The route passes the inbox folder; this file reads no settings.

/** The one name rule of every inbox route: no separators, no `:*?"<>|`, no control characters, no leading dot. */
export const INBOX_NAME = /^(?!\.)[^\\/:*?"<>|\x00-\x1f]+\.(png|jpe?g|webp)$/i

export function inboxName(name: unknown): name is string {
  return typeof name === 'string' && INBOX_NAME.test(name)
}

/**
 * `<inbox>/<name>` as a real path: a bad name -> 400; missing -> 404; a real path outside `realpath(inbox) + sep`
 * (a junction or link) -> 403; not a regular file -> 404.
 */
export function resolveInboxFile(
  inbox: string,
  name: unknown,
): { ok: true; path: string } | { ok: false; status: 400 | 403 | 404 } {
  if (!inboxName(name)) return { ok: false, status: 400 }
  const realInbox = realpathOrNull(inbox)
  const real = realpathOrNull(path.join(inbox, name))
  if (!realInbox || !real) return { ok: false, status: 404 }
  if (!real.startsWith(realInbox + path.sep)) return { ok: false, status: 403 }
  try {
    if (!statSync(real).isFile()) return { ok: false, status: 404 }
  } catch {
    return { ok: false, status: 404 }
  }
  return { ok: true, path: real }
}

export interface InboxEntry {
  name: string
  size: number
  mtimeMs: number
  type: string
  tooLarge: boolean
}

/** Regular image files directly in the inbox (resolveInboxFile rules), newest first, at most `limit`; missing -> []. */
export function listInbox(inbox: string, limit = 500): InboxEntry[] {
  let names: string[]
  try {
    names = readdirSync(inbox)
  } catch {
    return []
  }
  const items: InboxEntry[] = []
  for (const name of names) {
    const file = resolveInboxFile(inbox, name)
    if (!file.ok) continue
    const stat = statSync(file.path)
    items.push({ name, size: stat.size, mtimeMs: stat.mtimeMs, type: contentTypeOf(name), tooLarge: stat.size > MAX_REFERENCE_BYTES })
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name))
  return items.slice(0, limit)
}

// ---- 09-04: scene templates (TPL-01, TPL-02). Every name that reaches the CLI passes templateName() first.

const NAME_BAD = /[<>:"/\|?*\x00-\x1f]/
const NAME_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/** Mirror of `check_project_name` (local_settings.py): a bare Windows-safe folder name, 1..100 characters. */
export function templateName(name: unknown): name is string {
  return (
    typeof name === 'string' && name !== '' && name === name.trim() && name.length <= 100 && !NAME_BAD.test(name)
    && !/[. ]$/.test(name) && !name.startsWith('.') && !name.startsWith('-') && !NAME_RESERVED.test(name)
  )
}

export type TemplateArgs = { ok: true; args: string[] } | { ok: false; code: 'TEMPLATE_NAME_INVALID' | 'PROJECT_NAME_INVALID' }

const badName = { ok: false, code: 'TEMPLATE_NAME_INVALID' } as const

export function templateRenameArgs(name: unknown, to: unknown): TemplateArgs {
  if (!templateName(name) || !templateName(to)) return badName
  return { ok: true, args: ['template', 'rename', name, to] }
}

export function templateDeleteArgs(name: unknown): TemplateArgs {
  return templateName(name) ? { ok: true, args: ['template', 'delete', name] } : badName
}

/** `{template, name}` -> `project init <name> --template=<t>` (a bare name: the CLI puts it in the projects folder). */
export function templateNewArgs(body: unknown): TemplateArgs {
  const input = isRecord(body) ? body : {}
  if (!templateName(input.template)) return badName
  if (!templateName(input.name)) return { ok: false, code: 'PROJECT_NAME_INVALID' }
  return { ok: true, args: ['project', 'init', input.name, `--template=${input.template}`] }
}

/** 09-06: an empty CLI project in the projects folder, `project init <name>` (bare name, same rule as templates). */
export function projectNewArgs(body: unknown): TemplateArgs {
  const input = isRecord(body) ? body : {}
  if (!templateName(input.name)) return { ok: false, code: 'PROJECT_NAME_INVALID' }
  return { ok: true, args: ['project', 'init', input.name] }
}

/** `template save <root> <name> [--overwrite] (--thumb=<file> | --no-thumb)`; `thumb` is the route's temp file. */
export function templateSaveArgs(root: string, input: { name: unknown; overwrite: boolean; thumb: string | null }): TemplateArgs {
  if (!templateName(input.name)) return badName
  const args = ['template', 'save', root, input.name]
  if (input.overwrite) args.push('--overwrite')
  args.push(input.thumb ? `--thumb=${input.thumb}` : '--no-thumb')
  return { ok: true, args }
}

/** `template insert <root> <name> [--expected-sequence=N]`; N only when a non-negative integer. */
export function templateInsertArgs(root: string, input: { name: unknown; expectedSequence?: unknown }): TemplateArgs {
  if (!templateName(input.name)) return badName
  const args = ['template', 'insert', root, input.name]
  const seq = input.expectedSequence
  if (typeof seq === 'number' && Number.isInteger(seq) && seq >= 0) args.push(`--expected-sequence=${seq}`)
  return { ok: true, args }
}

function fileHead(file: string): Uint8Array {
  const bytes = new Uint8Array(16)
  const fd = openSync(file, 'r')
  try {
    return bytes.subarray(0, readSync(fd, bytes, 0, 16, 0))
  } finally {
    closeSync(fd)
  }
}

/**
 * `<templates>/<name>/thumb.(png|jpg|webp)`, the first that exists: a bad name -> 403; none -> 404; a real path
 * outside `realpath(templates) + sep` (a junction or link) -> 403; not a regular file -> 404; not PNG / JPEG / WebP
 * by magic bytes -> 415.
 */
export function resolveTemplateThumb(
  templatesDir: string,
  name: unknown,
): { ok: true; path: string } | { ok: false; status: 403 | 404 | 415 } {
  if (!templateName(name)) return { ok: false, status: 403 }
  const realRoot = realpathOrNull(templatesDir)
  if (!realRoot) return { ok: false, status: 404 }
  for (const ext of ['png', 'jpg', 'webp']) {
    const real = realpathOrNull(path.join(templatesDir, name, `thumb.${ext}`))
    if (!real) continue
    if (!real.startsWith(realRoot + path.sep)) return { ok: false, status: 403 }
    try {
      if (!statSync(real).isFile()) return { ok: false, status: 404 }
      if (!sniffImage(fileHead(real))) return { ok: false, status: 415 }
    } catch {
      return { ok: false, status: 404 }
    }
    return { ok: true, path: real }
  }
  return { ok: false, status: 404 }
}

/** A refused name (TemplateArgs failure) -> 400 with the translated message; no CLI call was made. */
export function templateNameReply(code: 'TEMPLATE_NAME_INVALID' | 'PROJECT_NAME_INVALID', t: Translate): RouteReply {
  return { status: 400, body: { error: t(code === 'TEMPLATE_NAME_INVALID' ? '模板名称无效' : '项目名称无效'), code } }
}

/** No templates folder (no TOPVIEW3D_HOME and no TOPVIEW3D_TEMPLATES_DIR, or an invalid settings file) -> 409. */
export function templatesUnsetReply(t: Translate): RouteReply {
  return { status: 409, body: { error: t('模板文件夹未设置'), code: 'TEMPLATES_FOLDER_UNSET' } }
}

// ---- 10-05: the model library (LIB-02, LIB-03). Ids and args are checked here before any CLI spawn.

/** Upload cap of the import route (a GLB or a self-contained GLTF). */
export const MAX_MODEL_BYTES = 256 * 1024 * 1024
const MAX_LIBRARY_SIZE = 1000

/** A library id as the CLI writes it: `lib_` + `[A-Za-z0-9_-]` (the node batch id pattern, 128 at most). */
export function libraryId(id: unknown): id is string {
  return typeof id === 'string' && /^lib_[A-Za-z0-9_-]{1,124}$/.test(id)
}

export type LibraryArgs = { ok: true; args: string[] } | { ok: false; code: 'LIBRARY_NAME_INVALID' | 'USAGE_INVALID' | 'ASSET_IMPORT_INVALID' }

/** The CLI `_text` rule: 1..100 characters after trim, no control characters; anything else -> null. */
function libraryText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text.length >= 1 && text.length <= 100 && !/[\x00-\x1f\x7f]/.test(text) ? text : null
}

/** `.glb` with the `glTF` magic, or `.gltf` whose first non-blank character (after a BOM) is `{`; else null. */
export function sniffModel(name: string, head: Uint8Array): 'glb' | 'gltf' | null {
  const ext = path.extname(name).toLowerCase()
  if (ext === '.glb') return head[0] === 0x67 && head[1] === 0x6c && head[2] === 0x54 && head[3] === 0x46 ? 'glb' : null
  if (ext !== '.gltf') return null
  let i = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf ? 3 : 0
  while (i < head.length && [0x20, 0x09, 0x0a, 0x0d].includes(head[i])) i++
  return head[i] === 0x7b ? 'gltf' : null
}

/**
 * `library import <file> --name=… [--category=…] [--size=…] [--cover=…] [--project=…]`, only the options given.
 * `file` and `cover` are the route's temp files, `project` the resolved project root (This project).
 */
export function libraryImportArgs(
  file: string,
  input: { name: unknown; category?: unknown; size?: unknown; cover?: string | null; project?: string | null },
): LibraryArgs {
  if (!/\.(glb|gltf)$/i.test(file)) return { ok: false, code: 'ASSET_IMPORT_INVALID' }
  const name = libraryText(input.name)
  if (!name) return { ok: false, code: 'LIBRARY_NAME_INVALID' }
  const args = ['library', 'import', file, `--name=${name}`]
  if (typeof input.category === 'string' && input.category.trim()) {
    const category = libraryText(input.category)
    if (!category) return { ok: false, code: 'LIBRARY_NAME_INVALID' }
    args.push(`--category=${category}`)
  }
  if (input.size !== undefined && input.size !== null && input.size !== '') {
    const size = typeof input.size === 'number' ? input.size : typeof input.size === 'string' ? Number(input.size) : Number.NaN
    if (!Number.isFinite(size) || size <= 0 || size > MAX_LIBRARY_SIZE) return { ok: false, code: 'USAGE_INVALID' }
    args.push(`--size=${size}`)
  }
  if (input.cover) args.push(`--cover=${input.cover}`)
  if (input.project) args.push(`--project=${input.project}`)
  return { ok: true, args }
}

/** `{name?, category?}` -> `library update <id> --name=… --category=…`; a bad id or neither field -> refused. */
export function libraryUpdateArgs(id: unknown, body: unknown): LibraryArgs {
  if (!libraryId(id) || !isRecord(body)) return { ok: false, code: 'USAGE_INVALID' }
  const args = ['library', 'update', id]
  for (const field of ['name', 'category'] as const) {
    if (body[field] === undefined) continue
    const text = libraryText(body[field])
    if (!text) return { ok: false, code: 'LIBRARY_NAME_INVALID' }
    args.push(`--${field}=${text}`)
  }
  return args.length > 3 ? { ok: true, args } : { ok: false, code: 'USAGE_INVALID' }
}

/** A refused library input (no CLI call was made) -> 400 / 413 with the translated message. */
export function libraryRefusal(code: 'LIBRARY_NAME_INVALID' | 'USAGE_INVALID' | 'ASSET_IMPORT_INVALID' | 'ASSET_TOO_LARGE', t: Translate): RouteReply {
  if (code === 'ASSET_TOO_LARGE') return { status: 413, body: { error: t('模型文件过大'), code } }
  const key = code === 'LIBRARY_NAME_INVALID' ? '模型名称无效' : code === 'ASSET_IMPORT_INVALID' ? '模型文件格式无效' : '模型参数无效'
  return { status: 400, body: { error: t(key), code } }
}

/** No library folder (no TOPVIEW3D_HOME and no TOPVIEW3D_LIBRARY_DIR, or an invalid settings file) -> 409. */
export function libraryUnsetReply(t: Translate): RouteReply {
  return { status: 409, body: { error: t('模型库文件夹未设置'), code: 'LIBRARY_FOLDER_UNSET' } }
}
