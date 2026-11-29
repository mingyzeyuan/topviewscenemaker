// Topview Director: the cast in the scene panel (D-07, D-09). One row per character: reference thumbnail, identity
// swatch (opens the IdentityColorRow picker), name and the reference description. Dropping a PNG / JPEG / WebP on a
// row, or choosing one with the row's picture button, asks for a one-line description and binds it (useRefDrop).
// 08-05: a thumbnail dragged from the inbox strip (INBOX_DRAG_TYPE = the file name) asks the same and binds by name.
// Drafts (no CLI project) show the rows without a drop target. DOM hooks: data-director-cast=<nodeId>,
// data-director-ref-input (hidden file input), data-director-ref-description (description field).
import { useState } from 'react'
import type { DragEvent } from 'react'
import type { ResolvedColor } from '../../evaluate/director/colors'
import type { CastEntry } from '../../evaluate/director/studio/scenePanel'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { IdentityColorRow } from './IdentityColorRow'
import type { RefDropApi } from './hooks/useRefDrop'

const ACCEPT = 'image/png,image/jpeg,image/webp'
/** dataTransfer type of an inbox thumbnail drag (InboxStrip); the value is the inbox file name. */
export const INBOX_DRAG_TYPE = 'application/x-topview-inbox'
const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files')
const hasInbox = (e: DragEvent) => Array.from(e.dataTransfer.types).includes(INBOX_DRAG_TYPE)

export function CastList({ cast, colors, drop, locked }: {
  cast: CastEntry[]
  colors: Map<string, ResolvedColor>
  drop: RefDropApi
  locked: boolean
}) {
  const t = useT()
  const [picker, setPicker] = useState<string | null>(null)
  if (cast.length === 0) return <p className="t3d-director-scene-empty">{t('director.scene.noCast')}</p>
  return (
    <ul className="t3d-director-cast">
      {cast.map((member) => (
        <CastRow
          key={member.nodeId}
          member={member}
          color={colors.get(member.nodeId) ?? null}
          drop={drop}
          locked={locked}
          pickerOpen={picker === member.nodeId}
          onPicker={() => setPicker(picker === member.nodeId ? null : member.nodeId)}
        />
      ))}
    </ul>
  )
}

function CastRow({ member, color, drop, locked, pickerOpen, onPicker }: {
  member: CastEntry
  color: ResolvedColor | null
  drop: RefDropApi
  locked: boolean
  pickerOpen: boolean
  onPicker: () => void
}) {
  const t = useT()
  const [over, setOver] = useState(false)
  const [text, setText] = useState('')
  const state = drop.row(member.nodeId)
  const canDrop = drop.enabled && !locked && !drop.anyBusy
  const thumb = member.reference ? drop.thumbUrl(member.reference.file) : null

  const accepts = (e: DragEvent) => hasFiles(e) || (drop.inbox && hasInbox(e))
  const onDrop = (e: DragEvent<HTMLLIElement>) => {
    if (!accepts(e)) return
    e.preventDefault()
    setOver(false)
    if (!canDrop) return
    if (drop.inbox && hasInbox(e)) drop.offerInbox(member.nodeId, e.dataTransfer.getData(INBOX_DRAG_TYPE))
    else drop.offer(member.nodeId, e.dataTransfer.files[0])
  }

  return (
    <li
      className={cx('t3d-director-cast-row', over && canDrop && 'is-over', state.busy && 'is-busy')}
      style={{ ['--t3d-identity' as string]: member.color }}
      data-director-cast={member.nodeId}
      onDragOver={drop.enabled ? (e) => {
        if (!accepts(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = canDrop ? 'copy' : 'none'
        setOver(true)
      } : undefined}
      onDragLeave={() => setOver(false)}
      onDrop={drop.enabled ? onDrop : undefined}
    >
      <div className="t3d-director-cast-main">
        <span className="t3d-director-cast-thumb" title={member.reference?.description ?? t('director.scene.noRef')}>
          {thumb ? <img src={thumb} alt={member.reference?.description ?? ''} data-director-ref-thumb={member.nodeId} /> : null}
        </span>
        <button
          type="button"
          className="t3d-director-cast-swatch"
          aria-label={t('director.identity.label')}
          aria-expanded={pickerOpen}
          title={color?.source === 'default' ? t('director.identity.defaultHint') : t('director.identity.label')}
          onClick={onPicker}
        />
        <div className="t3d-director-cast-text">
          <span className="t3d-director-cast-label">{member.name}</span>
          <span className="t3d-director-cast-desc">
            {state.busy ? t('director.scene.binding') : member.reference?.description ?? (drop.enabled ? t('director.scene.dropHint') : t('director.scene.noRef'))}
          </span>
        </div>
        {drop.enabled ? (
          <label className={cx('t3d-director-cast-pick', !canDrop && 'is-disabled')} title={t('director.scene.choose')}>
            <input
              type="file"
              accept={ACCEPT}
              hidden
              disabled={!canDrop}
              data-director-ref-input={member.nodeId}
              onChange={(e) => {
                drop.offer(member.nodeId, e.currentTarget.files?.[0])
                e.currentTarget.value = ''
              }}
            />
            {t('director.scene.chooseShort')}
          </label>
        ) : null}
      </div>
      {state.pending ? (
        <form
          className="t3d-director-cast-form"
          onSubmit={(e) => {
            e.preventDefault()
            void drop.confirm(text)
            setText('')
          }}
        >
          <span className="t3d-director-cast-file">{state.pending.name}</span>
          <input
            type="text"
            autoFocus
            maxLength={200}
            value={text}
            placeholder={t('director.scene.descPlaceholder')}
            aria-label={t('director.scene.descLabel')}
            data-director-ref-description={member.nodeId}
            onChange={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                drop.cancel()
                setText('')
              }
            }}
          />
          <button type="submit" className="t3d-inspector-mini">{t('director.scene.bind')}</button>
        </form>
      ) : null}
      {state.error ? (
        <p className="t3d-director-cast-error" role="alert" title={state.error.detail}>{t(state.error.key)}</p>
      ) : null}
      {pickerOpen && color ? (
        <div className="t3d-director-cast-picker">
          <IdentityColorRow nodeId={member.nodeId} color={color} disabled={locked} />
        </div>
      ) : null}
    </li>
  )
}
