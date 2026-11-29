// Topview Director: export options (D-06). Profile (neutral generic by default, or the h3 adapter) and the main
// options: figures, environment-image rule, size; h3 adds segment grouping, segment maximum, prompt language and
// prompt style. '' = the profile's default (the flag is left out). Every row carries
// data-director-export-option=<key> for the smoke; values are the CLI's choices (05-09 exportArgs whitelist).
// 10-02 (D-08): a Props row (textured / clay) right after figures in both profiles.
import type { DirectorExportOptions } from '../../host/directorHost'
import { useT } from '../../locale'
import { Dropdown } from '../common/Dropdown'

type Key = 'profile' | 'figures' | 'props' | 'plates' | 'shortSide' | 'group' | 'max' | 'lang' | 'promptStyle'

const CHOICES: Record<Key, string[]> = {
  profile: ['generic', 'h3'],
  figures: ['', 'proxy', 'mannequin'],
  props: ['', 'textured', 'clay'],
  plates: ['', 'auto', 'first', 'none', 'anchor'],
  shortSide: ['', '256', '512', '768', '1080'],
  group: ['', 'cuts', 'scene'],
  max: ['', '5s', '8s', '10s'],
  lang: ['', 'en', 'zh'],
  promptStyle: ['', 'ranges', 'h3-shots'],
}

export function ExportOptions({ options, disabled, onChange }: {
  options: DirectorExportOptions
  disabled: boolean
  onChange: (patch: Partial<DirectorExportOptions>) => void
}) {
  const t = useT()
  const label = (key: Key, value: string): string => {
    if (value === '') return t('director.export.default')
    switch (key) {
      case 'profile': return t(value === 'h3' ? 'director.export.profileH3' : 'director.export.profileGeneric')
      case 'figures': return t(value === 'proxy' ? 'director.export.figuresProxy' : 'director.export.figuresMannequin')
      case 'props': return t(value === 'clay' ? 'director.export.propsClay' : 'director.export.propsTextured')
      case 'plates': return t(`director.export.platesOption.${value}`)
      case 'shortSide': return t('director.export.sizePx', { n: value })
      case 'group': return t(value === 'cuts' ? 'director.export.groupCuts' : 'director.export.groupScene')
      case 'max': return t('director.export.maxSeconds', { n: value.replace(/s$/, '') })
      case 'lang': return t(value === 'zh' ? 'director.export.langZh' : 'director.export.langEn')
      default: return t(value === 'h3-shots' ? 'director.export.styleShots' : 'director.export.styleRanges')
    }
  }
  const titles: Record<Key, string> = {
    profile: t('director.export.profile'),
    figures: t('director.export.figures'),
    props: t('director.export.props'),
    plates: t('director.export.plates'),
    shortSide: t('director.export.size'),
    group: t('director.export.group'),
    max: t('director.export.max'),
    lang: t('director.export.lang'),
    promptStyle: t('director.export.promptStyle'),
  }
  const h3 = options.profile === 'h3'
  const keys: Key[] = h3
    ? ['profile', 'figures', 'props', 'plates', 'shortSide', 'group', 'max', 'lang', 'promptStyle']
    : ['profile', 'figures', 'props', 'plates', 'shortSide']
  const valueOf = (key: Key): string => {
    const value = options[key]
    return value === undefined ? '' : String(value)
  }
  const set = (key: Key, value: string) => {
    if (key === 'shortSide') onChange({ shortSide: value === '' ? undefined : Number(value) })
    else onChange({ [key]: value === '' ? undefined : value } as Partial<DirectorExportOptions>)
  }

  return (
    <div className="t3d-director-export-options">
      {keys.map((key) => (
        <label key={key} className="t3d-director-export-option" data-director-export-option={key}>
          <span>{titles[key]}</span>
          <Dropdown
            value={valueOf(key)}
            options={CHOICES[key].map((value) => ({ value, label: label(key, value) }))}
            onChange={(value) => set(key, value)}
            disabled={disabled}
            ariaLabel={titles[key]}
          />
        </label>
      ))}
      {h3 ? <p className="t3d-director-export-note">{t('director.export.h3Note')}</p> : null}
    </div>
  )
}
