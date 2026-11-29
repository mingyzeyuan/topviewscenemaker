// Topview Director: the Director workspace session layer (D-01, SHOT-03). A fork-only flag beside upstream
// `workspaceMode` (which stays 'scene' while the Director is active), so Scene and Film stay untouched. Every
// Director gesture is `apply(label, edits)`: the shared pure edit core (`applyDirectorEdits`, the same code the CLI
// runs) on the live document, committed as exactly one DocSnapshotCommand; a refused edit changes nothing. The
// deleted refs passed to the core are server tombstones plus Studio-local deletes since the last baseline, so a move
// clip the user deleted in Scene mode is never recreated (Pitfall 2). No React here; components reach it via bridge/.
// 05-11 live-cut playback (SHOT-04) lives in directorPlayback.ts; the workspace owns its observable state.
// 05-12: server tombstones come from `director show` through the DirectorHost (refreshServerState: on ready, after
// each successful save or agent reload); cutMoveStatus mirrors `director show`'s per-cut move status.
// 05-13 paths (D-03, PATH-04/05): pathViews (computed) drive the engine floor guide, installed on the engine object
// through the duck-typed pathGuideHostOf (no upstream engine edit), shown in Free view only; add-path mode appends
// waypoints at walking speed.
// 05-24 (D-13): applyStaged commits a non-edit document change (the path start = the character's placed position)
// with a move sync after it, through the same bookkeeping and one DocSnapshotCommand as apply.
// 05-26 (D-17): trimMove stages a move bar trim (trimMoveClip) through applyStaged; the sync keeps it as edited.
import { action, comparer, computed, makeObservable, observable, reaction } from 'mobx'
import type { DirectorDocument } from '../contract/types'
import { DocSnapshotCommand, snapshotDocState } from '../document/DocSnapshotCommand'
import type { DocSnapshotState } from '../document/DocSnapshotCommand'
import { DirectorPathGuide, pathGuideHostOf } from '../engine/director/pathGuide'
import type { FilmPlaybackSnapshot } from '../engine/FilmPlaybackController'
import { cutMoveSummaries } from '../evaluate/director/camera/summary'
import type { CutMoveStatus, CutMoveSummary } from '../evaluate/director/camera/summary'
import { DIRECTOR_CUTS_SEQUENCE_ID, activeCutSequence } from '../evaluate/director/cuts'
import type { DirectorCut } from '../evaluate/director/cuts'
import { applyDirectorEdits } from '../evaluate/director/edits'
import type { EditResult } from '../evaluate/director/edits'
import { directorHostOf } from '../host/directorHost'
import { localDeletedRefs, mergeDeletedRefs, trackedIds } from '../evaluate/director/studio/deleted'
import type { DeletedRef } from '../evaluate/director/studio/deleted'
import { trimMoveClip } from '../evaluate/director/studio/moveBars'
import { appendWaypoint, placeStart } from '../evaluate/director/studio/pathEdits'
import { pathViews, type PathView } from '../evaluate/director/studio/pathView'
import { DirectorPlayback, cutClips, resolveAt } from './directorPlayback'
import type { StudioSession } from './StudioSession'

export type DirectorView = 'cut' | 'free'

/** The cut under the playhead (view badge); index is 1-based in cut order, like the cut row and the shot list. */
export interface DirectorShot {
  cutId: string
  cameraId: string
  cameraName: string | null
  index: number
}

/** `director show`'s move status, plus camera-locked (the sync leaves the camera's clip alone). */
export type DirectorMoveStatus = CutMoveStatus | 'camera-locked'

/** warning = the last edit's compile warning for this cut (e.g. a follow without a subject), else null. */
export interface DirectorMoveState {
  status: DirectorMoveStatus
  warning: string | null
}

export type DirectorSelection =
  | { kind: 'cut'; id: string }
  | { kind: 'line'; id: string }
  | { kind: 'waypoint'; clipId: string; waypointId: string }
  | null

/** Add-path mode: floor clicks append waypoints to `character`'s path (node id). */
export type DirectorPathMode = { kind: 'add'; character: string } | null

