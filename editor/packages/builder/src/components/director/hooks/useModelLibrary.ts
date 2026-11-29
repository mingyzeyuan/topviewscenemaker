// Topview Director 10-05 (LIB-02, LIB-03; D-03, D-07): the Models panel state, through the host's CLI routes.
//   refresh()          -> `library list` (LIBRARY_FOLDER_UNSET is kept as the list error, the panel says so)
//   importModel(input) -> `library import` (library or This project), then re-list
//   update(id, patch)  -> `library update` (rename / re-categorise), then re-list
//   remove(id)         -> session.save first (Pitfall 7: the in-use scan reads the saved document), then
//                         `library delete`; LIBRARY_MODEL_IN_USE comes back with the project names
//   place(name, key)   -> session.addPropFromLibrary: one undo step at the origin, like the upstream Props tab
// Drafts have no library host: `enabled` is false and the button renders nothing.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDirector } from '../../../bridge/DirectorContext'
import { directorLibraryOf } from '../../../host/directorHost'
import type {
  DirectorLibraryImportInput,
  DirectorLibraryImportResult,
  DirectorLibraryList,
  DirectorLibraryModel,
} from '../../../host/directorHost'

export interface LibraryFailure {
  code: string
  detail: string
  /** ASSET_IMPORT_INVALID details.reason */
  reason?: string
  /** LIBRARY_MODEL_IN_USE: the names of the projects that use the model */
  projects?: string[]
}

export type LibraryResult<T> = { ok: true; value: T } | { ok: false; failure: LibraryFailure }

function failureOf(error: unknown): LibraryFailure {
  const coded = error as { code?: unknown; message?: unknown; details?: unknown }
  const code = typeof coded.code === 'string' ? coded.code : 'FAILED'
  const failure: LibraryFailure = { code, detail: String(coded.message ?? error) }
  const details = coded.details as { reason?: unknown; projects?: unknown } | undefined
  if (details && typeof details.reason === 'string') failure.reason = details.reason
  if (details && Array.isArray(details.projects)) {
    failure.projects = details.projects.map((p: { name?: unknown; root?: unknown }) => String(p?.name || p?.root || '?'))
  }
  return failure
}

export function useModelLibrary() {
  const { adapter, session, useStore } = useDirector()
  const host = directorLibraryOf(adapter)
  const writeLocked = useStore((s) => s.writeLocked)
  const exporting = useStore((s) => s.exporting)
  const workspaceMode = useStore((s) => s.workspaceMode)
  const [list, setList] = useState<DirectorLibraryList | null>(null)
  const [listError, setListError] = useState<LibraryFailure | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  useEffect(() => () => {
    mounted.current = false
  }, [])

  const refresh = useCallback(async () => {
    if (!host) return
    setLoading(true)
    try {
      const next = await host.libraryList()
      if (!mounted.current) return
      setList(next)
      setListError(null)
    } catch (error) {
      if (mounted.current) setListError(failureOf(error))
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [host])

  async function write<T>(run: () => Promise<T>): Promise<LibraryResult<T>> {
    if (!host) return { ok: false, failure: { code: 'NO_HOST', detail: 'no library host' } }
    setBusy(true)
    try {
      const value = await run()
      void refresh()
      return { ok: true, value }
    } catch (error) {
      return { ok: false, failure: failureOf(error) }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const importModel = (input: DirectorLibraryImportInput) =>
    write<DirectorLibraryImportResult>(() => host!.libraryImport(session.draftId, input))

  const update = (id: string, patch: { name?: string; category?: string }) => write(() => host!.libraryUpdate(id, patch))

  const remove = (id: string) =>
    write(async () => {
      const saveError = await session.save({ captureCover: false })
      if (saveError) throw new Error(saveError)
      return host!.libraryDelete(id)
    })

  /** Place a model at the origin (one undo step); null on success, else the session's reason. */
  const place = (name: string, key: string): Promise<string | null> => session.addPropFromLibrary(name, key)

  const placeModel = (model: Pick<DirectorLibraryModel, 'name' | 'key'>) => place(model.name, model.key)

  return {
    enabled: host !== null && workspaceMode !== 'film',
    list,
    listError,
    loading,
    busy,
    /** writes and placement are off while the scene is write-locked or an export runs */
    disabled: writeLocked || exporting || busy,
    refresh,
    importModel,
    update,
    remove,
    place,
    placeModel,
  }
}

export type ModelLibraryApi = ReturnType<typeof useModelLibrary>
