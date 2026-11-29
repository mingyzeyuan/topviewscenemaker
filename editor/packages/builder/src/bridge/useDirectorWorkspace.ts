// Topview Director: components' access to the Director workspace (components may not import sync/). One workspace
// per session, created on first use and kept in a WeakMap, so bridge/DirectorContext.tsx stays upstream-clean.
// 05-26 (D-16): useIsDirectorProject tells the mode switch to hide Film for director projects.
// 05.1-01 (D-03): useBulkLock backs the Object panel's Lock all props / Unlock all (one undo step each).
// 05.1-03 (D-06): useProxyView backs the viewport capsule-view toggle (one DirectorProxyView per session, in memory).
import { autorun, reaction } from 'mobx'
import { useCallback, useRef, useSyncExternalStore } from 'react'
import { lockTargetIds } from '../evaluate/director/studio/lock'
import { setNodesLocked } from '../sync/directorLock'
import { DirectorProxyView } from '../sync/directorProxyView'
import { DirectorWorkspace, isDirectorDocument } from '../sync/directorWorkspace'
import type { StudioSession } from '../sync/StudioSession'
import { useDirector } from './DirectorContext'

const workspaces = new WeakMap<StudioSession, DirectorWorkspace>()

export function directorWorkspaceOf(session: StudioSession): DirectorWorkspace {
  let workspace = workspaces.get(session)
  if (!workspace) {
    workspace = new DirectorWorkspace(session)
    workspaces.set(session, workspace)
  }
  return workspace
}

export function useDirectorWorkspace(): DirectorWorkspace {
  return directorWorkspaceOf(useDirector().session)
}

/** Re-renders when `select(workspace)` changes (Object.is), the autorun pattern of createStoreHook.ts. */
export function useDirectorState<T>(select: (w: DirectorWorkspace) => T): T {
  const workspace = useDirectorWorkspace()
  const selectRef = useRef(select)
  selectRef.current = select
  const cacheRef = useRef<T>(select(workspace))

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      autorun(() => {
        const next = selectRef.current(workspace)
        if (!Object.is(cacheRef.current, next)) {
          cacheRef.current = next
          onStoreChange()
        }
      }),
    [workspace],
  )

  const getSnapshot = () => {
    const next = selectRef.current(workspace)
    if (!Object.is(cacheRef.current, next)) cacheRef.current = next
    return cacheRef.current
  }

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/** True for a director project (isDirectorDocument on the live document); re-renders when that changes. */
export function useIsDirectorProject(): boolean {
  const { useStore } = useDirector()
  return useStore((s) => isDirectorDocument(s.doc))
}

/** D-03: Lock all props (props and primitives) and Unlock all (every node), each one undo step. */
export function useBulkLock(): { lockAllProps(label: string): string | null; unlockAll(label: string): string | null } {
  const { session } = useDirector()
  const nodes = () => session.docModel.snapshot?.content.nodes ?? []
  return {
    lockAllProps: (label) => setNodesLocked(session, lockTargetIds(nodes(), 'props', true), true, label),
    unlockAll: (label) => setNodesLocked(session, lockTargetIds(nodes(), 'all', false), false, label),
  }
}

const proxyViews = new WeakMap<StudioSession, DirectorProxyView>()

export function proxyViewOf(session: StudioSession): DirectorProxyView {
  let view = proxyViews.get(session)
  if (!view) {
    view = new DirectorProxyView(session)
    proxyViews.set(session, view)
  }
  return view
}

/** D-06: the capsule view of this session (off at every open, never saved); re-renders when it turns on or off. */
export function useProxyView(): { on: boolean; toggle(): void } {
  const view = proxyViewOf(useDirector().session)
  const subscribe = useCallback((onChange: () => void) => reaction(() => view.on, onChange), [view])
  const getSnapshot = () => view.on
  const on = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return { on, toggle: () => view.setOn(!view.on) }
}

/** 09-04 (D-05, D-13): the template thumbnail for components (components may not import sync/). */
export { captureTemplateThumb, templateThumbCamera } from '../sync/templateThumb'
