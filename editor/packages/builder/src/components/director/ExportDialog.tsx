// Topview Director: the Export button (Director toolbar, primary) and its dialog (D-06, EXP-05). The dialog shows
// the options on top and, below, what the hook's phase calls for: a hint, the dry-run preview, progress (step text,
// elapsed mm:ss, indeterminate bar, Cancel), the result, or the failure (CLI code + message, Copy details).
// Closing while a job runs asks: cancel it, or keep it running (the hook lives with the button, so reopening shows
// the job again). Drafts have no CLI project: the button is disabled and its tooltip says why.
// Focus: when a phase change removes or disables the focused button (Cancel, Preview, Run, the close question),
// focus moves back to the dialog, so the Modal's Escape listener still sees the key (Escape closes in every state;
// while a run is in progress it asks first, like the × button).
// DOM hooks: data-director-export (button), data-director-export-dialog, data-director-export-state=<phase>.
import { useEffect, useRef, useState } from 'react'
import { useT } from '../../locale'
import { Modal } from '../common/Modal'
import { Tooltip } from '../common/Tooltip'
import { ExportOptions } from './ExportOptions'
import { ExportPreview } from './ExportPreview'
import { ExportResult } from './ExportResult'
import { isExportBusy, useDirectorExport } from './hooks/useDirectorExport'
import type { DirectorExportApi } from './hooks/useDirectorExport'

/** mm:ss of a duration in ms. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

export function DirectorExportButton({ disabled }: { disabled: boolean }) {
  const t = useT()
  const api = useDirectorExport()
  const [open, setOpen] = useState(false)
  const busy = isExportBusy(api.state.phase)
  const draft = api.host === null
  return (
    <>
      <Tooltip label={t(draft ? 'director.export.draftHint' : 'director.export.hint')} side="top">
        <span className="t3d-director-export-wrap">
          <button
            type="button"
            className="t3d-director-export-btn"
            data-director-export={busy ? 'busy' : ''}
            disabled={disabled || draft}
            onClick={() => setOpen(true)}
          >
            {busy ? <span className="t3d-director-export-pulse" aria-hidden /> : null}
            {t('director.export.button')}
          </button>
        </span>
      </Tooltip>
      {open ? <ExportDialog api={api} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

function ExportDialog({ api, onClose }: { api: DirectorExportApi; onClose: () => void }) {
  const t = useT()
  const { state } = api
  const [confirmClose, setConfirmClose] = useState(false)
  const busy = isExportBusy(state.phase)
  const running = state.phase === 'starting' || state.phase === 'running'
  const requestClose = () => (running ? setConfirmClose(true) : onClose())
  const elapsed = formatElapsed(state.elapsedMs)
  const details = state.error ? JSON.stringify(state.error, null, 2) : ''
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const dialog = bodyRef.current?.closest<HTMLElement>('[role="dialog"]')
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus()
  }, [state.phase, confirmClose])

  const footer = running ? (
    <button type="button" className="t3d-dialog-ghost" data-director-export-cancel="" onClick={() => void api.cancel()}>
      {t('director.export.cancel')}
    </button>
  ) : (
    <>
      {state.phase === 'done' && state.result ? (
        <button type="button" className="t3d-dialog-ghost t3d-export-add" onClick={() => void api.openFolder(state.result!.exportId)}>
          {t('director.export.openFolder')}
        </button>
      ) : null}
      {state.phase === 'failed' || state.phase === 'cancelled' || state.phase === 'done' ? (
        <button type="button" className="t3d-dialog-ghost" onClick={api.back}>{t('director.export.back')}</button>
      ) : (
        <button type="button" className="t3d-dialog-ghost" onClick={onClose}>{t('director.export.close')}</button>
      )}
      <button
        type="button"
        className="t3d-dialog-ghost t3d-export-add"
        data-director-export-preview-run=""
        disabled={busy}
        onClick={() => void api.preview()}
      >
        {t('director.export.preview')}
      </button>
      <button type="button" className="t3d-dialog-solid" data-director-export-run="" disabled={busy} onClick={() => void api.start()}>
        {t('director.export.run')}
      </button>
    </>
  )

  return (
    <Modal
      title={t('director.export.title')}
      subtitle={t('director.export.subtitle')}
      onClose={requestClose}
      footer={footer}
      className="t3d-export-modal t3d-director-export-modal"
    >
      <div ref={bodyRef} className="t3d-director-export" data-director-export-dialog="" data-director-export-state={state.phase}>
        {confirmClose && running ? (
          <div className="t3d-director-export-confirm" role="alert">
            <span>{t('director.export.runningClose')}</span>
            <button type="button" className="t3d-dialog-cancel" onClick={() => { setConfirmClose(false); void api.cancel() }}>
              {t('director.export.cancel')}
            </button>
            <button type="button" className="t3d-director-export-copy" onClick={() => { setConfirmClose(false); onClose() }}>
              {t('director.export.keepRunning')}
            </button>
          </div>
        ) : null}
        <ExportOptions options={state.options} disabled={busy} onChange={api.setOptions} />
        {state.phase === 'options' ? <p className="t3d-director-export-intro">{t('director.export.intro')}</p> : null}
        {busy ? (
          <div className="t3d-director-export-progress" role="status" data-director-export-step={state.step ?? ''}>
            <span>{t(`director.export.step.${state.step ?? 'saving'}`)}</span>
            {state.phase === 'running' ? <span className="t3d-director-export-elapsed">{t('director.export.elapsed', { time: elapsed })}</span> : null}
            <div className="t3d-director-export-bar" aria-hidden><span /></div>
          </div>
        ) : null}
        {state.phase === 'preview' && state.preview ? <ExportPreview view={state.preview} /> : null}
        {state.phase === 'done' && state.result ? <ExportResult view={state.result} elapsed={elapsed} fileUrl={api.fileUrl} /> : null}
        {state.phase === 'cancelled' ? <p className="t3d-director-export-intro" data-director-export-cancelled="">{t('director.export.cancelled')}</p> : null}
        {state.error ? (
          <div className="t3d-director-export-error" role="alert" data-director-export-error={state.error.code}>
            <b>{state.phase === 'failed' ? t('director.export.failed') : t('director.export.openFailed')}</b>
            <code>{state.error.code}</code>
            <span>{state.error.message}</span>
            <button type="button" className="t3d-director-export-copy" onClick={() => void navigator.clipboard?.writeText(details)}>
              {t('director.export.copyDetails')}
            </button>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}
