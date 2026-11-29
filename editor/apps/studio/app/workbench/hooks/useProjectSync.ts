// Topview Director: live reload of agent changes to an open CLI project (D-14, D-15) and the overwritten notice (D-12).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DirectorApi, DirectorDocument } from '@topview/3d-builder'
import type { LocalHostAdapter } from '../../../src/LocalHostAdapter'
import type { OverwrittenItem } from '../../../src/projectSyncTypes'

export const POLL_INTERVAL_MS = 1500

export interface ProjectSync {
  banner: boolean
  overwritten: OverwrittenItem[]
  dismissOverwritten: () => void
  reloadNow: () => Promise<void>
}

/**
 * Polls the project's sceneSequence. Agent changes load as one undo step when the user has no unsaved
 * edits; otherwise a banner lets him save (three-way, his edits win) and then load them.
 */
export function useProjectSync(
  api: DirectorApi | null,
  adapter: LocalHostAdapter,
  documentId: string,
  enabled: boolean,
  reloadLabel: string,
): ProjectSync {
  const [banner, setBanner] = useState(false)
  const [overwritten, setOverwritten] = useState<OverwrittenItem[]>([])
  const busy = useRef(false)

  const applyFromDisk = useCallback(async () => {
    if (!api) return
    const state = await adapter.fetchProjectState(documentId)
    // applyHostDocument refuses (false) on unsaved edits, drag, pending keyframe, saving or hydrating.
    const ok = await api.session.applyHostDocument(state.document as DirectorDocument, state.fcurves, reloadLabel)
    if (ok) {
      adapter.acceptProjectState(state)
      setBanner(false)
    } else {
      setBanner(true)
    }
  }, [api, adapter, documentId, reloadLabel])

  useEffect(() => {
    if (!enabled || !api) return
    const tick = async () => {
      if (busy.current) return
      const base = adapter.projectBase
      const session = api.session
      if (base === null || session.saveState === 'saving' || session.hydrating) return
      busy.current = true
      try {
        const rev = await adapter.fetchProjectRevision(documentId)
        if (rev === null) return
        const changed = rev.sceneSequence !== base.sceneSequence || adapter.reloadPending
        if (!changed) {
          setBanner(false)
        } else if (session.dirty || session.interactionActive) {
          setBanner(true)
        } else {
          await applyFromDisk()
        }
      } catch (error) {
        console.warn('[project-sync] poll failed, retrying', error)
      } finally {
        busy.current = false
      }
    }
    const timer = setInterval(() => { void tick() }, POLL_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [api, adapter, documentId, enabled, applyFromDisk])

  useEffect(() => {
    if (!enabled) return
    return adapter.onOverwritten((items) => setOverwritten(items))
  }, [adapter, enabled])

  const dismissOverwritten = useCallback(() => setOverwritten([]), [])

  const reloadNow = useCallback(async () => {
    if (!api) return
    busy.current = true
    try {
      const err = await api.session.save({ captureCover: false })
      // On error Studio already shows the save error; keep the banner.
      if (err) return
      // After a merged save reloadPending is set, so the agent's changes always load here.
      await applyFromDisk()
    } catch (error) {
      console.warn('[project-sync] reload failed', error)
    } finally {
      busy.current = false
    }
  }, [api, applyFromDisk])

  return { banner: enabled && api !== null && banner, overwritten, dismissOverwritten, reloadNow }
}
