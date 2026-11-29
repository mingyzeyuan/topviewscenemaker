// Topview Director: the finished export (D-06). The whitebox player (served with Range by the Studio file route),
// the review sheets, the environment images, the shot list and, for h3 only, the prompt text, plus the export id
// and folder. Files come from the host file URL (paths relative to `.topview-3d/`). Open folder is in the footer.
import type { ExportResultView } from '../../evaluate/director/studio/exportView'
import { useT } from '../../locale'
import { PromptBox, ShotTable } from './ExportPreview'

function Thumbs({ title, files, fileUrl, kind }: {
  title: string
  files: string[]
  fileUrl: (rel: string) => string
  kind: 'sheet' | 'plate'
}) {
  if (files.length === 0) return null
  return (
    <div className="t3d-director-export-section">
      <h3>{title}</h3>
      <div className={`t3d-director-export-thumbs is-${kind}`}>
        {files.map((file) => {
          const url = fileUrl(file)
          const name = file.split('/').pop() ?? file
          return (
            <a key={file} href={url} target="_blank" rel="noreferrer" title={name} data-director-export-file={kind}>
              <img src={url} alt={name} loading="lazy" />
            </a>
          )
        })}
      </div>
    </div>
  )
}

export function ExportResult({ view, elapsed, fileUrl }: {
  view: ExportResultView
  elapsed: string
  fileUrl: (rel: string) => string
}) {
  const t = useT()
  const size = view.whiteboxSize
  return (
    <div className="t3d-director-export-result" data-director-export-result={view.exportId}>
      <p className="t3d-director-export-meta">
        {t('director.export.doneIn', { id: view.exportId, time: elapsed })}
        {size ? ` · ${t('director.export.sizes', { w: size.width, h: size.height })}` : null}
      </p>
      <p className="t3d-director-export-meta t3d-director-export-path" title={view.exportDir}>{view.exportDir}</p>
      {view.whitebox ? (
        <div className="t3d-director-export-section">
          <h3>{t('director.export.whitebox')}</h3>
          <video
            className="t3d-director-export-video"
            src={fileUrl(view.whitebox)}
            controls
            preload="metadata"
            data-director-whitebox=""
          />
        </div>
      ) : null}
      <Thumbs title={t('director.export.sheets')} files={view.sheets} fileUrl={fileUrl} kind="sheet" />
      <Thumbs title={t('director.export.environment')} files={view.plates} fileUrl={fileUrl} kind="plate" />
      <ShotTable shots={view.shots} />
      {view.prompt !== null ? <PromptBox text={view.prompt} /> : null}
    </div>
  )
}
