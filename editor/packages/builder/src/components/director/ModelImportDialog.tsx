// Topview Director 10-05 (LIB-02; D-03, D-04, D-05, D-09): the small import dialog of the Models panel. Name (default:
// the file name without its extension), category (free text; suggestions = the categories already used plus the five
// built-in ones, stored as typed), size (longest side in metres, empty = 1.0) and destination Library (default) or
// This project. Before the upload the cover is rendered in the browser (renderModelCover, through the bridge); a
// failure sends none and the CLI renders one. `onImported` lets the caller decide whether to place (D-11).
// DOM hooks: data-model-import-dialog, data-model-import-confirm, data-model-import-error.
import { useEffect, useId, useState } from 'react'
import { useT } from '../../locale'
import { renderModelCover } from '../../bridge/modelCover'
import type { DirectorLibraryImportResult } from '../../host/directorHost'
import { Modal } from '../common/Modal'
import type { LibraryFailure, ModelLibraryApi } from './hooks/useModelLibrary'

/** The route's upload cap (MAX_MODEL_BYTES); checked here too so a huge file is not sent at all. */
const MAX_MODEL_BYTES = 256 * 1024 * 1024
const SUGGESTED = ['furniture', 'vehicles', 'setPieces', 'plants', 'smallProps'] as const

export type ImportTarget = 'library' | 'project'

export function modelFileOk(name: string): boolean {
  return /\.(glb|gltf)$/i.test(name)
}

function stemOf(name: string): string {
  return name.replace(/\.(glb|gltf)$/i, '').trim().slice(0, 100)
}

async function browserCover(file: File): Promise<Blob | null> {
  const url = URL.createObjectURL(file)
  try {
    return (await renderModelCover(url)).blob
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function ModelImportDialog({
  file,
  api,
  onClose,
  onImported,
}: {
  file: File
  api: ModelLibraryApi
  onClose: () => void
  onImported: (result: DirectorLibraryImportResult, target: ImportTarget) => void
}) {
  const t = useT()
  const listId = useId()
  const [name, setName] = useState(() => stemOf(file.name))
  const [category, setCategory] = useState('')
  const [size, setSize] = useState('')
  const [target, setTarget] = useState<ImportTarget>('library')
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<LibraryFailure | null>(null)
  const { list, refresh } = api
  useEffect(() => {
    if (!list) void refresh()
  }, [list, refresh])

  const trimmed = name.trim()
  const nameOk = trimmed.length >= 1 && trimmed.length <= 100 && !/[\x00-\x1f\x7f]/.test(trimmed)
  const sizeValue = size.trim() === '' ? undefined : Number(size)
  const sizeOk = sizeValue === undefined || (Number.isFinite(sizeValue) && sizeValue > 0 && sizeValue <= 1000)
  const suggestions = Array.from(new Set([...Object.keys(list?.categories ?? {}), ...SUGGESTED.map((k) => t(`director.library.suggested.${k}`))]))
  const busy = running || api.busy

  const run = async () => {
    if (!nameOk || !sizeOk || busy) return
    setFailure(null)
    if (file.size > MAX_MODEL_BYTES) {
      setFailure({ code: 'ASSET_TOO_LARGE', detail: '' })
      return
    }
    setRunning(true)
    try {
      const cover = await browserCover(file)
      const result = await api.importModel({ file, cover, name: trimmed, category: category.trim() || undefined, size: sizeValue, target })
      if (result.ok) {
        onImported(result.value, target)
        onClose()
      } else {
        setFailure(result.failure)
      }
    } finally {
      setRunning(false)
    }
  }

  const message = (f: LibraryFailure): string => {
    if (f.code === 'LIBRARY_NAME_INVALID') return t('director.library.nameInvalid')
    if (f.code === 'ASSET_TOO_LARGE') return t('director.library.tooLarge')
    if (f.code === 'LIBRARY_FOLDER_UNSET') return t('director.library.folderUnset')
    if (f.code === 'ASSET_IMPORT_INVALID') return t('director.library.unsupported', { reason: f.reason ?? f.detail })
    return t('director.library.failed', { detail: `${f.code}: ${f.detail}` })
  }

  const footer = (
    <>
      <button type="button" className="t3d-dialog-ghost" disabled={busy} onClick={onClose}>
        {t('director.library.cancel')}
      </button>
      <button type="button" className="t3d-dialog-solid" data-model-import-confirm="" disabled={busy || !nameOk || !sizeOk} onClick={() => void run()}>
        {busy ? t('director.library.importing') : t('director.library.confirmImport')}
      </button>
    </>
  )

  return (
    <Modal title={t('director.library.importTitle')} subtitle={file.name} onClose={onClose} closeDisabled={busy} footer={footer}>
      <div className="t3d-model-import" data-model-import-dialog="">
        <label className="t3d-template-field">
          <span>{t('director.library.name')}</span>
          <input
            className="t3d-template-input"
            data-model-import-name=""
            value={name}
            maxLength={100}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void run()
            }}
          />
        </label>
        {name && !nameOk ? <p className="t3d-template-error">{t('director.library.nameInvalid')}</p> : null}
        <label className="t3d-template-field">
          <span>{t('director.library.category')}</span>
          <input
            className="t3d-template-input"
            data-model-import-category=""
            list={listId}
            value={category}
            maxLength={100}
            disabled={busy}
            onChange={(e) => setCategory(e.target.value)}
          />
          <datalist id={listId}>
            {suggestions.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        <label className="t3d-template-field">
          <span>{t('director.library.size')}</span>
          <input
            className="t3d-template-input"
            data-model-import-size=""
            type="number"
            min={0}
            max={1000}
            step={0.1}
            placeholder="1.0"
            value={size}
            disabled={busy}
            onChange={(e) => setSize(e.target.value)}
          />
          <small className="t3d-model-import-hint">{t('director.library.longestSide')}</small>
        </label>
        {!sizeOk ? <p className="t3d-template-error">{t('director.library.sizeInvalid')}</p> : null}
        <fieldset className="t3d-model-import-target" disabled={busy}>
          <legend>{t('director.library.destination')}</legend>
          <label>
            <input type="radio" name={`${listId}-target`} checked={target === 'library'} onChange={() => setTarget('library')} />
            <span>{t('director.library.toLibrary')}</span>
          </label>
          <label>
            <input
              type="radio"
              name={`${listId}-target`}
              data-model-import-project=""
              checked={target === 'project'}
              onChange={() => setTarget('project')}
            />
            <span>{t('director.library.toProject')}</span>
          </label>
        </fieldset>
        {failure ? (
          <p className="t3d-template-error" role="alert" data-model-import-error={failure.code}>
            {message(failure)}
          </p>
        ) : null}
      </div>
    </Modal>
  )
}
