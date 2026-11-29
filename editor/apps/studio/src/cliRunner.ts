// Topview Director: runs the real topview-3d-cli for the CLI bridge (server only).
// No shell (the repo path has a space, and Node refuses .cmd/.bat without one), UTF-8 child
// streams (piped Python stdout is cp1252 on Windows otherwise), output cap, timeout, tree kill.
// An abort signal (director export cancel) takes the same tree-kill path as the timeout.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

export const DEFAULT_TIMEOUT_MS = 15 * 60_000
export const MAX_TIMEOUT_MS = 60 * 60_000
export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

const MIN_TIMEOUT_MS = 1000

export interface CliCommand { command: string, prefix: string[] }
/**
 * `command` overrides resolveCliCommand() (tests run a plain Node child through the same path). `env` is merged over
 * process.env (callers pass settings.cliCacheEnv(); this file imports no settings code, node --test runs it as is).
 */
export interface CliRunOptions {
  cwd?: string, stdin?: Buffer, timeoutMs?: number, signal?: AbortSignal, command?: CliCommand, env?: Record<string, string>
}
export interface CliResult {
  exitCode: number, stdout: Buffer, stderr: Buffer, timedOut: boolean, outputTooLarge: boolean, aborted: boolean
}

/** TOPVIEW3D_PYTHON (set by `studio open`), else the dev checkout venv, else the console script on PATH. */
export function resolveCliCommand(): CliCommand {
  const python = process.env.TOPVIEW3D_PYTHON?.trim()
  if (python) return { command: python, prefix: ['-m', 'topview_3d_cli'] }
  const venv = path.resolve(
    process.cwd(), '..', '..', '..', 'agent', '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  )
  if (existsSync(venv)) return { command: venv, prefix: ['-m', 'topview_3d_cli'] }
  return { command: 'topview-3d-cli', prefix: [] }
}

function killTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    // child.kill() only ends Python; renderer Node/Chromium grandchildren would survive.
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {})
  } else {
    child.kill('SIGKILL')
  }
}

/** Resolves for any completion (any exit code, timeout, size cap, abort); rejects only when the spawn fails. */
export function runCli(args: string[], options: CliRunOptions = {}): Promise<CliResult> {
  const { command, prefix } = options.command ?? resolveCliCommand()
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS)
  return new Promise<CliResult>((resolve, reject) => {
    const child = spawn(command, [...prefix, ...args], {
      cwd: options.cwd,
      shell: false,
      windowsHide: true,
      env: { ...process.env, ...options.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      stdio: [options.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    let outBytes = 0
    let errBytes = 0
    let timedOut = false
    let outputTooLarge = false
    let aborted = false
    let killed = false
    const stop = () => {
      if (killed) return
      killed = true
      killTree(child)
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, timeoutMs)
    const onAbort = () => {
      aborted = true
      stop()
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted) onAbort()
    child.stdout!.on('data', (chunk: Buffer) => {
      outBytes += chunk.length
      if (outBytes > MAX_OUTPUT_BYTES) {
        outputTooLarge = true
        stop()
        return
      }
      out.push(chunk)
    })
    child.stderr!.on('data', (chunk: Buffer) => {
      errBytes += chunk.length
      if (errBytes > MAX_OUTPUT_BYTES) {
        outputTooLarge = true
        stop()
        return
      }
      err.push(chunk)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      resolve({ exitCode: code ?? 1, stdout: Buffer.concat(out), stderr: Buffer.concat(err), timedOut, outputTooLarge, aborted })
    })
    if (options.stdin) {
      // A CLI that exits before reading stdin closes the pipe; that EPIPE is not a bridge failure.
      child.stdin!.on('error', () => {})
      child.stdin!.end(options.stdin)
    }
  })
}
