// Topview Director: what every cut editor row gets from the panel (layout, cut list, snapping, lock state).
import type { DirectorDocument } from '../../contract/types'
import type { DirectorCut } from '../../evaluate/director/cuts'
import type { TimelineLayout } from '../../evaluate/director/studio/layout'
import type { directorWorkspaceOf } from '../../bridge/useDirectorWorkspace'

export type DirectorWorkspaceApi = ReturnType<typeof directorWorkspaceOf>

/** The Director selection as the rows read it (workspace.selection). */
export type DirectorSelectionView = DirectorWorkspaceApi['selection']

export interface TrackCtx {
  doc: DirectorDocument
  workspace: DirectorWorkspaceApi
  layout: TimelineLayout
  bounds: { first: number; last: number }
  /** track element width in px (the name column not included) */
  trackWidth: number
  cuts: DirectorCut[]
  cameraNames: Map<string, string>
  playhead: number
  snap: boolean
  /** write-locked or exporting: seek only, no gestures */
  locked: boolean
}
