// Topview Director: the export dialog's state machine (EXP-05, D-06) over the 05-09 DirectorHost.
//   options -> previewing -> preview            (save, then `director export --dry-run`)
//   options | preview -> starting -> running -> done | failed | cancelled
//                        (save, dry run for the result's shot list / h3 prompt, start the job, poll every 1 s)
// Every CLI-backed step saves first (Pitfall 1: the CLI reads the store). Cancel during `starting` stops before
// the job starts (or cancels it as soon as it has an id); during `running` it kills the job and reads the final
// state once (a job that finished first stays done). The hook lives with the toolbar button, so closing the
// dialog while a job runs keeps it running and reopening shows it again. Drafts (no host) get `host: null`.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDirector } from '../../../bridge/DirectorContext'
import { exportPreviewView, exportResultView } from '../../../evaluate/director/studio/exportView'
import type { ExportPreviewView, ExportResultView } from '../../../evaluate/director/studio/exportView'
import { directorHostOf } from '../../../host/directorHost'
import type { DirectorExportOptions, DirectorExportStatus, DirectorHost } from '../../../host/directorHost'

export type ExportPhase = 'options' | 'previewing' | 'preview' | 'starting' | 'running' | 'done' | 'failed' | 'cancelled'
export type ExportStep = 'saving' | 'checking' | 'rendering' | null

export interface ExportFailure {
  code: string
  message: string
  details?: unknown
}

export interface DirectorExportState {
  phase: ExportPhase
  step: ExportStep
  options: DirectorExportOptions
  preview: ExportPreviewView | null
  result: ExportResultView | null
  error: ExportFailure | null
  elapsedMs: number
  jobId: string | null
}

const H3_ONLY = ['max', 'lang', 'promptStyle', 'group'] as const
const POLL_MS = 1000
const INITIAL: DirectorExportState = {
  phase: 'options', step: null, options: { profile: 'generic' }, preview: null, result: null, error: null, elapsedMs: 0, jobId: null,
}

export const isExportBusy = (phase: ExportPhase) => phase === 'previewing' || phase === 'starting' || phase === 'running'

function failureOf(error: unknown): ExportFailure {
  if (error instanceof Error) {
    const coded = error as Error & { code?: unknown; details?: unknown }
    return {
      code: typeof coded.code === 'string' ? coded.code : 'EXPORT_FAILED',
      message: error.message,
      ...(coded.details !== undefined ? { details: coded.details } : {}),
    }
  }
  return { code: 'EXPORT_FAILED', message: String(error) }
}

/** Drops unset values and, unless h3, the h3-only options (the Studio route refuses them for neutral profiles). */
export function cleanOptions(options: DirectorExportOptions): DirectorExportOptions {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined || value === '') continue
    if (options.profile !== 'h3' && (H3_ONLY as readonly string[]).includes(key)) continue
    out[key] = value
  }
  return out as DirectorExportOptions
}

