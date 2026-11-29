// Frame ranges are stored closed: [frameStart, frameEnd], both frames included.
// The prompt range is half-open in seconds: start/fps .. (end+1)/fps, so 120 frames at 24 fps is [0:00-0:05].
// Prompt format is fixed in Phase 2 (D-13) so Phase 4 prompts never change it:
// whole seconds print m:ss, non-whole boundaries print one decimal (0:02.5). This is the only place that converts.
import { safeFps } from './timecode'

export interface FrameRange {
  frameStart: number
  frameEnd: number
}

export function frameCount(r: FrameRange): number {
  return r.frameEnd - r.frameStart + 1
}

export function containsFrame(r: FrameRange, frame: number): boolean {
  return frame >= r.frameStart && frame <= r.frameEnd
}

/** Closed-range overlap: [0,47] and [48,95] do not overlap, [0,48] and [48,95] do. */
export function rangesOverlap(a: FrameRange, b: FrameRange): boolean {
  return a.frameStart <= b.frameEnd && b.frameStart <= a.frameEnd
}

export function promptSeconds(r: FrameRange, fps: number): { start: number; end: number } {
  const rate = safeFps(fps)
  return { start: r.frameStart / rate, end: (r.frameEnd + 1) / rate }
}

/** m:ss, plus one decimal only when the rounded tenth is non-zero. Integer tenths keep the carry exact (59.96 s -> 1:00). */
export function formatPromptSeconds(seconds: number): string {
  const tenths = Math.round(seconds * 10)
  const whole = Math.floor(tenths / 10)
  const d = tenths % 10
  const m = Math.floor(whole / 60)
  const s = whole % 60
  const base = `${m}:${String(s).padStart(2, '0')}`
  return d !== 0 ? `${base}.${d}` : base
}

export function formatPromptRange(r: FrameRange, fps: number): string {
  const { start, end } = promptSeconds(r, fps)
  return `[${formatPromptSeconds(start)}-${formatPromptSeconds(end)}]`
}
