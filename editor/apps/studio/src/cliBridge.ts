// Topview Director: token-protected CLI bridge for local agents (server only; FND-07, D-04..D-08).
// Shared by the loopback route app/api/cli and the WSL vNIC listener. Protocol messages are
// English on purpose: they go to agents, not to the Studio UI.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { resolveCliCommand, runCli } from './cliRunner'
import { cacheDir } from './localProjects'
import { cliCacheEnv } from './settings'

const MAX_ARGS = 256

export interface BridgeResponse { status: number, body: Record<string, unknown> }

export function bridgeTokenPath(): string {
  return path.join(cacheDir(), 'studio', 'bridge-token')
}

/** Creates the token once ('wx': route and listener may race) and returns the current one. Delete the file to rotate. */
export function ensureBridgeToken(): string {
  const file = bridgeTokenPath()
  mkdirSync(path.dirname(file), { recursive: true })
  try {
    writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  return readFileSync(file, 'utf8').trim()
}

export function bridgeError(status: number, code: string, error: string): BridgeResponse {
  return { status, body: { ok: false, code, error } }
}

function authorized(authorization: string | null): boolean {
  const match = /^Bearer (\S+)$/.exec(authorization?.trim() ?? '')
  if (!match) return false
  const expected = Buffer.from(ensureBridgeToken())
  const given = Buffer.from(match[1])
  return expected.length > 0 && given.length === expected.length && timingSafeEqual(given, expected)
}

const UNAUTHORIZED = () => bridgeError(401, 'BRIDGE_UNAUTHORIZED', 'missing or wrong bridge token')
const invalid = (error: string) => bridgeError(400, 'BRIDGE_REQUEST_INVALID', error)

export function handleBridgeHealth(authorization: string | null): BridgeResponse {
  if (!authorized(authorization)) return UNAUTHORIZED()
  return { status: 200, body: { ok: true, service: 'topview-director-cli-bridge' } }
}

interface BridgeRequest { args: string[], cwd?: string, stdin?: Buffer, timeoutMs?: number }

function parseRequest(raw: unknown): BridgeRequest | BridgeResponse {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('body must be a JSON object')
  const body = raw as Record<string, unknown>
  const { args, cwd, stdin, timeoutMs } = body
  if (!Array.isArray(args) || args.length < 1 || args.length > MAX_ARGS) {
    return invalid(`args must be an array of 1..${MAX_ARGS} strings`)
  }
  if (!args.every((arg) => typeof arg === 'string')) return invalid('every item in args must be a string')
  const request: BridgeRequest = { args: args as string[] }
  if (cwd !== undefined) {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return invalid('cwd must be an absolute path')
    let isDir = false
    try {
      isDir = statSync(cwd).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir) return invalid('cwd must be an existing directory')
    request.cwd = cwd
  }
  if (stdin !== undefined) {
    if (typeof stdin !== 'string') return invalid('stdin must be a base64 string')
    request.stdin = Buffer.from(stdin, 'base64')
  }
  if (timeoutMs !== undefined) {
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) return invalid('timeoutMs must be a finite number')
    request.timeoutMs = timeoutMs
  }
  return request
}

export async function handleBridgeCall(authorization: string | null, rawBody: unknown): Promise<BridgeResponse> {
  if (!authorized(authorization)) return UNAUTHORIZED()
  const request = parseRequest(rawBody)
  if ('status' in request) return request
  let result
  try {
    result = await runCli(request.args, { cwd: request.cwd, stdin: request.stdin, timeoutMs: request.timeoutMs, env: cliCacheEnv() })
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : String(error))
    return bridgeError(500, 'BRIDGE_SPAWN_FAILED', `could not start ${resolveCliCommand().command}: ${reason}`)
  }
  if (result.outputTooLarge) {
    return bridgeError(413, 'BRIDGE_OUTPUT_TOO_LARGE', 'CLI output exceeded the bridge limit; the process was stopped')
  }
  return {
    status: 200,
    body: {
      exitCode: result.exitCode,
      stdout: result.stdout.toString('base64'),
      stderr: result.stderr.toString('base64'),
      timedOut: result.timedOut,
    },
  }
}