/** code = the edit core's code (DIRECTOR_*), or 'write-locked' / 'no-document' from the workspace itself. */
export interface DirectorFailure {
  code: string
  message: string
  details?: unknown
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = (v: unknown): boolean => Array.isArray(v) && v.length > 0

/**
 * A director project: waypoint paths or script clips, the `director_cuts` (or a scene-script tagged) active
 * sequence, `content.director`, or any node with `director` data.
 */
export function isDirectorDocument(doc: DirectorDocument | null): boolean {
  const content = doc?.content
  if (!content) return false
  const anim = content.timeline?.animation as Record<string, unknown> | undefined
  if (nonEmpty(anim?.waypointPathClips) || nonEmpty(anim?.scriptClips)) return true
  const seq = activeCutSequence(doc) as (ReturnType<typeof activeCutSequence> & { director?: unknown }) | null
  if (seq && (seq.id === DIRECTOR_CUTS_SEQUENCE_ID || isObj(seq.director))) return true
  if (isObj((content as { director?: unknown }).director)) return true
  return (content.nodes ?? []).some((n) => isObj((n as { director?: unknown } | null)?.director))
}

export class DirectorWorkspace {
  active = false
  selection: DirectorSelection = null
  view: DirectorView = 'cut'
  linesVisible = true
  playhead = 0
  lastFailure: DirectorFailure | null = null
  lastWarnings: unknown[] = []
  lastSkipped: unknown[] = []
  serverDeleted: DeletedRef[] = []
  /** the Director's live-cut clock runs (session.playback in 'sequence' mode, started by togglePlay) */
  programPlaying = false
  pathMode: DirectorPathMode = null

  /** tracked ids at the last load / save / reload; ids the Director's own edits created are added on apply */
  private baseline = new Set<string>()
  /** tracked ids the Director's own edits removed since the baseline (not Studio deletes) */
  private directorRemoved = new Set<string>()
  private readonly disposers: (() => void)[] = []
  private readonly playback: DirectorPlayback
  /** floor lines on the engine scene while the Director is active (null without a scene host) */
  private pathGuide: DirectorPathGuide | null = null
  /** cutMoveSummaries compiles every moving cut: cached per document revision and tombstone / warning state */
  private moveSummaries: { key: unknown[]; value: CutMoveSummary[] } | null = null

  constructor(private readonly session: StudioSession) {
    this.playback = new DirectorPlayback(session, this)
    makeObservable(this, {
      active: observable,
      selection: observable.ref,
      view: observable,
      linesVisible: observable,
      playhead: observable,
      lastFailure: observable.ref,
      lastWarnings: observable.ref,
      lastSkipped: observable.ref,
      serverDeleted: observable.ref,
      programPlaying: observable,
      pathMode: observable.ref,
      playing: computed,
      currentShot: computed,
      pathViews: computed,
      pathFocusNodeId: computed,
      enter: action,
      leave: action,
      apply: action,
      applyStaged: action,
      placeCharacter: action,
      trimMove: action,
      setServerDeleted: action,
      select: action,
      setView: action,
      setLinesVisible: action,
      seek: action,
      togglePlay: action,
      pause: action,
      handleTick: action,
      startAddPath: action,
      finishAddPath: action,
      addPathPoint: action,
    })
    this.disposers.push(session.playback.subscribe((snapshot) => this.handleTick(snapshot)))
    // Cut view while idle: an edit or undo that changes the cut under the playhead re-aims the program preview.
    this.disposers.push(
      reaction(
        () => (this.active && this.view === 'cut' && !this.programPlaying
          ? `${this.currentShot?.cutId ?? ''}|${this.currentShot?.cameraId ?? ''}`
          : null),
        (key) => {
          if (key !== null) this.playback.previewAt(this.playhead)
        },
      ),
    )
    // A successful save or an agent reload leaves the document clean: fetch the store's tombstones again.
    this.disposers.push(
      reaction(
        () => session.dirty,
        (dirty) => {
          if (!dirty) void this.refreshServerState()
        },
      ),
    )
    // Scene playback (no cuts) stopped by itself or elsewhere: stop following the engine frame.
    this.disposers.push(
      reaction(
        () => session.editor.playing,
        (playing) => {
          if (!playing) this.playback.stopFollowing()
        },
      ),
    )
    // Once per load: `ready` goes false -> true on every draft load, never on an agent reload (applyHostDocument).
    this.disposers.push(
      reaction(
        () => session.editor.ready,
        (ready) => {
          if (ready) this.loaded()
        },
      ),
    )
    // Paths on the floor while active; visible in Free view only (Cut view looks through the cut's camera).
    this.disposers.push(
      reaction(
        () => [this.active, this.pathViews, this.pathFocusNodeId, this.view] as const,
        () => this.syncPathGuide(),
        { equals: comparer.shallow, fireImmediately: true },
      ),
    )
    // 05-06 creates the workspace from a component on mount, often after the document is already loaded.
    if (session.editor.ready) this.loaded()
  }

