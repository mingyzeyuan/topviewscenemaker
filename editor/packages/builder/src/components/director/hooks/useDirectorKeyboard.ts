// Topview Director: Director shortcuts. One capture-phase keydown listener on the app root, live only while the
// Director is active and focus is not in a text field; handled keys never reach the upstream handlers
// (useScopedKeyboard on the root, viewport fly / pan on window). Later plans add keys in handleDirectorKey.
// 05-10 cut editor keys: B split at the playhead; Delete / Backspace delete the selected cut; Shift+Left / Right
// previous / next cut boundary; Left / Right one frame; Home / End start / end of the cut list. A cut-list key with
// no cut list falls through; Ctrl / Cmd / Alt combinations other than Alt+V are never taken.
// 05-11: C toggles the Cut / Free view; Alt+V plays the live cut list (DirectorWorkspace.togglePlay).
// 05-14 paths: Delete / Backspace remove the selected waypoint (before the cut rule; the last one clears the path);
// Escape leaves add-path mode, then clears the selection; Enter finishes add-path mode.
// 05-16 lines: Delete / Backspace remove the selected action / dialogue line (order: waypoint, line, cut).
// 05-21 (D-19): keys whose target is <body> (focus fell out of the editor) are routed here too, see isBodyKey.
import { useEffect } from 'react'
import { isAppKeyboardOwner } from '../../../bridge/DirectorContext'
import type { directorWorkspaceOf } from '../../../bridge/useDirectorWorkspace'
import { useT } from '../../../locale'
import type { TranslateFn } from '../../../locale'
import { removeCut, splitAt } from '../../../evaluate/director/studio/cutEdits'
import { removeLine } from '../../../evaluate/director/studio/lineEdits'
import { deleteWaypoint } from '../../../evaluate/director/studio/pathEdits'
import { boundaryFrames, boundsOf, cutsOf } from '../utils'

type Workspace = ReturnType<typeof directorWorkspaceOf>
export type DirectorKeyTarget = Pick<Workspace, 'selection' | 'togglePlay' | 'select'>
  & Partial<Pick<Workspace, 'seek' | 'playhead' | 'apply' | 'document' | 'view' | 'setView' | 'pathMode' | 'finishAddPath'>>

type KeyInput = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>

/** Runs the Director action for `e`; true when the key was handled (the caller then swallows the event). */
export function handleDirectorKey(workspace: DirectorKeyTarget, e: KeyInput, t: TranslateFn = (k) => k): boolean {
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyV') {
    workspace.togglePlay()
    return true
  }
  if ((e.key === 'Escape' || e.key === 'Enter') && !e.altKey && !e.ctrlKey && !e.metaKey && workspace.pathMode) {
    workspace.finishAddPath?.()
    return true
  }
  // Escape only clears a Director selection; otherwise upstream Escape layers (pilot, follow, pickers) still run.
  if (e.key === 'Escape' && workspace.selection) {
    workspace.select(null)
    return true
  }
  if (e.altKey || e.ctrlKey || e.metaKey) return false
  if (!e.shiftKey && e.code === 'KeyC' && workspace.setView) {
    workspace.setView(workspace.view === 'free' ? 'cut' : 'free')
    return true
  }
  // bound calls: the workspace is a class instance (destructured methods would lose `this`)
  if (!workspace.seek || !workspace.apply) return false
  const seek = (frame: number) => workspace.seek!(frame)
  const apply = (label: string, edits: unknown[]) => workspace.apply!(label, edits)
  const doc = workspace.document ?? null
  if (!doc) return false
  const cuts = cutsOf(doc)
  const playhead = workspace.playhead ?? 0
  if (!e.shiftKey && e.code === 'KeyB') {
    if (cuts.length === 0) return false
    const edits = splitAt(cuts, playhead)
    if (edits.length > 0) apply(t('director.gesture.split'), edits)
    return true
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && e.code !== 'NumpadDecimal') {
    const sel = workspace.selection
    if (sel?.kind === 'waypoint') {
      const clip = doc.content.timeline.animation.waypointPathClips?.find((c) => c.id === sel.clipId)
      if (!clip || !clip.waypoints.some((w) => w.id === sel.waypointId)) return false
      if (!apply(t('director.path.undo.delete'), [deleteWaypoint(clip, sel.waypointId)])) workspace.select(null)
      return true
    }
    if (sel?.kind === 'line') {
      if (!doc.content.timeline.animation.scriptClips?.some((c) => c.id === sel.id)) return false
      if (!apply(t('director.line.undo.delete'), [removeLine(sel.id)])) workspace.select(null)
      return true
    }
    if (sel?.kind !== 'cut' || !cuts.some((c) => c.id === sel.id)) return false
    if (!apply(t('director.gesture.delete'), removeCut(sel.id))) workspace.select(null)
    return true
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const dir = e.key === 'ArrowLeft' ? -1 : 1
    if (!e.shiftKey) {
      seek(playhead + dir)
      return true
    }
    const frames = boundaryFrames(cuts)
    if (frames.length === 0) return false
    const next = dir > 0 ? frames.find((f) => f > playhead) : [...frames].reverse().find((f) => f < playhead)
    if (next !== undefined) seek(next)
    return true
  }
  if (!e.shiftKey && (e.key === 'Home' || e.key === 'End')) {
    const bounds = boundsOf(doc)
    const first = cuts[0]?.sourceFrameStart ?? bounds.first
    const last = cuts[cuts.length - 1]?.sourceFrameEnd ?? bounds.last
    seek(e.key === 'Home' ? first : last)
    return true
  }
  return false
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) {
    return true
  }
  return target.isContentEditable
}

/**
 * 05-21 (D-19): true when a keydown went to <body>. That happens right after a click in the editor when the focused
 * element goes away (a Dropdown option or menu item unmounts) or is blurred (a number field commits on Enter); the
 * root listeners never see such a key, so Ctrl+Z did nothing (and the browser undid the field's text instead). The
 * document listeners route these keys to the keyboard owner; keys aimed at anything else keep their target.
 */
export function isBodyKey(target: EventTarget | null, doc: Document): boolean {
  return !!doc.body && target === doc.body
}

function isInStudioDialog(target: EventTarget | null, root: HTMLElement): boolean {
  if (!(target instanceof HTMLElement)) return false
  const dialog = target.closest('[role="dialog"]')
  return !!dialog && dialog !== root && root.contains(dialog)
}

export function useDirectorKeyboard(root: HTMLElement | null, workspace: Workspace): void {
  const t = useT()
  useEffect(() => {
    if (!root) return
    const onKey = (e: KeyboardEvent) => {
      if (!workspace.active || !isAppKeyboardOwner(root)) return
      if (isTypingTarget(e.target) || isInStudioDialog(e.target, root)) return
      if (!handleDirectorKey(workspace, e, t)) return
      e.preventDefault()
      e.stopPropagation()
    }
    // capture on document: runs before the upstream document listener (useScopedKeyboard), like the root capture
    const doc = root.ownerDocument
    const onBodyKey = (e: KeyboardEvent) => {
      if (isBodyKey(e.target, doc)) onKey(e)
    }
    root.addEventListener('keydown', onKey, true)
    doc.addEventListener('keydown', onBodyKey, true)
    return () => {
      root.removeEventListener('keydown', onKey, true)
      doc.removeEventListener('keydown', onBodyKey, true)
    }
  }, [root, workspace, t])
}
