// Topview Director: the reference inbox under the cast (SET-04, D-06). Thumbnails of the PNG / JPEG / WebP images in
// the settings inbox folder; drag one onto a cast row (CastList, INBOX_DRAG_TYPE = the file name) to bind it with the
// same description form as a file drop. The list loads when the panel mounts, when the window regains focus or
// becomes visible, and with the refresh button (no polling). Hosts without DirectorInboxHost (drafts) show nothing.
// DOM hooks: data-director-inbox (section), data-director-inbox-item=<name>.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDirector } from '../../bridge/DirectorContext'
import { directorInboxOf, type InboxItem } from '../../host/directorHost'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { INBOX_DRAG_TYPE } from './CastList'

export function InboxStrip() {
  const t = useT()
  const { adapter } = useDirector()
  const host = useMemo(() => directorInboxOf(adapter), [adapter])
  const [list, setList] = useState<{ folder: string | null; items: InboxItem[] } | null>(null)
  const request = useRef(0)

  const refresh = useCallback(() => {
    if (!host) return
    const id = ++request.current
    host.directorInboxList().then(
      (next) => {
        if (id === request.current) setList(next)
      },
      () => {
        // keep the last list; the next focus or refresh tries again
      },
    )
  }, [host])

  useEffect(() => {
    if (!host) return
    refresh()
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      request.current++
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [host, refresh])

  if (!host) return null
  const items = list?.items ?? []

  return (
    <div className="t3d-director-inbox" data-director-inbox="">
      <div className="t3d-director-scene-section t3d-director-inbox-head">
        <span>{t('director.scene.inbox')}</span>
        <button
          type="button"
          className="t3d-director-inbox-refresh"
          aria-label={t('director.scene.inboxRefresh')}
          title={t('director.scene.inboxRefresh')}
          onClick={refresh}
        >
          ↻
        </button>
      </div>
      {list && items.length === 0 ? (
        <p className="t3d-director-scene-empty">
          {list.folder ? t('director.scene.inboxEmpty', { folder: list.folder }) : t('director.scene.inboxNoFolder')}
        </p>
      ) : null}
      {items.length > 0 ? (
        <ul className="t3d-director-inbox-grid">
          {items.map((item) => (
            <li
              key={item.name}
              className={cx('t3d-director-inbox-item', item.tooLarge && 'is-disabled')}
              title={item.tooLarge ? `${item.name} · ${t('director.scene.inboxTooLarge')}` : item.name}
              draggable={!item.tooLarge}
              data-director-inbox-item={item.name}
              onDragStart={(e) => {
                e.dataTransfer.setData(INBOX_DRAG_TYPE, item.name)
                e.dataTransfer.effectAllowed = 'copy'
              }}
            >
              <img src={host.directorInboxFileUrl(item.name)} alt={item.name} loading="lazy" draggable={false} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
