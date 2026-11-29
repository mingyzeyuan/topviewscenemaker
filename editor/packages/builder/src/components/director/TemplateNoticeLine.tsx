// Topview Director 09-04: the short status line of a template action (saved, inserted, reload pending, warnings,
// failures). useTemplateActions clears it after a few seconds.
import { useT } from '../../locale'
import { cx } from '../common/cx'
import type { TemplateNotice } from './hooks/useTemplateActions'

export function TemplateNoticeLine({ notice }: { notice: TemplateNotice | null }) {
  const t = useT()
  if (!notice) return null
  const text = t(notice.key, notice.params)
  return (
    <span className={cx('t3d-template-notice', `is-${notice.tone}`)} role="status" title={text} data-template-notice={notice.key}>
      {text}
    </span>
  )
}
