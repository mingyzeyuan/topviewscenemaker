// Topview Director 09-04 (TPL-02, D-03, D-05): the Insert template picker. Lists the templates folder when it opens
// (thumbnail, name, counts); an unreadable template is shown greyed with the CLI's reason. Clicking a card picks it.
// DOM hooks: data-template-picker, data-template-card=<name>, data-template-empty.
import { useEffect, useState } from 'react'
import type { DirectorTemplateHost, DirectorTemplateSummary } from '../../host/directorHost'
import { useT } from '../../locale'
import { Modal } from '../common/Modal'

type ListState = { phase: 'loading' } | { phase: 'error'; detail: string } | { phase: 'ready'; items: DirectorTemplateSummary[] }

export function TemplatePicker({ host, onPick, onClose }: { host: DirectorTemplateHost; onPick: (name: string) => void; onClose: () => void }) {
  const t = useT()
  const [state, setState] = useState<ListState>({ phase: 'loading' })

  useEffect(() => {
    let live = true
    host.directorTemplateList().then(
      (items) => {
        if (live) setState({ phase: 'ready', items })
      },
      (error: unknown) => {
        const coded = error as { code?: unknown; message?: unknown }
        const detail = `${typeof coded.code === 'string' ? `${coded.code}: ` : ''}${String(coded.message ?? error)}`
        if (live) setState({ phase: 'error', detail })
      },
    )
    return () => {
      live = false
    }
  }, [host])

  const footer = (
    <button type="button" className="t3d-dialog-ghost" onClick={onClose}>
      {t('director.template.cancel')}
    </button>
  )

  return (
    <Modal title={t('director.template.pickerTitle')} subtitle={t('director.template.pickerSubtitle')} onClose={onClose} footer={footer}>
      <div className="t3d-template-dialog" data-template-picker={state.phase}>
        {state.phase === 'loading' ? <p className="t3d-template-note">{t('director.template.loading')}</p> : null}
        {state.phase === 'error' ? (
          <p className="t3d-template-error" role="alert">{t('director.template.listFailed', { detail: state.detail })}</p>
        ) : null}
        {state.phase === 'ready' && state.items.length === 0 ? (
          <p className="t3d-template-note" data-template-empty="">{t('director.template.empty')}</p>
        ) : null}
        {state.phase === 'ready' && state.items.length > 0 ? (
          <div className="t3d-template-grid">
            {state.items.map((item) => (
              <button
                key={item.name}
                type="button"
                className="t3d-template-card"
                data-template-card={item.name}
                disabled={Boolean(item.invalid)}
                title={item.invalid ? t('director.template.invalid', { reason: item.invalid }) : item.name}
                onClick={() => onPick(item.name)}
              >
                <span className="t3d-template-thumb">
                  {item.thumb && !item.invalid ? (
                    <img src={host.directorTemplateThumbUrl(item.name)} alt="" loading="lazy" />
                  ) : (
                    t('director.template.noThumb')
                  )}
                </span>
                <span className="t3d-template-name">{item.name}</span>
                <span className="t3d-template-meta">
                  {item.invalid
                    ? t('director.template.invalid', { reason: item.invalid })
                    : t('director.template.counts', {
                        props: String(item.counts?.props ?? 0),
                        primitives: String(item.counts?.primitives ?? 0),
                        groups: String(item.counts?.groups ?? 0),
                      })}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </Modal>
  )
}
