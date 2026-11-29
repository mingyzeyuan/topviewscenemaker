#!/usr/bin/env node
// Topview Director: Studio production build for smoke runs, isolated from the operator's running Studio.
//
//   node scripts/smoke-build.mjs        (from editor/apps/studio)
//
// Builds into .next-smoke (never .next or .next-dev) and leaves tsconfig.json and next-env.d.ts byte-identical:
// `next build` appends `.next-smoke/types/**/*.ts` to the tsconfig include and may rewrite next-env.d.ts, so both
// are snapshotted first and written back in `finally` (pattern: stage-standalone.mjs). Exits with next's status.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST = '.next-smoke'
const KEEP = ['tsconfig.json', 'next-env.d.ts'].map((name) => path.join(APP, name))

function run(args, env = {}) {
  const result = spawnSync(process.execPath, args, { cwd: APP, stdio: 'inherit', env: { ...process.env, ...env } })
  if (result.error) throw result.error
  return result.status ?? 1
}

const snapshot = new Map(KEEP.map((file) => [file, existsSync(file) ? readFileSync(file) : null]))
// Ctrl-C reaches the child too; staying alive here lets `finally` restore the files.
process.on('SIGINT', () => {})
const started = Date.now()
let status = 1
try {
  status = run([path.join(APP, 'scripts', 'copy-draco.cjs')])
  if (status === 0) {
    status = run([path.join(APP, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'], {
      NEXT_DIST_DIR: DIST,
      NEXT_TELEMETRY_DISABLED: '1',
    })
  }
} finally {
  for (const [file, bytes] of snapshot) {
    if (bytes === null) rmSync(file, { force: true })
    else if (!existsSync(file) || !readFileSync(file).equals(bytes)) writeFileSync(file, bytes)
  }
}
process.stderr.write(`smoke-build: exit ${status} after ${((Date.now() - started) / 1000).toFixed(1)} s (${DIST})\n`)
process.exit(status)