  private get doc(): DirectorDocument | null {
    return this.session.docModel.toContract()
  }

  /** The live document (05-10 keyboard: cut list and bounds at key time). */
  get document(): DirectorDocument | null {
    return this.doc
  }

  private loaded(): void {
    this.rebaseline()
    if (isDirectorDocument(this.doc)) this.enter()
    void this.refreshServerState()
  }

  enter(): void {
    if (this.session.editor.workspaceMode === 'film') this.session.setWorkspaceMode('scene')
    // Film refuses to switch during a drag or an export; the Director never runs on top of Film.
    if (this.session.editor.workspaceMode !== 'scene') return
    this.playhead = this.clampFrame(this.session.engine.currentFrame)
    this.active = true
    if (this.view === 'cut') this.playback.previewAt(this.playhead)
  }

  leave(target: 'scene' | 'film'): void {
    const wasPlaying = this.programPlaying
    this.playback.stopProgramClock()
    this.playback.stopFollowing()
    this.playback.endProgram()
    if (wasPlaying && this.doc) this.session.setFrame(this.playhead)
    this.pathMode = null
    this.active = false
    if (target === 'film') this.session.setWorkspaceMode('film')
  }

  /** Playing in the Director: the live-cut clock, or the scene clock (no cuts). */
  get playing(): boolean {
    return this.programPlaying || this.session.editor.playing
  }

  /** The cut under the playhead in the active cut list, or null (no cuts, or a span no cut covers). */
  get currentShot(): DirectorShot | null {
    const doc = this.session.docModel.snapshot
    const hit = resolveAt(cutClips(doc), this.playhead)
    if (!hit || !doc) return null
    const node = doc.content.nodes.find((n) => n?.id === hit.cameraNodeId)
    const name = typeof node?.name === 'string' && node.name ? node.name : null
    return { cutId: hit.clipId, cameraId: hit.cameraNodeId, cameraName: name, index: hit.clipIndex + 1 }
  }

  /** Floor polylines, colours and waypoint labels of every waypoint path (the 05-14 overlay reads the labels). */
  get pathViews(): PathView[] {
    const doc = this.session.docModel.snapshot
    return doc ? pathViews(doc, null, { fps: doc.content.timeline.fps }) : []
  }

  /** The character whose path is highlighted: the selected waypoint's, add mode's, else the selected node. */
  get pathFocusNodeId(): string | null {
    const sel = this.selection
    if (sel?.kind === 'waypoint') return this.pathViews.find((v) => v.clipId === sel.clipId)?.nodeId ?? null
    if (this.pathMode) return this.pathMode.character
    const node = this.session.editor.selection
    return node?.kind === 'node' ? node.nodeId : null
  }

  /** Stage `edits` with the shared edit core and commit them as one undo step; null on success. */
  apply(label: string, edits: unknown[], opts: { mergeKey?: string } = {}): DirectorFailure | null {
    const before = this.beginApply('apply')
    if (!('doc' in before)) return before
    const result = applyDirectorEdits(before.doc, before.fcurves, edits, { deleted: this.deletedRefs() })
    return this.commit(label, before, result, opts.mergeKey)
  }

  /**
   * Stage a document change that is not a director edit (05-24 the path start; 05-26 the move trim), re-sync the
   * camera moves after it under the usual ownership rules (move-sync without force), and commit one undo step.
   * `stage` gets a copy of the live document; null = nothing to change (DIRECTOR_TARGET_NOT_FOUND). Null on success.
   */
  applyStaged(label: string, stage: (doc: DirectorDocument) => DirectorDocument | null): DirectorFailure | null {
    const before = this.beginApply('applyStaged')
    if (!('doc' in before)) return before
    const staged = stage(structuredClone(before.doc))
    if (!staged) return this.fail({ code: 'DIRECTOR_TARGET_NOT_FOUND', message: `${label}: nothing to change` })
    const result = applyDirectorEdits(staged, before.fcurves, [{ op: 'move-sync' }], { deleted: this.deletedRefs() })
    return this.commit(label, before, result)
  }

  /** D-13: the start handle's drop. The character's placed position (what Scene edits) moves to (x, z). */
  placeCharacter(nodeId: string, x: number, z: number, label = 'Move path start'): DirectorFailure | null {
    return this.applyStaged(label, (doc) => placeStart(doc, nodeId, x, z))
  }

