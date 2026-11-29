'use client'

// Topview Director: the settings panel (SET-02). Shows the settings file and the six folders with their source, and
// saves changed folders through /api/settings (the CLI writes the file). A dry run first lists folders that still hold
// content (D-02: nothing moves); the cache and env-set rows are read-only (D-08), and with no TOPVIEW3D_HOME so is all.
import { useCallback, useEffect, useId, useState } from 'react'
import { useStudioT } from '../../../src/locale'

const FOLDERS = ['projects', 'exports', 'inbox', 'templates', 'library', 'cache'] as const
type Folder = (typeof FOLDERS)[number]

const LABELS: Record<Folder, string> = {
  projects: '项目',
  exports: '导出',
  inbox: '收件箱',
  templates: '模板',
  library: '素材库',
  cache: '缓存',
}
const SOURCES: Record<string, string> = { env: '环境变量', settings: '设置文件', default: '默认', unset: '未设置' }

interface FolderView { path: string | null; source: string; env: string }
interface Settings {
  ok: boolean
  error?: string
  home: string | null
  settingsFile: string | null
  folders: Record<Folder, FolderView>
}
interface Change { name: Folder; from: string; to: string; oldHasContent: boolean; oldEntries: number }

async function call(init?: RequestInit): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const res = await fetch('/api/settings', { cache: 'no-store', ...init })
  const body = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, body: body as Record<string, unknown> }
}

function valuesOf(settings: Settings): Record<Folder, string> {
  return Object.fromEntries(FOLDERS.map((name) => [name, settings.folders[name]?.path ?? ''])) as Record<Folder, string>
}

function SettingsPanel({ onClose }: { onClose: () => void }) {
  const t = useStudioT()
  const titleId = useId()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [values, setValues] = useState<Record<Folder, string> | null>(null)
  const [pending, setPending] = useState<Change[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const failure = useCallback(
    (res: { status: number; body: Record<string, unknown> }) =>
      typeof res.body.error === 'string' ? res.body.error : t('保存失败: HTTP {{status}}', { status: res.status }),
    [t],
  )

  const show = useCallback((body: Record<string, unknown>) => {
    const next = body as unknown as Settings
    setSettings(next)
    setValues(valuesOf(next))
  }, [])

  useEffect(() => {
    let live = true
    void call().then(
      (res) => {
        if (!live) return
        if (res.ok) show(res.body)
        else setError(failure(res))
      },
      (e: unknown) => live && setError(String(e)),
    )
    return () => {
      live = false
    }
  }, [failure, show])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const writable = Boolean(settings?.ok && settings.home)
  const editable = (name: Folder) => writable && name !== 'cache' && settings!.folders[name]?.source !== 'env'
  const edits = settings && values
    ? Object.fromEntries(FOLDERS.filter((name) => editable(name) && values[name].trim() !== (settings.folders[name]?.path ?? ''))
      .map((name) => [name, values[name].trim()]))
    : {}
  const dirty = Object.keys(edits).length > 0

  const post = (dryRun: boolean) => call({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(dryRun ? { ...edits, dryRun: true } : edits),
  })

  const commit = async () => {
    const res = await post(false)
    if (!res.ok) {
      setError(failure(res))
      return
    }
    show(res.body)
    setPending(null)
    setSaved(true)
  }

  const save = async () => {
    if (!dirty || busy) return
    setBusy(true)
    setError(null)
    setSaved(false)
    try {
      if (pending) {
        await commit()
        return
      }
      const res = await post(true)
      if (!res.ok) {
        setError(failure(res))
        return
      }
      const kept = ((res.body.changed as Change[] | undefined) ?? []).filter((item) => item.oldHasContent)
      if (kept.length) setPending(kept)
      else await commit()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="wb-overlay" onClick={onClose} role="presentation">
      <div
        className="wb-dialog wb-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="wb-dialog-head">
          <h2 id={titleId}>{t('设置')}</h2>
          <button type="button" className="wb-icon-btn" onClick={onClose} aria-label={t('关闭')}>
            ×
          </button>
        </div>
        <div className="wb-dialog-body">
          {!settings && !error ? <p className="wb-hint">{t('加载中…')}</p> : null}
          {settings ? (
            <p className="wb-hint wb-settings-file">
              {settings.settingsFile
                ? t('设置文件：{{file}}', { file: settings.settingsFile })
                : t('没有设置文件：未设置 TOPVIEW3D_HOME（只读）')}
            </p>
          ) : null}
          {settings && !settings.ok && settings.error ? <p className="wb-error">{settings.error}</p> : null}
          {settings && values
            ? FOLDERS.map((name) => {
              const info = settings.folders[name]
              const note = name === 'cache'
                ? t('Studio 启动时固定') + ' · ' + t('用 settings set --cache 修改，然后重启 Studio')
                : info?.source === 'env' ? t('由 {{env}} 设置', { env: info.env }) : null
              return (
                <label key={name} className="wb-field">
                  <span className="wb-settings-label">
                    {t(LABELS[name])}
                    {/* Studio passes its pinned cache to the CLI as env, so a cache chip would always read "env" */}
                    {name === 'cache' ? null : <span className="wb-settings-chip">{t(SOURCES[info?.source] ?? SOURCES.unset)}</span>}
                  </span>
                  <input
                    value={values[name]}
                    disabled={!editable(name) || busy}
                    spellCheck={false}
                    onChange={(e) => {
                      setValues({ ...values, [name]: e.target.value })
                      setPending(null)
                      setSaved(false)
                    }}
                  />
                  {note ? <span className="wb-hint">{note}</span> : null}
                </label>
              )
            })
            : null}
          {pending?.map((item) => (
            <p key={item.name} className="wb-settings-warn">
              {t(LABELS[item.name])}: {t('{{count}} 项仍在 {{from}}；新内容将放到 {{to}}', {
                count: item.oldEntries, from: item.from, to: item.to,
              })}
            </p>
          ))}
          {error ? <p className="wb-error">{error}</p> : null}
          {saved ? <p className="wb-hint">{t('已保存')}</p> : null}
        </div>
        <div className="wb-dialog-foot">
          <button type="button" className="wb-ghost" onClick={onClose} disabled={busy}>{t('取消')}</button>
          <button type="button" className="wb-cta" onClick={() => void save()} disabled={!dirty || busy}>
            {pending ? t('确认保存') : t('保存')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function SettingsDialog() {
  const t = useStudioT()
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <button type="button" className="wb-ghost" onClick={() => setOpen(true)}>{t('设置')}</button>
      {open ? <SettingsPanel onClose={close} /> : null}
    </>
  )
}
