import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  containsFrame,
  formatPromptRange,
  formatPromptSeconds,
  frameCount,
  promptSeconds,
  rangesOverlap,
} from '../frameRange'

const r = (frameStart: number, frameEnd: number) => ({ frameStart, frameEnd })

test('closed storage range: frameCount and containsFrame include both ends', () => {
  assert.equal(frameCount(r(0, 119)), 120)
  assert.equal(containsFrame(r(10, 20), 20), true)
  assert.equal(containsFrame(r(10, 20), 21), false)
})

test('closed-range overlap: touching at a shared frame overlaps, adjacent ranges do not', () => {
  assert.equal(rangesOverlap(r(0, 47), r(48, 95)), false)
  assert.equal(rangesOverlap(r(0, 48), r(48, 95)), true)
  assert.equal(rangesOverlap(r(5, 5), r(5, 5)), true)
})

test('promptSeconds is half-open: start/fps .. (end+1)/fps', () => {
  assert.deepEqual(promptSeconds(r(0, 119), 24), { start: 0, end: 5 })
  assert.equal(promptSeconds(r(0, 0), 24).end, 1 / 24)
})

test('formatPromptRange whole seconds print m:ss (120 frames @24 = [0:00-0:05])', () => {
  assert.equal(formatPromptRange(r(0, 119), 24), '[0:00-0:05]')
  assert.equal(formatPromptRange(r(120, 191), 24), '[0:05-0:08]')
  assert.equal(formatPromptRange(r(1440, 1559), 24), '[1:00-1:05]')
  assert.equal(formatPromptRange(r(0, 14399), 24), '[0:00-10:00]')
})

test('formatPromptRange non-whole boundaries print one decimal (D-13)', () => {
  assert.equal(formatPromptRange(r(0, 59), 24), '[0:00-0:02.5]')
  assert.equal(formatPromptRange(r(60, 119), 24), '[0:02.5-0:05]')
  assert.equal(formatPromptRange(r(0, 31), 24), '[0:00-0:01.3]')
})

test('formatPromptRange rounding carries into minutes (59.958 s -> 1:00, never 0:60)', () => {
  assert.equal(formatPromptRange(r(0, 1438), 24), '[0:00-1:00]')
})

test('formatPromptRange degenerate single frame rounds end to 0:00', () => {
  assert.equal(formatPromptRange(r(0, 0), 24), '[0:00-0:00]')
})

test('formatPromptRange uses the given fps, fps 0 falls back via safeFps', () => {
  assert.equal(formatPromptRange(r(0, 89), 30), '[0:00-0:03]')
  const zero = formatPromptRange(r(0, 89), 0)
  assert.equal(zero.includes('NaN'), false)
  assert.equal(zero, '[0:00-1:30]')
})

test('formatPromptSeconds', () => {
  assert.equal(formatPromptSeconds(2.5), '0:02.5')
  assert.equal(formatPromptSeconds(65), '1:05')
  assert.equal(formatPromptSeconds(0.04), '0:00')
})