  /**
   * D-17: a move bar end dropped at `frame`. The move clip stretches into the new range inside its cut (at least 2
   * frames); the sync keeps it as edited (D-14) and moves its D-18 hold to the new end. One undo step.
   */
  trimMove(clipId: string, edge: 'start' | 'end', frame: number, label = 'Trim camera move'): DirectorFailure | null {
    return this.applyStaged(label, (doc) => trimMoveClip(doc, clipId, edge, frame))
  }

  private beginApply(name: string): DocSnapshotState | DirectorFailure {
    if (this.session.history.interactionActive) {
      throw new Error(`DirectorWorkspace.${name} during an interaction: call endDrag() first`)
    }
    if (this.session.writeLocked) return this.fail({ code: 'write-locked', message: 'the project is read-only' })
    const before = snapshotDocState(this.session.docModel)
    if (!before) return this.fail({ code: 'no-document', message: 'no document is loaded' })
    return before
  }

  /** apply / applyStaged: tracked-id bookkeeping and one DocSnapshotCommand, or the core's refusal. */
  private commit(label: string, before: DocSnapshotState, result: EditResult, mergeKey?: string): DirectorFailure | null {
    if (!result.ok) {
      return this.fail(result.details === undefined
        ? { code: result.code, message: result.message }
        : { code: result.code, message: result.message, details: result.details })
    }
    const pre = trackedIds(before.doc)
    const post = trackedIds(result.document)
    for (const id of pre) if (!post.has(id)) this.directorRemoved.add(id)
    for (const id of post) {
      if (pre.has(id)) continue
      // created (or recreated) by the Director: a later Studio delete of it must count as one
      this.baseline.add(id)
      this.directorRemoved.delete(id)
    }
    const after = { doc: result.document, userKeys: before.userKeys, fcurves: before.fcurves }
    this.session.history.execute(new DocSnapshotCommand(label, this.session.docModel, before, after, mergeKey))
    this.lastWarnings = result.warnings
    this.lastSkipped = result.skipped ?? []
    this.lastFailure = null
    return null
  }

  private fail(failure: DirectorFailure): DirectorFailure {
    this.lastFailure = failure
    return failure
  }

  /** Start a drag (agent reloads wait while it runs); false when write-locked or no document is loaded. */
  beginDrag(): boolean {
    if (this.session.writeLocked || !this.doc) return false
    this.session.history.beginInteraction()
    return true
  }

  /** End a drag without a command; the drop commits through apply() afterwards. */
  endDrag(): void {
    this.session.history.endInteraction()
  }

  deletedRefs(): DeletedRef[] {
    const doc = this.doc
    const local = doc ? localDeletedRefs(this.baseline, doc, this.directorRemoved) : []
    return mergeDeletedRefs(this.serverDeleted, local)
  }

  setServerDeleted(refs: DeletedRef[]): void {
    this.serverDeleted = mergeDeletedRefs(refs, [])
  }

  rebaseline(): void {
    const doc = this.doc
    this.baseline = doc ? trackedIds(doc) : new Set()
    this.directorRemoved = new Set()
  }

  /**
   * Store tombstones from `director show` (05-09 DirectorHost), then a new local baseline when the document is
   * still the saved one (a newer local delete stays tracked until a save reports it). Drafts have no host; a
   * failed call keeps the current tombstones; nothing is applied while a drag runs.
   */
  async refreshServerState(): Promise<void> {
    const host = directorHostOf(this.session.adapter)
    if (!host || this.session.history.interactionActive) return
    const revision = this.session.docModel.revision
    let deleted: DeletedRef[]
    try {
      const show = await host.directorShow(this.session.editor.draftId)
      deleted = Array.isArray(show?.deleted) ? show.deleted : []
    } catch {
      return
    }
    if (this.session.history.interactionActive) return
    this.setServerDeleted(deleted)
    if (this.session.docModel.revision === revision && !this.session.dirty) this.rebaseline()
  }

