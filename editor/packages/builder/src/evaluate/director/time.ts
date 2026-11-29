// Topview Director: time parsing for director commands (D-03). Seconds by default, exact frames with an `f` suffix.
// Ranges follow the closed storage rule of frameRange.ts: a seconds end is exclusive (0..5 s -> [0,119] at 24 fps),
// a frame end ("119f") is inclusive. Pure, never throws. Python never re-parses times (banker's rounding differs).
import { formatPromptRange, promptSeconds, type FrameRange } from '../frameRange'
import { safeFps } from '../timecode'

export type TimeInput = number | string

export interface TimeValue {
  frame: number
  seconds: number
  rounded: boolean
}

export type TimeParse = { ok: true; value: TimeValue } | { ok: false; error: string }

export type RangeParse =
  | { ok: true; frameStart: number; frameEnd: number; rounded: boolean }
  | { ok: false; error: string }

const SECONDS_RE = /^\d+(\.\d+)?$/
const FRAMES_RE = /^\d+f$/

type Parsed = { ok: true; value: TimeValue; frames: boolean } | { ok: false; error: string }

function round4(x: number): number {
  return Math.round(x * 1e4) / 1e4
}

function show(input: unknown): string {
  if (typeof input === 'string') return JSON.stringify(input)
  if (typeof input === 'number') return String(input)
  if (input === undefined) return 'undefined'
  try {
    return JSON.stringify(input) ?? String(input)
  } catch {
    return String(input)
  }
}

function parseTime(input: unknown, fps: number, what: string): Parsed {
  const rate = safeFps(fps)
  const bad = (why: string): Parsed => ({
    ok: false,
    error: `invalid ${what} ${show(input)}: ${why} (use seconds like 3.5 or "3.5", or frames like "84f")`,
  })
  let seconds: number
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return bad('not a finite number')
    if (input < 0) return bad('negative')
    seconds = input
  } else if (typeof input === 'string') {
    const text = input.trim()
    if (FRAMES_RE.test(text)) {
      const frame = Number(text.slice(0, -1))
      if (!Number.isSafeInteger(frame)) return bad('frame number too large')
      return { ok: true, value: { frame, seconds: round4(frame / rate), rounded: false }, frames: true }
    }
    if (!SECONDS_RE.test(text)) return bad('not a time')
    seconds = Number(text)
  } else {
    return bad('not a number or string')
  }
  const exact = seconds * rate
  const frame = Math.round(exact)
  if (!Number.isSafeInteger(frame)) return bad('too large')
  return {
    ok: true,
    value: { frame, seconds: round4(frame / rate), rounded: Math.abs(exact - frame) > 1e-9 },
    frames: false,
  }
}

/** A point in time: seconds -> round(t * fps); "84f" -> frame 84. */
export function parseInstant(input: unknown, fps: number): TimeParse {
  const r = parseTime(input, fps, 'time')
  return r.ok ? { ok: true, value: r.value } : r
}

/** A length of time; `value.frame` is the frame COUNT. */
export function parseDuration(input: unknown, fps: number): TimeParse {
  const r = parseTime(input, fps, 'duration')
  return r.ok ? { ok: true, value: r.value } : r
}

/** Closed frame range. Seconds end is exclusive (round(end * fps) - 1); a frame end ("119f") is inclusive. */
export function parseRange(start: unknown, end: unknown, fps: number): RangeParse {
  const s = parseTime(start, fps, 'start time')
  if (!s.ok) return s
  const e = parseTime(end, fps, 'end time')
  if (!e.ok) return e
  const frameStart = s.value.frame
  const frameEnd = e.frames ? e.value.frame : e.value.frame - 1
  if (frameEnd < frameStart) {
    return {
      ok: false,
      error: `invalid range ${show(start)}..${show(end)}: frames [${frameStart}, ${frameEnd}] are empty or reversed (a seconds end is exclusive, a frame end like "119f" is inclusive)`,
    }
  }
  return { ok: true, frameStart, frameEnd, rounded: s.value.rounded || e.value.rounded }
}

export function timeOut(frame: number, fps: number): { seconds: number; frame: number } {
  return { seconds: round4(frame / safeFps(fps)), frame }
}

export function rangeOut(
  r: FrameRange,
  fps: number,
): {
  start: { seconds: number; frame: number }
  end: { seconds: number; frame: number }
  promptSeconds: [number, number]
  prompt: string
} {
  const p = promptSeconds(r, fps)
  return {
    start: timeOut(r.frameStart, fps),
    end: timeOut(r.frameEnd, fps),
    promptSeconds: [round4(p.start), round4(p.end)],
    prompt: formatPromptRange(r, fps),
  }
}
