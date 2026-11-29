// Topview Director: the export preview (EXP-05 under D-23..D-25). scene.json as a readable shot list (index, time,
// camera, size / move / angle, intent, visible characters with their identity colour dots, lines), the warnings and
// the sizes. The prompt text exists only for the h3 adapter: a monospace box with Copy, then the segment prompts
// (folded; they may carry environment-image <Picture N> tokens; the prompt style only shapes these, the bundle
// prompt is always time ranges). Rows: data-director-shot=<cutId>; segments: data-director-segment-prompt=<n>.
import { useState } from 'react'
import type { ExportPreviewView, ShotRow } from '../../evaluate/director/studio/exportView'
import { useT } from '../../locale'

export function ShotTable({ shots }: { shots: ShotRow[] }) {
  const t = useT()
  if (shots.length === 0) return <p className="t3d-director-export-empty">{t('director.export.noShots')}</p>
  const note = (shot: ShotRow) => [
    shot.size ? t(`director.shotSize.${shot.size}`) : null,
    shot.move ? t(`director.move.${shot.move}`) : null,
    shot.angle ? t(`director.shotAngle.${shot.angle}`) : null,
  ].filter(Boolean).join(' · ')
  return (
    <div className="t3d-director-export-section">
      <h3>{t('director.export.shots', { count: shots.length })}</h3>
      <table className="t3d-director-shots">
        <thead>
          <tr>
            <th>{t('director.export.colIndex')}</th>
            <th>{t('director.export.colTime')}</th>
            <th>{t('director.export.colCamera')}</th>
            <th>{t('director.export.colShot')}</th>
            <th>{t('director.export.colVisible')}</th>
            <th>{t('director.export.colLines')}</th>
          </tr>
        </thead>
        <tbody>
          {shots.map((shot) => (
            <tr key={shot.cutId} data-director-shot={shot.cutId}>
              <td>{shot.index}</td>
              <td className="t3d-director-shot-time">{shot.start}<br />{shot.end}</td>
              <td>{shot.camera}</td>
              <td>
                <div>{note(shot)}</div>
                {shot.intent ? <div className="t3d-director-shot-intent">{shot.intent}</div> : null}
              </td>
              <td>
                {shot.visible.map((v, i) => (
                  <span key={i} className="t3d-director-shot-who">
                    <span className="t3d-director-dot" style={{ background: v.color ?? 'transparent' }} aria-hidden />
                    {v.name}
                  </span>
                ))}
              </td>
              <td>
                {shot.lines.map((line, i) => (
                  <div key={i} className={`t3d-director-shot-line is-${line.kind}`}>
                    <b>{line.speaker}</b>
                    {line.voiceOver ? <em> ({t('director.export.voiceOver')})</em> : null}
                    {line.kind === 'dialogue' ? `: “${line.text}”` : `: ${line.text}`}
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function PromptBox({ text }: { text: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => setCopied(false))
  }
  return (
    <div className="t3d-director-export-section">
      <div className="t3d-director-export-head">
        <h3>{t('director.export.prompt')}</h3>
        <button type="button" className="t3d-director-export-copy" onClick={copy}>
          {copied ? t('director.export.copied') : t('director.export.copy')}
        </button>
      </div>
      <pre className="t3d-director-prompt" data-director-prompt="">{text}</pre>
    </div>
  )
}

function sizeOf(value: unknown): { w: number; h: number } | null {
  if (typeof value !== 'object' || value === null) return null
  const { width, height } = value as { width?: unknown; height?: unknown }
  return typeof width === 'number' && typeof height === 'number' ? { w: width, h: height } : null
}

export function ExportPreview({ view }: { view: ExportPreviewView }) {
  const t = useT()
  const sizes = (typeof view.sizes === 'object' && view.sizes !== null ? view.sizes : {}) as Record<string, unknown>
  const whitebox = sizeOf(sizes.whitebox)
  const segment = view.profile === 'h3' ? sizeOf(sizes.segment) : null
  return (
    <div className="t3d-director-export-preview" data-director-export-preview={view.profile}>
      <p className="t3d-director-export-meta">
        {whitebox ? t('director.export.sizes', whitebox) : null}
        {segment ? ` · ${t('director.export.segmentSize', segment)}` : null}
      </p>
      {view.warnings.length ? (
        <div className="t3d-director-export-section">
          <h3>{t('director.export.warnings', { count: view.warnings.length })}</h3>
          <ul className="t3d-director-export-warnings">
            {view.warnings.map((w, i) => (
              <li key={i} data-director-export-warning={w.code}><code>{w.code}</code> {w.message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <ShotTable shots={view.shots} />
      {view.prompt !== null ? <PromptBox text={view.prompt} /> : null}
      {view.segments.length ? (
        <details className="t3d-director-export-section t3d-director-segments">
          <summary>{t('director.export.segments', { count: view.segments.length })}</summary>
          {view.segments.map((s) => (
            <div key={s.index}>
              <h4>{t('director.export.segment', { n: s.index })}</h4>
              <pre className="t3d-director-prompt" data-director-segment-prompt={s.index}>{s.prompt}</pre>
            </div>
          ))}
        </details>
      ) : null}
    </div>
  )
}
