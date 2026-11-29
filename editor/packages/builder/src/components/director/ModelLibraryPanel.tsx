// Topview Director 10-05 (LIB-02, LIB-03; D-03, D-07): the Models drawer content. Search, category chips, a cover grid
// (name + category); a card click places the model (one undo step at the origin), the card menu offers Rename,
// Category and Delete (confirm; a refused delete lists the projects that use the model). The Import model button
// opens the file picker; the drawer body is a drop zone (the window listener in ModelLibraryButton routes the drop).
// DOM hooks: data-model-library-drawer, data-model-card=<id>, data-model-card-menu, data-model-import,
// data-model-delete-confirm, data-model-library-error.
import { useMemo, useRef, useState } from 'react'
import { useT } from '../../locale'
import type { DirectorLibraryModel } from '../../host/directorHost'
import { Modal } from '../common/Modal'
import type { LibraryFailure, ModelLibraryApi } from './hooks/useModelLibrary'

type Edit = { kind: 'rename' | 'category' | 'delete'; model: DirectorLibraryModel }

export function ModelLibraryPanel({
  api,
  notice,
  onPickFile,
  onPlace,
}: {
  api: ModelLibraryApi
  notice: string | null
  onPickFile: (file: File) => void
  onPlace: (model: DirectorLibraryModel) => void
}) {
  const t = useT()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const models = api.list?.models ?? []
  const categories = Object.keys(api.list?.categories ?? {})
  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase()
    return models.filter(
      (m) =>
        (category === null || (m.category ?? '') === category)
        && (!q || m.name.toLocaleLowerCase().includes(q) || (m.category ?? '').toLocaleLowerCase().includes(q)),
    )
  }, [models, query, category])

  const listMessage = (f: LibraryFailure) =>
    f.code === 'LIBRARY_FOLDER_UNSET' ? t('director.library.folderUnset') : t('director.library.listFailed', { detail: f.detail })

  return (
    <div className="t3d-model-library-body">
      <div className="t3d-model-library-tools">
        <input
          className="t3d-template-input t3d-model-library-search"
          data-model-library-search=""
          placeholder={t('director.library.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="button"
          className="t3d-dialog-solid t3d-model-library-import"
          data-model-import=""
          disabled={api.disabled}
          onClick={() => inputRef.current?.click()}
        >
          {t('director.library.import')}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".glb,.gltf"
          hidden
          data-model-import-input=""
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) onPickFile(file)
          }}
        />
      </div>
      {categories.length ? (
        <div className="t3d-model-library-chips">
          <button type="button" className="t3d-model-library-chip" aria-pressed={category === null} onClick={() => setCategory(null)}>
            {t('director.library.all')}
          </button>
          {categories.map((c) => (
            <button key={c} type="button" className="t3d-model-library-chip" aria-pressed={category === c} onClick={() => setCategory(c)}>
              {c}
            </button>
          ))}
        </div>
      ) : null}
      {notice ? (
        <p className="t3d-template-error" role="alert" data-model-library-error="">
          {notice}
        </p>
      ) : null}
      {api.listError ? <p className="t3d-template-error">{listMessage(api.listError)}</p> : null}
      {!api.list && api.loading ? <p className="t3d-template-note">{t('director.library.loading')}</p> : null}
      {api.list && !models.length ? <p className="t3d-template-note">{t('director.library.empty')}</p> : null}
      <div className="t3d-model-library-grid">
        {shown.map((model) => (
          <div key={model.id} className="t3d-model-library-card" data-model-card={model.id}>
            <button
              type="button"
              className="t3d-model-library-place"
              disabled={api.disabled}
              title={model.name}
              onClick={() => onPlace(model)}
            >
              {model.coverUrl ? (
                <img src={model.coverUrl} alt="" draggable={false} />
              ) : (
                <span className="t3d-model-library-nocover">{t('director.library.noCover')}</span>
              )}
              <span className="t3d-model-library-name">{model.name}</span>
              {model.category ? <span className="t3d-model-library-cat">{model.category}</span> : null}
            </button>
            <button
              type="button"
              className="t3d-model-library-more"
              aria-label={t('director.library.menu')}
              aria-expanded={menu === model.id}
              data-model-card-menu=""
              disabled={api.disabled}
              onClick={() => setMenu(menu === model.id ? null : model.id)}
            >
              ⋯
            </button>
            {menu === model.id ? (
              <div className="t3d-model-library-menu" role="menu">
                {(['rename', 'category', 'delete'] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    role="menuitem"
                    data-model-menu={kind}
                    onClick={() => {
                      setMenu(null)
                      setEdit({ kind, model })
                    }}
                  >
                    {t(kind === 'rename' ? 'director.library.rename' : kind === 'category' ? 'director.library.editCategory' : 'director.library.delete')}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <p className="t3d-model-library-drop">{t('director.library.dropHint')}</p>
      {edit ? <EditDialog api={api} edit={edit} onClose={() => setEdit(null)} /> : null}
    </div>
  )
}

function EditDialog({ api, edit, onClose }: { api: ModelLibraryApi; edit: Edit; onClose: () => void }) {
  const t = useT()
  const { model, kind } = edit
  const [value, setValue] = useState(kind === 'rename' ? model.name : (model.category ?? ''))
  const [failure, setFailure] = useState<LibraryFailure | null>(null)
  const trimmed = value.trim()
  const valid = kind === 'delete' || (trimmed.length >= 1 && trimmed.length <= 100 && !/[\x00-\x1f\x7f]/.test(trimmed))

  const run = async () => {
    if (!valid || api.busy) return
    setFailure(null)
    const result =
      kind === 'delete'
        ? await api.remove(model.id)
        : await api.update(model.id, kind === 'rename' ? { name: trimmed } : { category: trimmed })
    if (result.ok) onClose()
    else setFailure(result.failure)
  }

  const message = (f: LibraryFailure) => {
    if (f.code === 'LIBRARY_MODEL_IN_USE') return t('director.library.inUse', { projects: (f.projects ?? []).join(', ') })
    if (f.code === 'LIBRARY_NAME_INVALID') return t('director.library.nameInvalid')
    return t('director.library.failed', { detail: `${f.code}: ${f.detail}` })
  }

  const title =
    kind === 'rename' ? t('director.library.rename') : kind === 'category' ? t('director.library.editCategory') : t('director.library.deleteTitle')
  const footer = (
    <>
      <button type="button" className="t3d-dialog-ghost" disabled={api.busy} onClick={onClose}>
        {t('director.library.cancel')}
      </button>
      <button
        type="button"
        className="t3d-dialog-solid"
        data-model-delete-confirm={kind === 'delete' ? '' : undefined}
        data-model-edit-confirm={kind === 'delete' ? undefined : kind}
        disabled={api.busy || !valid}
        onClick={() => void run()}
      >
        {kind === 'delete' ? t('director.library.delete') : t('director.library.save')}
      </button>
    </>
  )

  return (
    <Modal title={title} subtitle={model.name} onClose={onClose} closeDisabled={api.busy} footer={footer}>
      <div className="t3d-model-import">
        {kind === 'delete' ? (
          <p className="t3d-template-note">{t('director.library.deleteConfirm', { name: model.name })}</p>
        ) : (
          <input
            className="t3d-template-input"
            data-model-edit-input=""
            value={value}
            maxLength={100}
            disabled={api.busy}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void run()
            }}
          />
        )}
        {failure ? (
          <p className="t3d-template-error" role="alert" data-model-edit-error={failure.code}>
            {message(failure)}
          </p>
        ) : null}
      </div>
    </Modal>
  )
}
