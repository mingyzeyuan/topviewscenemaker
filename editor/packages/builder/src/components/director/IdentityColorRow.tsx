// Topview Director: identity colour picker (D-09), in the CharacterColorPanel markup. The 10 palette swatches, a
// custom colour (native picker, typing merges into one undo step) and Reset to default; every change is one
// `character` edit. A default colour (not set) explains that defaults follow cast order and a pick pins it.
import { useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { IDENTITY_PALETTE } from '../../evaluate/director/colors'
import type { ResolvedColor } from '../../evaluate/director/colors'
import { useT } from '../../locale'
import { cx } from '../common/cx'

export function IdentityColorRow({ nodeId, color, disabled }: { nodeId: string; color: ResolvedColor; disabled: boolean }) {
  const t = useT()
  const workspace = useDirectorWorkspace()
  const label = t('director.identity.undo')
  const set = (value: string | null, mergeKey?: string) =>
    workspace.apply(label, [{ op: 'character', character: { node: nodeId }, color: value }], mergeKey ? { mergeKey } : {})
  const isDefault = color.source === 'default'
  const name = t(`director.color.${color.name}`)

  return (
    <div className="t3d-char-color t3d-director-identity" data-director-identity={nodeId}>
      <label className="t3d-inspector-row">
        <span>{t('director.identity.label')}</span>
        <span
          className={cx('t3d-inspector-color', disabled && 'is-disabled')}
          title={isDefault ? t('director.identity.defaultHint') : undefined}
        >
          <span className="t3d-inspector-swatch" style={{ backgroundColor: color.hex }}>
            <input
              type="color"
              value={color.hex.toLowerCase()}
              disabled={disabled}
              aria-label={t('director.identity.custom')}
              onChange={(e) => set(e.target.value.toUpperCase(), `director-identity:${nodeId}`)}
            />
          </span>
          <em data-director-identity-name={color.name}>
            {isDefault ? t('director.identity.default', { name }) : name}
          </em>
        </span>
      </label>
      <div className="t3d-char-color-swatches">
        {IDENTITY_PALETTE.map((p) => (
          <button
            key={p.id}
            type="button"
            className={cx('t3d-char-color-chip', color.hex === p.hex && 'is-on')}
            style={{ backgroundColor: p.hex }}
            disabled={disabled}
            title={t(`director.color.${p.id}`)}
            aria-label={t(`director.color.${p.id}`)}
            data-director-swatch={p.id}
            onClick={() => {
              if (color.source !== 'set' || color.hex !== p.hex) set(p.id)
            }}
          />
        ))}
      </div>
      <div className="t3d-director-identity-foot">
        <span className="t3d-director-hint">{t('director.identity.hint')}</span>
        <button
          type="button"
          className="t3d-inspector-mini"
          disabled={disabled || isDefault}
          data-director-identity-reset=""
          onClick={() => set(null)}
        >
          {t('director.identity.reset')}
        </button>
      </div>
    </div>
  )
}
