// Topview Director: the fork-only director locale modules (locale/director/<lang>.ts) are merged into every builder
// locale and the fallback dict, share the English key set and placeholders, and stay strict JSON after `= ` (the
// editor/scripts/check-locales.cjs readDictionary contract).
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { getFallbackDict, getLocaleDict, listLocales } from '../catalog'
import { DIRECTOR_GESTURE_ERROR_CODES } from '../../components/director/utils'
import { MOVE_FIELD_KINDS, SHOT_ANGLES, SHOT_MOVES, SHOT_SIZES } from '../../evaluate/director/cuts'
import { lookup } from '../t'
import type { LocaleDict } from '../types'

const HERE = dirname(fileURLToPath(import.meta.url))
const DIRECTOR_DIR = join(HERE, '..', 'director')
const STRINGS_DIR = join(HERE, '..', 'strings')

function leaves(dict: LocaleDict, prefix = ''): [string, string][] {
  return Object.entries(dict).flatMap(([key, value]) =>
    typeof value === 'string' ? [[prefix + key, value] as [string, string]] : leaves(value, `${prefix}${key}.`),
  )
}

const placeholders = (value: string) => (value.match(/\{\{\w+\}\}/g) ?? []).sort()

function directorOf(locale: string): LocaleDict {
  const dict = getLocaleDict(locale).director
  expect(typeof dict, `${locale}: director dict`).toBe('object')
  return dict as LocaleDict
}

describe('director locale modules', () => {
  const english = new Map(leaves(directorOf('en')))

  it('one module per builder locale', () => {
    const names = (dir: string) => readdirSync(dir).filter((n) => n.endsWith('.ts')).map((n) => n.slice(0, -3)).sort()
    expect(names(DIRECTOR_DIR)).toEqual(names(STRINGS_DIR))
  })

  it.each(listLocales())('%s: same director keys as English, non-empty, same placeholders', (locale) => {
    const own = new Map(leaves(directorOf(locale)))
    expect([...own.keys()].sort()).toEqual([...english.keys()].sort())
    for (const [key, value] of own) {
      expect(value.trim(), `${locale}: ${key}`).not.toBe('')
      expect(placeholders(value), `${locale}: ${key}`).toEqual(placeholders(english.get(key) as string))
    }
  })

  it('fallback dict carries the director strings; upstream keys stay', () => {
    const fallback = getFallbackDict()
    expect((fallback.director as LocaleDict).mode).toBe('Director')
    expect((fallback.film as LocaleDict).modeScene).toBe('Scene')
  })

  it('05-10: every gesture error code, shot size and move kind has a string (keys built at run time)', () => {
    const dict = getLocaleDict('en')
    const keys = [
      'director.error.generic',
      ...DIRECTOR_GESTURE_ERROR_CODES.map((code) => `director.error.${code}`),
      ...SHOT_SIZES.map((size) => `director.shotSize.${size}`),
      ...SHOT_MOVES.map((move) => `director.move.${move}`),
    ]
    for (const key of keys) expect(lookup(dict, key), key).toBeTruthy()
  })

  it('05-12: every move status, shot angle, move field and side has a string (keys built at run time)', () => {
    const dict = getLocaleDict('en')
    const statuses = ['compiled', 'edited', 'out-of-sync', 'missing', 'deleted-in-studio', 'camera-locked', 'none']
    const keys = [
      ...statuses.map((s) => `director.moveStatus.${s}`),
      ...SHOT_ANGLES.map((a) => `director.shotAngle.${a}`),
      ...Object.keys(MOVE_FIELD_KINDS).map((f) => `director.moveField.${f}`),
      ...['behind', 'left', 'right'].map((s) => `director.moveSide.${s}`),
    ]
    for (const key of keys) expect(lookup(dict, key), key).toBeTruthy()
  })

  it('zh-CN names the workspace 导演', () => {
    expect(directorOf('zh-CN').mode).toBe('导演')
  })

  it('every module is a strict JSON literal after the first "= "', () => {
    for (const name of readdirSync(DIRECTOR_DIR).filter((n) => n.endsWith('.ts'))) {
      const source = readFileSync(join(DIRECTOR_DIR, name), 'utf8')
      const json = source.slice(source.indexOf('= ') + 2).trim().replace(/;$/, '')
      expect(() => JSON.parse(json), name).not.toThrow()
      expect(Object.keys(JSON.parse(json)), name).toEqual(['director'])
    }
  })
})
