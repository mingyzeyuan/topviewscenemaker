// Topview Director 09-04 (TPL-01, TPL-02): Save as template and Insert template, through the host's CLI routes.
//   save(name, overwrite) -> session.save (Pitfall 7: the CLI reads the store) -> current-view thumbnail
//                            (captureFrame, D-05 / D-13; none without a camera) -> `template save`. A
//                            TEMPLATE_EXISTS refusal is returned as `exists`, so the dialog can offer Overwrite (D-04).
//   insert(name)          -> session.save -> `template insert` -> wait until the normal project reload brings the
//                            returned wrapper group back (applyHostDocument: one undo step, D-03); 15 s, then a
//                            "reload pending" notice. CLI warnings such as TEMPLATE_MAKES_DIRECTOR_PROJECT (D-12)
//                            become a notice.
// Drafts have no template host: `enabled` is false and the buttons render nothing.
import { useEffect, useRef, useState } from 'react'
import { useDirector } from '../../../bridge/DirectorContext'
import { directorTemplateOf } from '../../../host/directorHost'
import { captureTemplateThumb, templateThumbCamera } from '../../../bridge/useDirectorWorkspace'

const RELOAD_TIMEOUT_MS = 15_000
const NOTICE_MS = 6_000

export interface TemplateNotice {
  key: string
  params?: Record<string, string>
  tone: 'ok' | 'warn' | 'error'
}

export type TemplateSaveResult = { ok: true } | { ok: false; exists: boolean; detail: string }

/** Mirror of the CLI name rule (check_project_name); the routes and the CLI check again. */
export function templateNameOk(name: string): boolean {
  return (
    name !== '' && name === name.trim() && name.length <= 100 && !/[<>:"/\\|?*\x00-\x1f]/.test(name)
    && !/[. ]$/.test(name) && !/^[.-]/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)
  )
}

function detailOf(error: unknown): string {
  const coded = error as { code?: unknown; message?: unknown }
  return `${typeof coded.code === 'string' ? `${coded.code}: ` : ''}${String(coded.message ?? error)}`
}

export function useTemplateActions() {
  const { adapter, session, useStore } = useDirector()
  const host = directorTemplateOf(adapter)
  const doc = useStore((s) => s.doc)
  const writeLocked = useStore((s) => s.writeLocked)
  const exporting = useStore((s) => s.exporting)
  const workspaceMode = useStore((s) => s.workspaceMode)
  const [busy, setBusy] = useState(false)
  const [waiting, setWaiting] = useState<{ groupId: string; name: string; warn: boolean } | null>(null)
  const [notice, setNotice] = useState<TemplateNotice | null>(null)
  const mounted = useRef(true)
  useEffect(() => () => {
    mounted.current = false
  }, [])

  // the insert is back once the reloaded document carries the wrapper group
  useEffect(() => {
    if (!waiting || !doc) return
    if (!doc.content.nodes.some((n) => n.id === waiting.groupId)) return
    setWaiting(null)
    // 09-06: select the new wrapper group, so the gizmo moves the whole set; the notice says how to get it back
    useStore.getState().select({ kind: 'node', nodeId: waiting.groupId, nodeIds: [waiting.groupId] })
    if (!waiting.warn) setNotice({ key: 'director.template.inserted', params: { name: waiting.name }, tone: 'ok' })
  }, [waiting, doc, useStore])

  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => {
      setWaiting(null)
      setNotice({ key: 'director.template.reloadPending', tone: 'warn' })
    }, RELOAD_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [waiting])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  const saveSession = async () => {
    const saveError = await session.save({ captureCover: false })
    if (saveError) throw new Error(saveError)
  }

  const save = async (name: string, overwrite: boolean): Promise<TemplateSaveResult> => {
    if (!host || busy) return { ok: false, exists: false, detail: 'busy' }
    setBusy(true)
    try {
      await saveSession()
      const thumb = await captureTemplateThumb(session)
      await host.directorTemplateSave(session.draftId, { name, overwrite, thumb })
      if (mounted.current) setNotice({ key: 'director.template.saved', params: { name }, tone: 'ok' })
      return { ok: true }
    } catch (error) {
      const exists = (error as { code?: unknown }).code === 'TEMPLATE_EXISTS'
      return { ok: false, exists, detail: detailOf(error) }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  const insert = async (name: string): Promise<void> => {
    if (!host || busy || waiting) return
    setBusy(true)
    setNotice(null)
    try {
      await saveSession()
      const result = await host.directorTemplateInsert(session.draftId, { name })
      if (!mounted.current) return
      const warnings = Array.isArray(result.warnings) ? result.warnings.map(String) : []
      const makesDirector = warnings.some((w) => w.startsWith('TEMPLATE_MAKES_DIRECTOR_PROJECT'))
      if (makesDirector) setNotice({ key: 'director.template.makesDirector', tone: 'warn' })
      if (typeof result.groupId === 'string') setWaiting({ groupId: result.groupId, name, warn: makesDirector })
    } catch (error) {
      if (mounted.current) setNotice({ key: 'director.template.insertFailed', params: { detail: detailOf(error) }, tone: 'error' })
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return {
    enabled: host !== null && workspaceMode !== 'film',
    host,
    disabled: writeLocked || exporting || busy || waiting !== null,
    busy: busy || waiting !== null,
    hasCamera: templateThumbCamera(session) !== null,
    defaultName: () => {
      const custom = (doc?.extra as { customDraftName?: unknown } | undefined)?.customDraftName
      return typeof custom === 'string' ? custom.trim() : ''
    },
    notice,
    save,
    insert,
  }
}

export type TemplateActionsApi = ReturnType<typeof useTemplateActions>
