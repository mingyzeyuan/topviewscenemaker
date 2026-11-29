// Topview Director: consistent load, three-way save and cheap revision poll for CLI projects (server only).
// Load and save go through the real CLI (`document get`, `project adopt -`) so the store stays single-writer;
// the poll reads metadata.json, which `commit` writes last.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runCli, type CliResult } from './cliRunner'
import { listProjects, type LocalProject } from './localProjects'
import { StudioError } from './locale/catalog'
import { cliCacheEnv } from './settings'
import type { AdoptResult, OverwrittenItem, ProjectRevision, ProjectSavePayload, ProjectState } from './projectSyncTypes'

/** A CLI call that exited non-zero (or printed no JSON); `code`/`message` come from its stderr JSON line. */
export class CliCallError extends Error {
  constructor(readonly code: string, readonly exitCode: number, message: string) {
    super(message)
    this.name = 'CliCallError'
  }
}

export function findLocalProject(id: string): LocalProject | undefined {
  return listProjects().find((project) => project.id === id)
}

function requireProject(id: string): LocalProject {
  const project = findLocalProject(id)
  if (!project) throw new StudioError('项目不存在: {{id}}', { id }, 404)
  return project
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function failure(result: CliResult): CliCallError {
  const text = result.stderr.toString('utf8').trim()
  const line = text.split(/\r?\n/).filter(Boolean).pop() ?? ''
  try {
    const body: unknown = JSON.parse(line)
    if (isRecord(body) && typeof body.code === 'string') {
      return new CliCallError(body.code, result.exitCode, typeof body.error === 'string' ? body.error : body.code)
    }
  } catch {
    // Not the JSON error contract (crash, timeout); fall through.
  }
  const reason = result.timedOut ? 'timed out' : result.outputTooLarge ? 'output too large' : `exit ${result.exitCode}`
  return new CliCallError('CLI_FAILED', result.exitCode, text || `topview-3d-cli ${reason}`)
}

async function callCli(args: string[], stdin?: Buffer): Promise<Record<string, unknown>> {
  const result = await runCli(args, stdin ? { stdin, env: cliCacheEnv() } : { env: cliCacheEnv() })
  if (result.exitCode !== 0 || result.timedOut || result.outputTooLarge) throw failure(result)
  try {
    const body: unknown = JSON.parse(result.stdout.toString('utf8'))
    if (isRecord(body)) return body
  } catch {
    // Reported below.
  }
  throw new CliCallError('CLI_OUTPUT_INVALID', result.exitCode, 'topview-3d-cli printed no JSON object')
}

function int(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) ? value : 0
}

/** null: unknown project. 'busy': metadata.json is being replaced (or unreadable); poll again. */
export function readProjectRevision(id: string): ProjectRevision | null | 'busy' {
  const project = findLocalProject(id)
  if (!project) return null
  try {
    const metadata: unknown = JSON.parse(readFileSync(path.join(project.root, '.topview-3d', 'metadata.json'), 'utf8'))
    if (!isRecord(metadata) || !Number.isInteger(metadata.sceneSequence)) return 'busy'
    return { sceneSequence: metadata.sceneSequence as number, revision: int(metadata.revision) }
  } catch {
    return 'busy'
  }
}

/** Document, fcurves and sceneSequence from one read of the entity store (no torn doc/fcurves load). */
export async function readProjectState(id: string): Promise<ProjectState> {
  const project = requireProject(id)
  const body = await callCli(['document', 'get', project.root])
  return { document: body.document, fcurves: body.fcurves, sceneSequence: int(body.sceneSequence), revision: int(body.revision) }
}

/** Saves through `project adopt -`; with `base` + `baseSequence` the CLI merges three-way. */
export async function adoptProjectState(id: string, payload: ProjectSavePayload): Promise<AdoptResult> {
  const project = requireProject(id)
  const body = await callCli(['project', 'adopt', project.root, '-'], Buffer.from(JSON.stringify(payload), 'utf8'))
  return {
    adopted: body.adopted === true,
    operations: int(body.operations),
    sceneSequence: int(body.sceneSequence),
    revision: int(body.revision),
    overwritten: Array.isArray(body.overwritten) ? (body.overwritten as OverwrittenItem[]) : [],
    externalChanges: int(body.externalChanges),
  }
}
