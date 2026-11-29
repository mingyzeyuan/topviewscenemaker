// Topview Director: the Director's live-cut playback (05-11, SHOT-04), split out of directorWorkspace.ts (05-13).
// Play runs the upstream FilmPlaybackController clock over the active cut list and resolves each tick with
// resolveEditSequenceFrame (the Film and export path); Cut view renders the frame through the cut's camera (engine
// program preview), Free view moves the scene frame. Film's own tick handler stays inert because workspaceMode
// stays 'scene'. The workspace owns the observable state (playhead, programPlaying) and calls these methods from
// its actions.
import { action } from 'mobx'
import type { DirectorDocument, EditSequenceClip } from '../contract/types'
import type { FilmPlaybackSnapshot } from '../engine/FilmPlaybackController'
import { activeCutSequence } from '../evaluate/director/cuts'
import { getClipDurationFrames, getEditSequenceDurationFrames, resolveEditSequenceFrame } from '../evaluate/editSequence'
import type { StudioSession } from './StudioSession'

/** The workspace state playback reads and writes (always inside the workspace's actions). */
export interface PlaybackOwner {
  readonly active: boolean
  readonly view: 'cut' | 'free'
  readonly document: DirectorDocument | null
  playhead: number
  programPlaying: boolean
  clampFrame(frame: number): number
}

export const cutClips = (doc: DirectorDocument | null): readonly EditSequenceClip[] =>
  (doc ? activeCutSequence(doc)?.clips : null) ?? []

/** The sequence frame showing source frame `frame` (the first cut covering it), or null when no cut does. */
function sequenceFrameAt(clips: readonly EditSequenceClip[], frame: number): number | null {
  let cursor = 0
  for (const clip of clips) {
    const duration = getClipDurationFrames(clip)
    if (duration <= 0) continue
    if (frame >= clip.sourceFrameStart && frame <= clip.sourceFrameEnd) return cursor + frame - clip.sourceFrameStart
    cursor += duration
  }
  return null
}

/** Source frame -> sequence frame -> resolveEditSequenceFrame, the same resolution as playback and export. */
export function resolveAt(clips: readonly EditSequenceClip[], frame: number) {
  const sequenceFrame = sequenceFrameAt(clips, frame)
  return sequenceFrame === null ? null : resolveEditSequenceFrame(clips, sequenceFrame)
}

export class DirectorPlayback {
  /** the Director began the engine program preview and has not ended it */
  private programOn = false
  /** no-cut scene playback: the engine 'frame' subscription that moves the playhead */
  private stopFollow: (() => void) | null = null

  constructor(
    private readonly session: StudioSession,
    private readonly owner: PlaybackOwner,
  ) {}

  /**
   * Cuts exist: play the cut list from the playhead's sequence frame on the playback clock (Cut view through the
   * program camera, Free view through the scene frame). No cuts: upstream scene playback, the playhead following
   * the engine frame.
   */
  play(): void {
    const doc = this.owner.document
    if (!doc) return
    const clips = cutClips(doc)
    const duration = getEditSequenceDurationFrames(clips)
    if (duration <= 0) {
      this.endProgram()
      this.stopFollowing()
      this.stopFollow = this.session.engine.on('frame', (frame) => this.followFrame(frame))
      this.session.togglePlay()
      return
    }
    this.session.editor.setPlaying(false)
    this.session.engine.pause()
    const playback = this.session.playback
    playback.setFps(doc.content.timeline.fps)
    playback.seekSequence(sequenceFrameAt(clips, this.owner.playhead) ?? 0, duration)
    if (this.owner.view === 'cut') this.beginProgram()
    this.owner.programPlaying = true
    playback.playSequence(duration)
  }

  /** Stop either clock; the scene frame goes to the playhead and Cut view keeps showing the shot there. */
  pause(): void {
    this.stopProgramClock()
    if (this.session.editor.playing) {
      this.session.editor.setPlaying(false)
      this.owner.playhead = this.owner.clampFrame(this.session.engine.currentFrame)
    }
    this.stopFollowing()
    this.settle()
  }

  /** One tick of the playback clock; only the Director's own playback acts on it. */
  handleTick(snapshot: FilmPlaybackSnapshot): void {
    if (!this.owner.active || !this.owner.programPlaying) return
    const doc = this.owner.document
    const hit = doc ? resolveEditSequenceFrame(cutClips(doc), snapshot.sequenceFrame) : null
    if (snapshot.mode !== 'sequence') {
      // the clock stopped by itself (end of the cut list: its last frame) or was reset
      this.owner.programPlaying = false
      if (hit) this.owner.playhead = hit.sourceFrame
      if (doc) this.settle()
      return
    }
    if (!hit) return
    this.owner.playhead = hit.sourceFrame
    if (this.owner.view === 'cut') {
      this.beginProgram()
      this.session.engine.previewProgramFrame(hit.sourceFrame, hit.cameraNodeId)
    } else {
      this.session.setFrame(hit.sourceFrame)
    }
  }

  /** Cut view idle: show the shot covering `frame`; no cut there = the free scene view. */
  previewAt(frame: number): void {
    const hit = resolveAt(cutClips(this.owner.document), frame)
    if (!hit) {
      this.endProgram()
      return
    }
    this.beginProgram()
    this.session.engine.previewProgramFrame(hit.sourceFrame, hit.cameraNodeId)
  }

  endProgram(): void {
    if (!this.programOn) return
    this.programOn = false
    this.session.engine.endProgramPreview()
  }

  stopProgramClock(): void {
    if (!this.owner.programPlaying) return
    this.owner.programPlaying = false
    this.session.playback.pause()
  }

  stopFollowing(): void {
    this.stopFollow?.()
    this.stopFollow = null
  }

  dispose(): void {
    this.stopProgramClock()
    this.stopFollowing()
  }

  private settle(): void {
    this.session.setFrame(this.owner.playhead)
    if (this.owner.active && this.owner.view === 'cut') this.previewAt(this.owner.playhead)
  }

  // Idempotent on the engine side; called before every program frame because upstream (draft switch) may end it.
  private beginProgram(): void {
    this.programOn = true
    this.session.engine.beginProgramPreview()
  }

  private followFrame = action((frame: number) => {
    if (this.session.editor.playing) this.owner.playhead = this.owner.clampFrame(frame)
  })
}
