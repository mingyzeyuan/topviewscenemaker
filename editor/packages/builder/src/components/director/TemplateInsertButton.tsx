// Topview Director 09-04 (TPL-02, D-01, D-03): Insert template, in the Scene mode Object panel (ObjectLockBar row)
// and the Director scene panel head. CLI projects only, never in Film; disabled while write-locked, exporting, or
// while an insert waits for its reload. Opens the picker; the pick saves, inserts through the CLI and waits for the
// reload, which lands as one undo step.
// DOM hooks: data-template-insert=<variant>. 09-06: the button and its notice sit on their own full-width line
// (.t3d-template-line), so neither shrinks next to other buttons; after an insert the new group is selected.
import { useState } from 'react'
import { useT } from '../../locale'
import { Tooltip } from '../common/Tooltip'
import { useTemplateActions } from './hooks/useTemplateActions'
import { TemplateNoticeLine } from './TemplateNoticeLine'
import { TemplatePicker } from './TemplatePicker'

export function TemplateInsertButton({ variant }: { variant: 'lockbar' | 'panel' }) {
  const t = useT()
  const api = useTemplateActions()
  const [open, setOpen] = useState(false)
  if (!api.enabled || !api.host) return null
  const host = api.host
  const button = (
    <button
      type="button"
      className={variant === 'lockbar' ? 't3d-object-lock-btn' : 't3d-director-scene-link'}
      data-template-insert={variant}
      disabled={api.disabled}
      onClick={() => setOpen(true)}
    >
      {api.busy ? t('director.template.inserting') : t('director.template.insert')}
    </button>
  )
  return (
    <div className="t3d-template-line" data-template-line={variant}>
      <Tooltip label={t('director.template.insertHint')} variant="description">
        {button}
      </Tooltip>
      <TemplateNoticeLine notice={api.notice} />
      {open ? (
        <TemplatePicker
          host={host}
          onClose={() => setOpen(false)}
          onPick={(name) => {
            setOpen(false)
            void api.insert(name)
          }}
        />
      ) : null}
    </div>
  )
}