export function useDirectorExport() {
  const { adapter, session } = useDirector()
  const host: DirectorHost | null = directorHostOf(adapter)
  const [state, setState] = useState<DirectorExportState>(INITIAL)
  const run = useRef(0)
  const cancelAsked = useRef(false)
  const jobRef = useRef<string | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      run.current += 1
    }
  }, [])

  const patch = useCallback((token: number, next: Partial<DirectorExportState>) => {
    if (mounted.current && run.current === token) setState((s) => ({ ...s, ...next }))
  }, [])

  const save = async (): Promise<void> => {
    const error = await session.save({ captureCover: false })
    if (error) throw Object.assign(new Error(error), { code: 'SAVE_FAILED' })
  }

  const setOptions = useCallback((next: Partial<DirectorExportOptions>) => {
    setState((s) => {
      if (isExportBusy(s.phase)) return s
      const options = { ...s.options, ...next }
      return { ...s, options, phase: 'options', preview: null, result: null, error: null }
    })
  }, [])

  const preview = async () => {
    if (!host || isExportBusy(state.phase)) return
    const token = ++run.current
    const options = cleanOptions(state.options)
    setState((s) => ({ ...s, phase: 'previewing', step: 'saving', preview: null, result: null, error: null }))
    try {
      await save()
      patch(token, { step: 'checking' })
      const view = exportPreviewView(await host.directorExportPreview(session.draftId, options))
      patch(token, { phase: 'preview', step: null, preview: view })
    } catch (error) {
      patch(token, { phase: 'failed', step: null, error: failureOf(error) })
    }
  }

  const poll = async (token: number, jobId: string, previewView: ExportPreviewView) => {
    while (mounted.current && run.current === token) {
      let status: DirectorExportStatus
      try {
        status = await host!.directorExportStatus(session.draftId, jobId)
      } catch (error) {
        patch(token, { phase: 'failed', step: null, error: failureOf(error) })
        return
      }
      if (run.current !== token) return
      if (status.state === 'running') {
        patch(token, { elapsedMs: status.elapsedMs })
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        continue
      }
      finish(token, status, previewView)
      return
    }
  }

  const finish = (token: number, status: DirectorExportStatus, previewView: ExportPreviewView | null) => {
    jobRef.current = null
    if (status.state === 'done') {
      try {
        patch(token, { phase: 'done', step: null, elapsedMs: status.elapsedMs, result: exportResultView(status.result, previewView) })
      } catch (error) {
        patch(token, { phase: 'failed', step: null, error: failureOf(error) })
      }
    } else if (status.state === 'cancelled') {
      patch(token, { phase: 'cancelled', step: null, elapsedMs: status.elapsedMs })
    } else {
      patch(token, { phase: 'failed', step: null, elapsedMs: status.elapsedMs, error: status.error ?? { code: 'EXPORT_FAILED', message: '' } })
    }
  }

  const start = async () => {
    if (!host || isExportBusy(state.phase)) return
    const token = ++run.current
    const options = cleanOptions(state.options)
    cancelAsked.current = false
    jobRef.current = null
    setState((s) => ({ ...s, phase: 'starting', step: 'saving', result: null, error: null, elapsedMs: 0, jobId: null }))
    try {
      await save()
      patch(token, { step: 'checking' })
      const previewView = exportPreviewView(await host.directorExportPreview(session.draftId, options))
      if (cancelAsked.current) {
        patch(token, { phase: 'cancelled', step: null })
        return
      }
      const { jobId } = await host.directorExportStart(session.draftId, options)
      jobRef.current = jobId
      if (cancelAsked.current) {
        await host.directorExportCancel(session.draftId, jobId)
        finish(token, await host.directorExportStatus(session.draftId, jobId), previewView)
        return
      }
      patch(token, { phase: 'running', step: 'rendering', jobId, preview: previewView })
      await poll(token, jobId, previewView)
    } catch (error) {
      patch(token, { phase: 'failed', step: null, error: failureOf(error) })
    }
  }

  const cancel = async () => {
    if (!host) return
    cancelAsked.current = true
    const jobId = jobRef.current
    if (!jobId || state.phase !== 'running') return
    const token = ++run.current // stops the poll loop
    try {
      await host.directorExportCancel(session.draftId, jobId)
      finish(token, await host.directorExportStatus(session.draftId, jobId), state.preview)
    } catch (error) {
      patch(token, { phase: 'failed', step: null, error: failureOf(error) })
    }
  }

  const back = useCallback(() => {
    setState((s) => (isExportBusy(s.phase) ? s : { ...s, phase: 'options', preview: null, result: null, error: null }))
  }, [])

  const fileUrl = (relPath: string) => (host ? host.directorFileUrl(session.draftId, relPath) : '')
  const openFolder = async (exportId: string) => {
    if (!host) return
    try {
      await host.directorOpenFolder(session.draftId, exportId)
    } catch (error) {
      setState((s) => ({ ...s, error: failureOf(error) }))
    }
  }

  return { host, state, setOptions, preview, start, cancel, back, fileUrl, openFolder }
}

export type DirectorExportApi = ReturnType<typeof useDirectorExport>
