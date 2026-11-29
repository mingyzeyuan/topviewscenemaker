// Topview Director 09-04 (TPL-01, D-01, D-04, D-05): Save as template, in the top bar (the slot of the upstream
// Export menu, which is hidden in director projects, D-08) and in the Director scene panel head. CLI projects only
// (no template host for drafts) and never in Film. The dialog asks for a name (default: the scene name); when the
// name is taken it switches to Overwrite (the old one is kept as a backup) / Choose another name.
// DOM hooks: data-template-save (button), data-template-save-dialog, data-template-exists.
import { useState } from 'react'
import { useT } from '../../locale'
import { Modal } from '../common/Modal'
import { Tooltip } from '../common/Tooltip'
import { ExportGlyph } from '../topbar/icons'
import { templateNameOk, useTemplateActions } from './hooks/useTemplateActions'
import type { TemplateActionsApi } from './hooks/useTemplateActions'
import { TemplateNoticeLine } from './TemplateNoticeLine'

export function TemplateSaveButton({ variant }: { variant: 'topbar' | 'panel' }) {
  const t = useT()
  const api = useTemplateActions()
  const [open, setOpen] = useState(false)
  if (!api.enabled) return null
  const label = t('director.template.save')
  return (
    <span className="t3d-template-wrap">
      <Tooltip label={t('director.template.saveHint')} variant="description">
        <button
          type="button"
          className={variant === 'topbar' ? 't3d-topbar-export-btn' : 't3d-director-scene-link'}
          data-template-save={variant}
          disabled={api.disabled}
          onClick={() => setOpen(true)}
        >
          {variant === 'topbar' ? <ExportGlyph /> : null}
          <span>{label}</span>
        </button>
      </Tooltip>
      <TemplateNoticeLine notice={api.notice} />
      {open ? <SaveDialog api={api} onClose={() => setOpen(false)} /> : null}
    </span>
  )
}

function SaveDialog({ api, onClose }: { api: TemplateActionsApi; onClose: () => void }) {
  const t = useT()
  const [name, setName] = useState(api.defaultName)
  const [exists, setExists] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const valid = templateNameOk(name)

  const run = async (overwrite: boolean) => {
    setError(null)
    const result = await api.save(name, overwrite)
    if (result.ok) onClose()
    else if (result.exists) setExists(true)
    else setError(result.detail)
  }

  const footer = exists ? (
    <>
      <button type="button" className="t3d-dialog-ghost" data-template-choose-name="" disabled={api.busy} onClick={() => setExists(false)}>
        {t('director.template.chooseName')}
      </button>
      <button type="button" className="t3d-dialog-solid" data-template-overwrite="" disabled={api.busy} onClick={() => void run(true)}>
        {t('director.template.overwrite')}
      </button>
    </>
  ) : (
    <>
      <button type="button" className="t3d-dialog-ghost" disabled={api.busy} onClick={onClose}>
        {t('director.template.cancel')}
      </button>
      <button type="button" className="t3d-dialog-solid" data-template-save-confirm="" disabled={api.busy || !valid} onClick={() => void run(false)}>
        {api.busy ? t('director.template.saving') : t('director.template.confirmSave')}
      </button>
    </>
  )

  return (
    <Modal title={t('director.template.saveTitle')} subtitle={t('director.template.saveHint')} onClose={onClose} closeDisabled={api.busy} footer={footer}>
      <div className="t3d-template-dialog" data-template-save-dialog="">
        {exists ? (
          <p className="t3d-template-exists" role="alert" data-template-exists="">
            {t('director.template.exists', { name })}
          </p>
        ) : (
          <label className="t3d-template-field">
            <span>{t('director.template.nameLabel')}</span>
            <input
              className="t3d-template-input"
              value={name}
              maxLength={100}
              disabled={api.busy}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && valid && !api.busy) void run(false)
              }}
            />
          </label>
        )}
        {!exists && name && !valid ? <p className="t3d-template-error">{t('director.template.nameInvalid')}</p> : null}
        {!api.hasCamera ? <p className="t3d-template-note">{t('director.template.noCamera')}</p> : null}
        {error ? <p className="t3d-template-error" role="alert">{t('director.template.failed', { detail: error })}</p> : null}
      </div>
    </Modal>
  )
}
