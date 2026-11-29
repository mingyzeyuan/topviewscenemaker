'use client'

// Topview Director 09-06: New project, the workbench header button that replaces New draft. Name a scene and the CLI
// creates an empty project in the projects folder (`project init <name>`), then it opens. CLI projects get Save as
// template / Insert template; drafts do not. PROJECT_EXISTS / an invalid name / no projects folder show inline.
import { useCallback, useEffect, useId, useState } from 'react'
import { useStudioT } from '../../../src/locale'
import { newProject } from '../templatesClient'
import { PlusIcon } from './icons'
import { templateFailure } from './NewFromTemplateDialog'

interface DialogProps {
  onClose: () => void
  onCreated: (projectId: string) => void | Promise<void>
}

export function NewProjectDialog({ onClose, onCreated }: DialogProps) {
  const t = useStudioT()
  const titleId = useId()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = useCallback(() => {
    if (!busy) onClose()
  }, [busy, onClose])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  const create = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const projectId = await newProject(name.trim())
      await onCreated(projectId)
    } catch (e) {
      setError(templateFailure(e, t))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="wb-overlay" onClick={close} role="presentation">
      <div
        className="wb-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-new-project-dialog=""
        onClick={(event) => event.stopPropagation()}
      >
        <div className="wb-dialog-head">
          <h2 id={titleId}>{t('新建项目')}</h2>
          <button type="button" className="wb-icon-btn" onClick={close} disabled={busy} aria-label={t('关闭')}>
            ×
          </button>
        </div>
        <form
          className="wb-dialog-body"
          onSubmit={(event) => {
            event.preventDefault()
            void create()
          }}
        >
          <p className="wb-hint">{t('在项目文件夹中新建一个空白场景')}</p>
          <label className="wb-field">{t('项目名称')}<input
              value={name}
              autoFocus
              spellCheck={false}
              disabled={busy}
              onChange={(e) => {
                setName(e.target.value)
                setError(null)
              }}
            />
          </label>
          {error ? <p className="wb-error">{error}</p> : null}
        </form>
        <div className="wb-dialog-foot">
          <button type="button" className="wb-ghost" onClick={close} disabled={busy}>{t('取消')}</button>
          <button type="button" className="wb-cta" data-new-project-create="" onClick={() => void create()} disabled={!name.trim() || busy}>
            {busy ? t('创建中…') : t('创建并打开')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** The workbench header button (in place of the upstream New draft button). */
export function NewProjectButton({ onCreated }: { onCreated: (projectId: string) => void | Promise<void> }) {
  const t = useStudioT()
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <button type="button" className="wb-cta" data-new-project="" onClick={() => setOpen(true)}>
        <PlusIcon />{t('新建项目')}</button>
      {open ? (
        <NewProjectDialog
          onClose={close}
          onCreated={async (id) => {
            setOpen(false)
            await onCreated(id)
          }}
        />
      ) : null}
    </>
  )
}
