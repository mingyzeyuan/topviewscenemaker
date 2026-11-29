// Modified in Topview Director (fork of Topview 3D Builder), 2026.
'use client'

import dynamic from 'next/dynamic'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { DirectorApi } from '@topview/3d-builder'
import { LocalHostAdapter, type LocalDocumentSource } from '../../../src/LocalHostAdapter'
import { setLiveStudio } from '../../../src/devtools/liveStudio'
import { setStudioLocale, useStudioLocale } from '../../../src/devtools/localePreference'
import { useStudioT } from '../../../src/locale'
import { useProjectSync } from '../hooks/useProjectSync'

function StudioChunkFallback() {
  const t = useStudioT()
  return (
    <div className="t3d-studio-host">
      <div className="t3d-root">
        <div className="t3d-boot" role="status" aria-live="polite" aria-busy="true">
          <div className="t3d-boot-spinner" aria-hidden="true" />
          <p className="t3d-boot-title">{t('正在加载 3D Builder…')}</p>
        </div>
      </div>
    </div>
  )
}

const CHUNK_RELOAD_KEY = 't3d-studio-chunk-reload'

function isChunkLoadError(err: unknown): boolean {
  const e = err as { name?: string; message?: string }
  const msg = String(e?.message ?? err ?? '')
  return (
    e?.name === 'ChunkLoadError' ||
    /Loading chunk \d+ failed/i.test(msg) ||
    /Failed to fetch dynamically imported module/i.test(msg)
  )
}

const DirectorStudio = dynamic(
  () =>
    import('@topview/3d-builder')
      .then((mod) => {
        try {
          sessionStorage.removeItem(CHUNK_RELOAD_KEY)
        } catch {
          /* ignore */
        }
        return mod.DirectorStudio
      })
      .catch((err: unknown) => {
        // After builder dist rebuild, Next HMR often leaves a stale chunk URL.
        // One hard reload recovers; avoid loops via sessionStorage.
        if (typeof window !== 'undefined' && isChunkLoadError(err)) {
          try {
            if (!sessionStorage.getItem(CHUNK_RELOAD_KEY)) {
              sessionStorage.setItem(CHUNK_RELOAD_KEY, '1')
              window.location.reload()
              return function StudioChunkReloadPlaceholder() {
                return null
              }
            }
            sessionStorage.removeItem(CHUNK_RELOAD_KEY)
          } catch {
            /* ignore */
          }
        }
        throw err
      }),
  { ssr: false, loading: StudioChunkFallback },
)

type StudioWindow = Window & {
  __stage?: DirectorApi['stage']
  __store?: DirectorApi['useStore']
  __exportDraft?: () => boolean
}

function installDebugHooks(api: DirectorApi): void {
  const target = window as StudioWindow
  target.__stage = api.stage
  target.__store = api.useStore
  target.__exportDraft = () => api.useStore.getState().exportDraft()
  setLiveStudio(api)
}

function clearDebugHooks(): void {
  const target = window as StudioWindow
  delete target.__stage
  delete target.__store
  delete target.__exportDraft
  setLiveStudio(null)
}

export function StudioOverlay({
  documentId,
  source = 'draft',
  onClose,
}: {
  documentId: string
  source?: LocalDocumentSource
  onClose: () => void
}) {
  const [mounted, setMounted] = useState(false)
  const locale = useStudioLocale()
  const t = useStudioT()
  const adapter = useMemo(() => new LocalHostAdapter(source), [source])
  const [api, setApi] = useState<DirectorApi | null>(null)
  const onReady = useCallback((api: DirectorApi) => {
    installDebugHooks(api)
    setApi(api)
  }, [])
  const sync = useProjectSync(api, adapter, documentId, source === 'project', t('智能体修改'))

  useEffect(() => {
    setMounted(true)
    return () => clearDebugHooks()
  }, [])

  if (!mounted) return null

  return createPortal(
    <div className="wb-studio-overlay" role="dialog" aria-modal="true" aria-label={t('3D 导演台')}>
      <div className="studio-root">
        <DirectorStudio
          adapter={adapter}
          documentId={documentId}
          locale={locale}
          onLocaleChange={setStudioLocale}
          onReady={onReady}
          onClose={onClose}
          readOnly={adapter.readOnly}
        />
        {sync.banner ? (
          <div className="wb-sync-banner" role="status" aria-live="polite">
            <span>{t('智能体修改了这个项目，你还有未保存的编辑。')}</span>
            <button type="button" onClick={() => { void sync.reloadNow() }}>{t('保存并载入智能体修改')}</button>
          </div>
        ) : null}
        {sync.overwritten.length > 0 ? (
          <div className="wb-sync-notice" role="alert">
            <p>{t('你的编辑覆盖了 {{count}} 处智能体修改。可用 topview-3d-cli project history 查看，用 project restore 恢复。', { count: sync.overwritten.length })}</p>
            <ul>{sync.overwritten.map((item) => <li key={item.historyId}><code>{item.historyId}</code> {item.label}</li>)}</ul>
            <button type="button" onClick={sync.dismissOverwritten}>{t('关闭')}</button>
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}
