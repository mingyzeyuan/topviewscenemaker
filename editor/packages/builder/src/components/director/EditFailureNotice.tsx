// Topview Director: the last refused Director edit, in the toolbar. `director.error.<code>` when the key exists, else
// a generic sentence; the edit core's raw message in the tooltip. Cleared by the next successful edit (apply()).
import { useDirectorState } from '../../bridge/useDirectorWorkspace'
import { useT } from '../../locale'
import { Tooltip } from '../common/Tooltip'

export function EditFailureNotice() {
  const t = useT()
  const failure = useDirectorState((w) => w.lastFailure)
  if (!failure) return null
  const key = `director.error.${failure.code}`
  const text = t(key)
  return (
    <Tooltip label={failure.message} side="top">
      <span className="t3d-director-notice" role="status" data-director-failure={failure.code}>
        {text === key ? t('director.error.generic') : text}
      </span>
    </Tooltip>
  )
}
