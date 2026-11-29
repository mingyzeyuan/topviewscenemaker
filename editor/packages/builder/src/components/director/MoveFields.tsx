// Topview Director: the camera-move parameters valid for a cut's move kind (MOVE_FIELD_KINDS, the CLI's own table)
// with the CLI's limits (moveValueError). A change sends the whole spec back (a `move` edit replaces the stored
// parameters wholesale); an empty field means "auto" (the compiler's default). Subject shows the identity colour.
import { useEffect, useState } from 'react'
import type { DirectorDocument } from '../../contract/types'
import { characterColors } from '../../evaluate/director/colors'
import { MOVE_FIELD_KINDS, SHOT_SIZES, moveValueError } from '../../evaluate/director/cuts'
import type { ShotMove } from '../../evaluate/director/cuts'
import { useT } from '../../locale'
import { Dropdown } from '../common/Dropdown'

type Spec = Record<string, unknown>

/** Field order in the inspector; each shows only when MOVE_FIELD_KINDS lists the cut's kind (lens: zoom on). */
const FIELDS = ['subject', 'to', 'metres', 'zoom', 'lens', 'aim', 'side', 'distance', 'direction', 'lag'] as const
const NUMBER_STEP: Record<string, number> = { metres: 0.1, lens: 1, distance: 0.1, lag: 0.05 }
const POINT = '__point'

const nodeName = (n: { id: string; name?: unknown }) => (typeof n.name === 'string' && n.name ? n.name : n.id)

export function MoveFields({ doc, kind, spec, disabled, onChange }: {
  doc: DirectorDocument
  kind: ShotMove
  spec: Spec
  disabled: boolean
  onChange: (next: Spec) => void
}) {
  const t = useT()
  const set = (key: string, value: unknown) => {
    const next: Spec = { ...spec }
    if (value === undefined) delete next[key]
    else next[key] = value
    if (next.zoom !== true) delete next.lens
    onChange(next)
  }
  const auto = { value: '', label: t('director.inspector.auto') }
  const characters = doc.content.nodes.filter((n) => n?.type === 'character')
  const colors = characterColors(doc)
  const shown = FIELDS.filter((key) => MOVE_FIELD_KINDS[key]?.includes(kind) && (key !== 'lens' || spec.zoom === true))

  const dropdown = (key: string, options: { value: string; label: string; disabled?: boolean }[], value: string) => (
    <Dropdown
      value={value}
      options={options}
      disabled={disabled}
      ariaLabel={t(`director.moveField.${key}`)}
      onChange={(next) => {
        if (next !== value) set(key, next === '' ? undefined : next)
      }}
    />
  )

  const control = (key: (typeof FIELDS)[number]) => {
    switch (key) {
      case 'subject': {
        const id = typeof spec.subject === 'string' ? spec.subject : ''
        const hex = id ? colors.get(id)?.hex : undefined
        return (
          <span className="t3d-director-subject">
            {hex ? <span className="t3d-director-color-dot" style={{ background: hex }} aria-hidden /> : null}
            {dropdown(key, [auto, ...characters.map((n) => ({ value: n.id, label: nodeName(n) }))], id)}
          </span>
        )
      }
      case 'to':
        return dropdown(key, [auto, ...SHOT_SIZES.map((s) => ({ value: s, label: t(`director.shotSize.${s}`) }))], String(spec.to ?? ''))
      case 'aim': {
        const point = spec.aim && typeof spec.aim === 'object' ? (spec.aim as { x: number; y: number; z: number }) : null
        const targets = doc.content.nodes.filter((n) => n && n.type !== 'camera' && n.type !== 'path' && n.type !== 'group')
        const options = [
          { value: '', label: t('director.inspector.none') },
          ...(point ? [{ value: POINT, label: t('director.inspector.point', { x: String(point.x), y: String(point.y), z: String(point.z) }), disabled: true }] : []),
          ...targets.map((n) => ({ value: n.id, label: nodeName(n) })),
        ]
        return dropdown(key, options, point ? POINT : String(spec.aim ?? ''))
      }
      case 'side':
        return dropdown(key, [auto, ...['behind', 'left', 'right'].map((s) => ({ value: s, label: t(`director.moveSide.${s}`) }))], String(spec.side ?? ''))
      case 'direction':
        return dropdown(key, [auto, ...['left', 'right'].map((s) => ({ value: s, label: t(`director.moveSide.${s}`) }))], String(spec.direction ?? ''))
      case 'zoom':
        return (
          <input
            type="checkbox"
            checked={spec.zoom === true}
            disabled={disabled}
            aria-label={t('director.moveField.zoom')}
            onChange={(e) => set('zoom', e.currentTarget.checked ? true : undefined)}
          />
        )
      default:
        return (
          <NumberField
            field={key}
            value={typeof spec[key] === 'number' ? (spec[key] as number) : undefined}
            disabled={disabled}
            onCommit={(value) => set(key, value)}
          />
        )
    }
  }

  return (
    <div className="t3d-director-move-fields" data-director-move-fields={kind}>
      {shown.map((key) => (
        <div key={key} className="t3d-inspector-row" data-director-move-field={key}>
          <span>{t(`director.moveField.${key}`)}</span>
          {control(key)}
        </div>
      ))}
    </div>
  )
}

/** Empty = auto (removes the field). Commits on Enter / blur after the CLI's range check; Escape restores. */
function NumberField({ field, value, disabled, onCommit }: {
  field: string
  value: number | undefined
  disabled: boolean
  onCommit: (value: number | undefined) => void
}) {
  const t = useT()
  const shown = value === undefined ? '' : String(value)
  const [text, setText] = useState(shown)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setText(shown)
    setError(null)
  }, [shown])

  const commit = () => {
    const trimmed = text.trim()
    if (trimmed === '') {
      if (value !== undefined) onCommit(undefined)
      return
    }
    const n = Number(trimmed)
    const why = moveValueError(field, n)
    if (why) {
      setError(why)
      return
    }
    setError(null)
    if (n !== value) onCommit(n)
  }

  return (
    <input
      type="number"
      className="t3d-director-field-input t3d-director-number"
      value={text}
      step={NUMBER_STEP[field] ?? 0.1}
      placeholder={t('director.inspector.auto')}
      disabled={disabled}
      aria-label={t(`director.moveField.${field}`)}
      aria-invalid={error ? true : undefined}
      title={error ?? undefined}
      onChange={(e) => setText(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setText(shown)
          setError(null)
        }
      }}
    />
  )
}
