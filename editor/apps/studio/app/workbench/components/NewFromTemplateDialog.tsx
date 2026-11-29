'use client'

// Topview Director: New from template (TPL-02, D-15). Pick a template, name the project, and the CLI creates it in the
// projects folder (`project init <name> --template <t>`); PROJECT_EXISTS / name / TEMPLATE_NOT_FOUND show inline.
import { useCallback, useEffect, useId, useState } from 'react'
import { useStudioT } from '../../../src/locale'
import { listTemplates, newFromTemplate, templateThumbUrl, TemplateError, type TemplateRow } from '../templatesClient'

type T = ReturnType<typeof useStudioT>

const CODE_TEXT: Record<string, string> = {
  PROJECT_EXISTS: '项目已存在',
  PROJECT_NAME_INVALID: '项目名称无效',
  TEMPLATE_NOT_FOUND: '模板不存在',
  TEMPLATE_EXISTS: '模板名称已被使用',
  TEMPLATE_NAME_INVALID: '模板名称无效',
  TEMPLATES_FOLDER_UNSET: '模板文件夹未设置',
}

/** The inline text for a failed template call: a known code is translated, anything else keeps the route's text. */
export function templateFailure(error: unknown, t: T): string {
  if (error instanceof TemplateError && CODE_TEXT[error.code]) return t(CODE_TEXT[error.code])
  return error instanceof Error ? error.message : String(error)
}

export function templateCounts(row: TemplateRow, t: T): string {
  return t('{{props}} 道具 · {{primitives}} 基本体 · {{groups}} 组', {
    props: row.counts?.props ?? 0,
    primitives: row.counts?.primitives ?? 0,
    groups: row.counts?.groups ?? 0,
  })
}

interface DialogProps {
  initial?: string | null
  onClose: () => void
  onCreated: (projectId: string) => void | Promise<void>
}

export function NewFromTemplateDialog({ initial = null, onClose, onCreated }: DialogProps) {
  const t = useStudioT()
  const titleId = useId()
  const [templates, setTemplates] = useState<TemplateRow[] | null>(null)
  const [picked, setPicked] = useState<string | null>(initial)
  const [name, setName] = useState(initial ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    listTemplates().then(
      (rows) => live && setTemplates(rows),
      (e: unknown) => {
        if (!live) return
        setTemplates([])
        setError(templateFailure(e, t))
      },
    )
    return () => {
      live = false
    }
  }, [t])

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

  const pick = (row: TemplateRow) => {
    if (row.invalid) return
    if (!name.trim() || name === picked) setName(row.name)
    setPicked(row.name)
    setError(null)
  }

  const create = async () => {
    if (!picked || !name.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const projectId = await newFromTemplate(picked, name.trim())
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
        className="wb-dialog wb-tpl-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="wb-dialog-head">
          <h2 id={titleId}>{t('从模板新建')}</h2>
          <button type="button" className="wb-icon-btn" onClick={close} disabled={busy} aria-label={t('关闭')}>
            ×
          </button>
        </div>
        <div className="wb-dialog-body">
          <span className="wb-settings-label">{t('选择模板')}</span>
          {templates === null ? <p className="wb-hint">{t('加载中…')}</p> : null}
          {templates && templates.length === 0 && !error ? <p className="wb-hint">{t('还没有模板')}</p> : null}
          {templates && templates.length > 0 ? (
            <div className="wb-tpl-pick">
              {templates.map((row) => {
                const thumb = templateThumbUrl(row)
                return (
                  <button
                    key={row.name}
                    type="button"
                    className={`wb-tpl-pick-item${picked === row.name ? ' is-picked' : ''}`}
                    disabled={Boolean(row.invalid) || busy}
                    aria-pressed={picked === row.name}
                    title={row.invalid ?? row.name}
                    onClick={() => pick(row)}
                  >
                    <span className="wb-tpl-thumb" style={thumb ? { backgroundImage: `url("${thumb}")` } : undefined} />
                    <span className="wb-card-title">{row.name}</span>
                    <span className="wb-card-meta">{row.invalid ? t('无法读取') : templateCounts(row, t)}</span>
                  </button>
                )
              })}
            </div>
          ) : null}
          <label className="wb-field">{t('项目名称')}<input
              value={name}
              spellCheck={false}
              disabled={busy}
              onChange={(e) => {
                setName(e.target.value)
                setError(null)
              }}
            />
          </label>
          {error ? <p className="wb-error">{error}</p> : null}
        </div>
        <div className="wb-dialog-foot">
          <button type="button" className="wb-ghost" onClick={close} disabled={busy}>{t('取消')}</button>
          <button type="button" className="wb-cta" onClick={() => void create()} disabled={!picked || !name.trim() || busy}>
            {busy ? t('创建中…') : t('创建并打开')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** The workbench header button next to New draft. */
export function NewFromTemplateButton({ onCreated }: { onCreated: (projectId: string) => void | Promise<void> }) {
  const t = useStudioT()
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <button type="button" className="wb-ghost" onClick={() => setOpen(true)}>{t('从模板新建')}</button>
      {open ? (
        <NewFromTemplateDialog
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