  /** The cut's move status as `director show` reports it, plus camera-locked and the last compile warning. */
  cutMoveStatus(cutId: string): DirectorMoveState {
    const doc = this.doc
    const cut = cutClips(doc).find((c) => c.id === cutId) as DirectorCut | undefined
    if (!doc || !cut) return { status: 'none', warning: null }
    const hit = this.lastWarnings.find((w) => isObj(w) && w.cutId === cutId && typeof w.message === 'string')
    const warning = hit ? String((hit as { message: string }).message) : null
    const moving = (cut.director?.shot?.move ?? 'static') !== 'static'
    if (moving && doc.content.nodes.find((n) => n?.id === cut.cameraNodeId)?.locked === true) {
      return { status: 'camera-locked', warning }
    }
    const key = [this.session.docModel.revision, this.session.docModel.fcurves, this.serverDeleted, this.lastWarnings]
    if (!this.moveSummaries || this.moveSummaries.key.some((k, i) => k !== key[i])) {
      const fcurves = this.session.docModel.fcurves?.encode() ?? null
      this.moveSummaries = { key, value: cutMoveSummaries(doc, fcurves, { deleted: this.deletedRefs() }) }
    }
    return { status: this.moveSummaries.value.find((s) => s.cutId === cutId)?.status ?? 'none', warning }
  }

  select(sel: DirectorSelection): void {
    this.selection = sel
    // Round 1 (D-14, D-15): a cut's size / move and a waypoint's Wait sit at the top of the right panel, so picking
    // one must show the panel even when the user had collapsed it. Lines and clearing leave the panel as it is.
    if (sel?.kind === 'cut' || sel?.kind === 'waypoint') this.session.editor.openInspector()
  }

  /** Free ends the program preview; Cut while idle previews the shot at the playhead (while playing: next tick). */
  setView(v: DirectorView): void {
    this.view = v
    if (!this.active) return
    if (v === 'free') {
      this.playback.endProgram()
      if (!this.programPlaying) this.session.setFrame(this.playhead)
    } else if (!this.programPlaying) {
      this.playback.previewAt(this.playhead)
    }
  }

  /** Add-path mode for `character` (node id); paths are edited in Free view. */
  startAddPath(character: string): void {
    this.pathMode = { kind: 'add', character }
    if (this.view !== 'free') this.setView('free')
  }

  finishAddPath(): void {
    this.pathMode = null
  }

  /** Add mode: append (x, z) at walking speed to the character's path (a new path when it has none). */
  addPathPoint(x: number, z: number, label = 'Add waypoint'): DirectorFailure | null {
    const mode = this.pathMode
    if (!mode) return this.fail({ code: 'no-path-mode', message: 'add-path mode is off' })
    const doc = this.doc
    if (!doc) return this.fail({ code: 'no-document', message: 'no document is loaded' })
    const clip = (doc.content.timeline.animation.waypointPathClips ?? []).find((c) => c?.target?.nodeId === mode.character)
    return this.apply(label, [appendWaypoint(clip ?? null, mode.character, x, z)])
  }

  setLinesVisible(on: boolean): void {
    this.linesVisible = on
  }

  /** Seek the playhead and the scene frame; Cut view also previews the shot there. Stops the live-cut clock. */
  seek(frame: number): void {
    this.playback.stopProgramClock()
    this.playhead = this.clampFrame(frame)
    this.session.setFrame(this.playhead)
    if (this.active && this.view === 'cut') this.playback.previewAt(this.playhead)
  }

  /** Play the cut list (or the scene when there are no cuts); playing: pause. See directorPlayback.ts. */
  togglePlay(): void {
    if (this.playing) this.pause()
    else this.playback.play()
  }

  /** Stop either clock; the scene frame goes to the playhead and Cut view keeps showing the shot there. */
  pause(): void {
    this.playback.pause()
  }

  /** One tick of the playback clock (session.playback.subscribe); only the Director's own playback acts on it. */
  handleTick(snapshot: FilmPlaybackSnapshot): void {
    this.playback.handleTick(snapshot)
  }

  dispose(): void {
    this.playback.dispose()
    for (const d of this.disposers.splice(0)) d()
    this.pathGuide?.dispose()
    this.pathGuide = null
  }

  clampFrame(frame: number): number {
    const tl = this.doc?.content.timeline
    const start = tl?.frameStart ?? 0
    const end = tl?.frameEnd ?? start
    const f = Number.isFinite(frame) ? Math.round(frame) : start
    return Math.min(end, Math.max(start, f))
  }

  private syncPathGuide(): void {
    if (!this.active) {
      this.pathGuide?.dispose()
      this.pathGuide = null
      return
    }
    if (!this.pathGuide) {
      const host = pathGuideHostOf(this.session.engine)
      if (!host) return
      this.pathGuide = new DirectorPathGuide(host)
    }
    this.pathGuide.update(this.pathViews, { selectedNodeId: this.pathFocusNodeId, visible: this.view === 'free' })
  }
}
