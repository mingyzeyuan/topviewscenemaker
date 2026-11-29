'use client'

// Topview Director: the workbench Scene templates section (D-06, D-16). Cards with thumbnail, name, date and counts;
// rename inline, delete after a confirmation (the CLI moves it to the templates folder's .backup), new from template.
import { useCallback, useEffect, useState } from 'react'
import { useStudioT } from '../../../src/locale'
import { deleteTemplate, listTemplates, renameTemplate, templateThumbUrl, TemplateError, type TemplateRow } from '../templatesClient'
import { NewFromTemplateDialog, templateCounts, templateFailure } from './NewFromTemplateDialog'

type Mode = { name: string; kind: 'rename' | 'delete' } | null

function formatDate(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString()
}

export function TemplatesSection({ onCreated }: { onCreated: (projectId: string) => void | Promise<void> }) {
  const t = useStudioT()
  const [rows, setRows] = useState<TemplateRow[] | null>(null)
  const [unset, setUnset] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>(null)
  const [renameTo, setRenameTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      setRows(await listTemplates())
      setUnset(false)
    } catch (e) {
      setRows([])
      if (e instanceof TemplateError && e.code === 'TEMPLATES_FOLDER_UNSET') setUnset(true)
      else setError(templateFailure(e, t))
    }
  }, [t])

  useEffect(() => {
    void reload()
  }, [reload])

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      setMode(null)
      await reload()
    } catch (e) {
      setError(templateFailure(e, t))
    } finally {
      setBusy(false)
    }
  }

  const startRename = (name: string) => {
    setMode({ name, kind: 'rename' })
    setRenameTo(name)
    setError(null)
  }

  return (
    <section className="wb-section wb-templates">
      <div className="wb-section-head">
        <h2>{t('场景模板')}</h2>
        {rows && rows.length > 0 ? <span className="wb-count">{rows.length}</span> : null}
      </div>
      {error ? <div className="wb-error">{error}</div> : null}
      {rows === null ? <p className="wb-hint">{t('加载中…')}</p> : null}
      {unset ? <p className="wb-hint">{t('模板文件夹未设置')} · {t('在设置中选择模板文件夹')}</p> : null}
      {rows && rows.length === 0 && !unset ? <p className="wb-hint">{t('还没有模板')}</p> : null}
      {rows && rows.length > 0 ? (
        <div className="wb-grid">
          {rows.map((row) => {
            const thumb = templateThumbUrl(row)
            const active = mode?.name === row.name ? mode.kind : null
            const date = formatDate(row.createdAt)
            return (
              <article key={row.name} className={`wb-card wb-tpl-card${active ? ' is-active' : ''}`} data-template={row.name}>
                <span className="wb-card-cover wb-tpl-thumb" style={thumb ? { backgroundImage: `url("${thumb}")` } : undefined}>
                  {thumb ? null : <span className="wb-card-cover-grid" />}
                </span>
                <span className="wb-card-body">
                  {active === 'rename' ? (
                    <input
                      className="wb-tpl-rename"
                      value={renameTo}
                      spellCheck={false}
                      autoFocus
                      disabled={busy}
                      aria-label={t('重命名')}
                      onChange={(e) => setRenameTo(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && renameTo.trim()) void run(() => renameTemplate(row.name, renameTo.trim()))
                        if (e.key === 'Escape') setMode(null)
                      }}
                    />
                  ) : (
                    <span className="wb-card-title">{row.name}</span>
                  )}
                  <span className="wb-card-meta">
                    {row.invalid ? t('无法读取') : [date, templateCounts(row, t)].filter(Boolean).join(' · ')}
                  </span>
                  {active === 'delete' ? <span className="wb-hint">{t('删除后模板会移到模板文件夹的 .backup 中')}</span> : null}
                </span>
                <div className="wb-card-actions">
                  {active === 'rename' ? (
                    <>
                      <button
                        type="button"
                        className="wb-cta"
                        disabled={busy || !renameTo.trim() || renameTo.trim() === row.name}
                        onClick={() => void run(() => renameTemplate(row.name, renameTo.trim()))}
                      >{t('保存')}</button>
                      <button type="button" className="wb-ghost" disabled={busy} onClick={() => setMode(null)}>{t('取消')}</button>
                    </>
                  ) : active === 'delete' ? (
                    <>
                      <button type="button" className="wb-danger" disabled={busy} onClick={() => void run(() => deleteTemplate(row.name))}>
                        {t('确认删除')}</button>
                      <button type="button" className="wb-ghost" disabled={busy} onClick={() => setMode(null)}>{t('取消')}</button>
                    </>
                  ) : (
                    <>
                      {row.invalid ? null : (
                        <button type="button" className="wb-ghost" disabled={busy} onClick={() => setCreating(row.name)}>
                          {t('从模板新建')}</button>
                      )}
                      <button type="button" className="wb-ghost" disabled={busy} onClick={() => startRename(row.name)}>{t('重命名')}</button>
                      <button
                        type="button"
                        className="wb-ghost"
                        disabled={busy}
                        onClick={() => {
                          setMode({ name: row.name, kind: 'delete' })
                          setError(null)
                        }}
                      >{t('删除')}</button>
                    </>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      ) : null}
      {creating ? (
        <NewFromTemplateDialog
          initial={creating}
          onClose={() => setCreating(null)}
          onCreated={async (id) => {
            setCreating(null)
            await onCreated(id)
          }}
        />
      ) : null}
    </section>
  )
}
