// Topview Director: user settings reader (same rules as agent/topview_3d_cli/local_settings.py). Read-only: the CLI
// (`settings set`) is the only writer. mtime-cached, so a save by the panel or by the CLI is seen on the next call.
// Only node: imports: `node --test` type stripping runs this file as is (settings.test.ts).
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const FOLDERS = ['projects', 'exports', 'inbox', 'templates', 'library', 'cache'] as const
export type FolderName = (typeof FOLDERS)[number]
export interface FolderInfo { path: string | null; source: 'env' | 'settings' | 'default' | 'unset'; env: string }

type ReadResult = { ok: true; file: string | null; data: Record<string, unknown> } | { ok: false; file: string; error: string }

const SETTINGS_VERSION = 1

function envName(name: FolderName): string {
  return `TOPVIEW3D_${name.toUpperCase()}_DIR` // cache -> TOPVIEW3D_CACHE_DIR (existing)
}

function expandUser(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(homedir(), value.slice(2))
  return value
}

/** TOPVIEW3D_HOME only (no code default). */
export function settingsHome(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.TOPVIEW3D_HOME?.trim()
  return raw ? expandUser(raw) : null
}

let cached: { file: string; mtimeMs: number; size: number; result: ReadResult } | null = null

export function invalidateSettings(): void {
  cached = null
}

function validate(file: string, text: string): ReadResult {
  const bad = (reason: string): ReadResult => ({ ok: false, file, error: `${file}: ${reason}` })
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    return bad(`is not JSON (${error instanceof Error ? error.message : String(error)})`)
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return bad('is not a JSON object')
  const record = data as Record<string, unknown>
  const version = record.version
  if (typeof version !== 'number' || !Number.isInteger(version)) return bad('has no integer version')
  if (version > SETTINGS_VERSION) return bad(`version ${version} was written by a newer topview-3d-cli`)
  if (version < SETTINGS_VERSION) return bad(`version ${version} is not supported`)
  for (const name of FOLDERS) {
    if (name in record && typeof record[name] !== 'string') return bad(`${name} must be a folder path string`)
  }
  return { ok: true, file, data: record }
}

/** `{}` without a home or without the file; an invalid file is reported, not thrown. */
export function readSettings(env: NodeJS.ProcessEnv = process.env): ReadResult {
  const home = settingsHome(env)
  if (home === null) return { ok: true, file: null, data: {} }
  const file = path.join(home, 'settings.json')
  let stat
  try {
    stat = statSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, file, data: {} }
    return { ok: false, file, error: `${file}: cannot be read (${(error as Error).message})` }
  }
  if (cached && cached.file === file && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.result
  let result: ReadResult
  try {
    result = validate(file, readFileSync(file, 'utf8'))
  } catch (error) {
    result = { ok: false, file, error: `${file}: cannot be read (${(error as Error).message})` }
  }
  cached = { file, mtimeMs: stat.mtimeMs, size: stat.size, result }
  return result
}

function folderInfo(name: FolderName, env: NodeJS.ProcessEnv): FolderInfo {
  const variable = envName(name)
  const raw = env[variable]?.trim()
  if (raw) return { path: expandUser(raw), source: 'env', env: variable }
  const home = settingsHome(env)
  if (home === null) return { path: null, source: name === 'cache' ? 'default' : 'unset', env: variable }
  const read = readSettings(env)
  if (!read.ok) {
    // The registry, bridge files and Studio keep working while the file is broken.
    if (name === 'cache') return { path: path.join(home, 'cache'), source: 'default', env: variable }
    throw new Error(`SETTINGS_INVALID: ${read.error}`)
  }
  const value = read.data[name]
  if (typeof value === 'string' && value.trim()) {
    return { path: path.resolve(home, expandUser(value.trim())), source: 'settings', env: variable } // absolute or home-relative
  }
  return { path: path.join(home, name), source: 'default', env: variable }
}

/** env, then settings.json, then `<home>/<name>`; null without a home (legacy). Throws SETTINGS_INVALID on a bad file. */
export function resolveFolders(env: NodeJS.ProcessEnv = process.env): Record<FolderName, FolderInfo> {
  return Object.fromEntries(FOLDERS.map((name) => [name, folderInfo(name, env)])) as Record<FolderName, FolderInfo>
}

function platformCacheDir(env: NodeJS.ProcessEnv): string {
  if (process.platform === 'darwin') return path.join(homedir(), 'Library', 'Caches', 'topview-3d-cli')
  if (process.platform === 'win32') {
    const base = env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local')
    return path.join(base, 'topview-3d-cli', 'Cache')
  }
  return path.join(env.XDG_CACHE_HOME || path.join(homedir(), '.cache'), 'topview-3d-cli')
}

/** env, settings, `<home>/cache` (also when the file is invalid), else the platform cache. Never throws. */
export function resolveCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return folderInfo('cache', env).path ?? platformCacheDir(env)
}

let pinned: string | null = null

/** The cache folder resolved once; the first call wins for the process lifetime (D-08). */
export function pinnedCacheDir(): string {
  pinned ??= resolveCacheDir(process.env)
  return pinned
}

/** Child env for every Studio CLI call: the pinned cache unless the process env already sets one. No other folder. */
export function cliCacheEnv(): Record<string, string> {
  return process.env.TOPVIEW3D_CACHE_DIR?.trim() ? {} : { TOPVIEW3D_CACHE_DIR: pinnedCacheDir() }
}
