// Topview Director 10-05 (LIB-02, LIB-03; D-03, D-10, D-11): the top-bar Models button and its independent floating
// drawer (own React state, never the store's library panel). Shown in Scene and Director modes for CLI projects;
// absent in Film and for drafts (no library host). Escape or an outside click closes the drawer.
// Drops: a window dragover / drop listener takes a file drag ONLY over the 3D view (.t3d-workspace) or the drawer, and
// only for model files (`.glb` / `.gltf` by name on drop; on dragover, where names are hidden, by a model or empty
// MIME type). Everything else is left alone. A viewport drop opens the import dialog and places the model after the
// import (D-11); a drawer drop or the Import button only imports. A This project import is placed at once (it shows
// in the Props tab, not in the drawer, which lists the library).
// DOM hooks: data-model-library-button, data-model-library-drawer.
import { useEffect, useRef, useState } from 'react'
import { useT } from '../../locale'
import type { DirectorLibraryImportResult, DirectorLibraryModel } from '../../host/directorHost'
import { Tooltip } from '../common/Tooltip'
import { useModelLibrary } from './hooks/useModelLibrary'
import { ModelImportDialog, modelFileOk } from './ModelImportDialog'
import type { ImportTarget } from './ModelImportDialog'
import { ModelLibraryPanel } from './ModelLibraryPanel'

type Zone = 'viewport' | 'drawer'

function zoneOf(target: EventTarget | null): Zone | null {
  if (!(target instanceof Element)) return null
  if (target.closest('.t3d-model-library-drawer')) return 'drawer'
  if (target.closest('.t3d-workspace')) return 'viewport'
  return null
}

/** dragover: names are hidden, so accept a file drag whose items look like models (empty or model/gltf MIME type). */
function mayBeModel(data: DataTransfer | null): boolean {
  if (!data || !Array.from(data.types).includes('Files')) return false
  const items = Array.from(data.items ?? []).filter((item) => item.kind === 'file')
  return items.length > 0 && items.some((item) => item.type === '' || /gltf|octet-stream/.test(item.type))
}

function modelOf(data: DataTransfer | null): File | null {
  if (!data || !Array.from(data.types).includes('Files')) return null
  return Array.from(data.files).find((file) => modelFileOk(file.name)) ?? null
}

export function ModelLibraryButton() {
  const t = useT()
  const api = useModelLibrary()
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<{ file: File; placeAfter: boolean } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const { enabled, refresh } = api
  const disabledRef = useRef(api.disabled)
  disabledRef.current = api.disabled

  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  // guarded window drop listener (Pitfall 4: without preventDefault the browser opens the file and Studio is gone)
  useEffect(() => {
    if (!enabled) return
    const onDragOver = (e: DragEvent) => {
      if (!zoneOf(e.target) || !mayBeModel(e.dataTransfer)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = disabledRef.current ? 'none' : 'copy'
    }
    const onDrop = (e: DragEvent) => {
      const zone = zoneOf(e.target)
      if (!zone) return
      const file = modelOf(e.dataTransfer)
      if (!file) return
      e.preventDefault()
      if (disabledRef.current) return
      setNotice(null)
      setPending({ file, placeAfter: zone === 'viewport' })
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [enabled])

  // Escape / outside click close the drawer; not while a dialog of the drawer is open (it renders in a portal)
  useEffect(() => {
    if (!open || pending) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.t3d-modal-overlay')) setOpen(false)
    }
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Element | null
      if (wrapRef.current?.contains(target as Node)) return
      if (target?.closest?.('.t3d-modal-overlay')) return
      setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointer)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointer)
    }
  }, [open, pending])

  if (!enabled) return null

  const place = async (model: Pick<DirectorLibraryModel, 'name' | 'key'>) => {
    setNotice(null)
    const error = await api.placeModel(model)
    if (error) setNotice(t('director.library.placeFailed', { detail: error }))
  }

  const onImported = (result: DirectorLibraryImportResult, target: ImportTarget) => {
    if (pending?.placeAfter || target === 'project') void place(result.model)
  }

  return (
    <span className="t3d-model-library-wrap" ref={wrapRef}>
      <Tooltip label={t('director.library.buttonHint')} variant="description">
        <button
          type="button"
          className="t3d-topbar-export-btn"
          data-model-library-button=""
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span>{t('director.library.button')}</span>
        </button>
      </Tooltip>
      {open ? (
        <div className="t3d-model-library-drawer" data-model-library-drawer="" role="region" aria-label={t('director.library.title')}>
          <div className="t3d-model-library-head">
            <span className="t3d-model-library-title">{t('director.library.title')}</span>
            <button type="button" className="t3d-model-library-close" aria-label={t('director.library.close')} onClick={() => setOpen(false)}>
              ×
            </button>
          </div>
          <ModelLibraryPanel
            api={api}
            notice={notice}
            onPickFile={(file) => setPending({ file, placeAfter: false })}
            onPlace={(model) => void place(model)}
          />
        </div>
      ) : null}
      {pending ? (
        <ModelImportDialog file={pending.file} api={api} onClose={() => setPending(null)} onImported={onImported} />
      ) : null}
    </span>
  )
}
