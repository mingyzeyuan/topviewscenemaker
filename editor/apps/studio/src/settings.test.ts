// Topview Director: node --test parity of the settings folder rule with the CLI (SET-01). Twin:
// agent/topview_3d_cli/tests/test_settings.py::test_cases on the same fixture.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { invalidateSettings, resolveCacheDir, resolveFolders, type FolderName } from './settings.ts'

interface Case {
  name: string
  env: Record<string, string>
  home: boolean
  file: unknown
  expect: Record<string, { path?: string | null; source?: string; error?: string }>
}

const CASES: Case[] = JSON.parse(readFileSync(
  new URL('../../../../agent/topview_3d_cli/tests/fixtures/settings-cases.json', import.meta.url), 'utf8',
))

function fill<T>(value: T, home: string, tmp: string): T {
  if (typeof value === 'string') return value.replaceAll('{home}', home).replaceAll('{tmp}', tmp) as T
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, home, tmp)])) as T
  }
  return value
}

test('settings cases: the same folders and sources as the CLI', () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'tv-settings-'))
  try {
    CASES.forEach((item, index) => {
      const home = path.join(tmp, `home${index}`)
      mkdirSync(home)
      const env: NodeJS.ProcessEnv = fill(item.env, home, tmp)
      if (item.home) env.TOPVIEW3D_HOME = home
      if (typeof item.file === 'string') writeFileSync(path.join(home, 'settings.json'), item.file)
      else if (item.file !== null) writeFileSync(path.join(home, 'settings.json'), JSON.stringify(fill(item.file, home, tmp)))
      for (const [name, want] of Object.entries(item.expect)) {
        const label = `${item.name}: ${name}`
        if (want.error) {
          assert.throws(() => resolveFolders(env), new RegExp(want.error), label)
          continue
        }
        let info
        try {
          info = resolveFolders(env)[name as FolderName]
        } catch {
          assert.equal(name, 'cache', label) // only the cache resolves while the file is broken
          info = { path: resolveCacheDir(env), source: 'default' }
        }
        assert.equal(info.source, want.source, label)
        assert.equal(info.path === null, want.path === null, label)
        if (want.path) assert.equal(path.resolve(info.path!), path.resolve(fill(want.path, home, tmp)), label)
      }
    })
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('a rewritten settings file is seen after invalidateSettings()', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'tv-settings-'))
  try {
    const env = { TOPVIEW3D_HOME: home }
    const file = path.join(home, 'settings.json')
    writeFileSync(file, JSON.stringify({ version: 1, exports: 'a' }))
    assert.equal(resolveFolders(env).exports.path, path.resolve(home, 'a'))
    writeFileSync(file, JSON.stringify({ version: 1, exports: 'b' }))
    invalidateSettings()
    assert.equal(resolveFolders(env).exports.path, path.resolve(home, 'b'))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
