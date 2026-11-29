// Topview Director: D-03 time parsing (seconds default, "Nf" frames, closed ranges with exclusive seconds end).
import { describe, expect, test } from 'vitest'
import { parseDuration, parseInstant, parseRange, rangeOut, timeOut } from '../time'

describe('parseInstant', () => {
  test('seconds as number or string', () => {
    expect(parseInstant(3.5, 24)).toEqual({ ok: true, value: { frame: 84, seconds: 3.5, rounded: false } })
    expect(parseInstant('3.5', 24)).toEqual({ ok: true, value: { frame: 84, seconds: 3.5, rounded: false } })
    expect(parseInstant(' 3.5 ', 24)).toEqual({ ok: true, value: { frame: 84, seconds: 3.5, rounded: false } })
  })

  test('frames with f suffix', () => {
    expect(parseInstant('84f', 24)).toEqual({ ok: true, value: { frame: 84, seconds: 3.5, rounded: false } })
    expect(parseInstant('0f', 24)).toEqual({ ok: true, value: { frame: 0, seconds: 0, rounded: false } })
  })

  test('non-integer frame time is rounded and reported', () => {
    expect(parseInstant(0.1, 24)).toEqual({ ok: true, value: { frame: 2, seconds: 0.0833, rounded: true } })
  })

  test.each([-1, '-1', 'abc', '1.5f', NaN, Infinity, null, '', '3.5s'])('rejects %s', (input) => {
    const r = parseInstant(input, 24)
    expect(r.ok).toBe(false)
    if (r.ok) return
    const shown = typeof input === 'string' ? JSON.stringify(input) : String(input)
    expect(r.error).toContain(shown)
  })
})

describe('parseDuration', () => {
  test('frame count', () => {
    expect(parseDuration(2, 24)).toEqual({ ok: true, value: { frame: 48, seconds: 2, rounded: false } })
    expect(parseDuration('48f', 24)).toEqual({ ok: true, value: { frame: 48, seconds: 2, rounded: false } })
    expect(parseDuration(0, 24)).toEqual({ ok: true, value: { frame: 0, seconds: 0, rounded: false } })
  })

  test('rejects negatives', () => {
    expect(parseDuration(-0.5, 24).ok).toBe(false)
  })
})

describe('parseRange', () => {
  test('seconds end is exclusive, frame end inclusive', () => {
    expect(parseRange(0, 5, 24)).toEqual({ ok: true, frameStart: 0, frameEnd: 119, rounded: false })
    expect(parseRange('0', '119f', 24)).toEqual({ ok: true, frameStart: 0, frameEnd: 119, rounded: false })
    expect(parseRange(5, 10, 24)).toEqual({ ok: true, frameStart: 120, frameEnd: 239, rounded: false })
    expect(parseRange(3.5, 4.5, 24)).toEqual({ ok: true, frameStart: 84, frameEnd: 107, rounded: false })
  })

  test('rounded flag propagates', () => {
    const r = parseRange(0.1, 1, 24)
    expect(r).toEqual({ ok: true, frameStart: 2, frameEnd: 23, rounded: true })
  })

  test('empty or reversed ranges fail', () => {
    expect(parseRange(2, 2, 24).ok).toBe(false)
    expect(parseRange(5, 3, 24).ok).toBe(false)
  })

  test('bad start or end fails with its message', () => {
    const r = parseRange('x', 5, 24)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('"x"')
  })
})

describe('output', () => {
  test('timeOut', () => {
    expect(timeOut(84, 24)).toEqual({ seconds: 3.5, frame: 84 })
  })

  test('rangeOut', () => {
    expect(rangeOut({ frameStart: 0, frameEnd: 119 }, 24)).toEqual({
      start: { seconds: 0, frame: 0 },
      end: { seconds: 4.9583, frame: 119 },
      promptSeconds: [0, 5],
      prompt: '[0:00-0:05]',
    })
  })
})
