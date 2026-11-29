// Topview Director: line inspector (D-04, SCRP-03). Text (typing merges into one undo step per line), tone, and for
// dialogue the addressee (characters only) and voice-over; start / end frames (clamped to the lane's free gap by
// trimLine) and delete. Every change is one `line` / `line-remove` edit built by lineEdits.ts, which resends the
// tone, addressee and voice-over the change does not touch.
import { useEffect, useState } from 'react'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import type { ScriptClip } from '../../contract/types'
import { removeLine, trimLine, updateLine, type LinePatch } from '../../evaluate/director/studio/lineEdits'
import { useT } from '../../locale'
import { Dropdown } from '../common/Dropdown'
import { FrameRangeRow } from '../inspector/FrameRangeRow'
import { InspectorSection, ToggleRow } from '../inspector/PosePanel'

const nameOf = (node: { id: string; name?: unknown } | undefined, fallback: string) =>
  typeof node?.name === 'string' && node.name ? node.name : fallback

export function LineInspector({ clip }: { clip: ScriptClip }) {
  const t = useT()
  const { useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const doc = useStore((s) => s.doc)
  const writeLocked = useStore((s) => s.writeLocked)
  const exporting = useStore((s) => s.exporting)
  const [text, setText] = useState(clip.text)
  const [tone, setTone] = useState(clip.tone ?? '')
  useEffect(() => setText(clip.text), [clip.id, clip.text])
  useEffect(() => setTone(clip.tone ?? ''), [clip.id, clip.tone])
  if (!doc) return null

  const off = writeLocked || exporting
  const dialogue = clip.kind === 'dialogue'
  const nodes = doc.content.nodes
  const speaker = nameOf(nodes.find((n) => n?.id === clip.target.nodeId), clip.target.nodeId)
  const offscreen = (clip as ScriptClip & { director?: { offscreen?: unknown } }).director?.offscreen === true
  const fps = doc.content.timeline.fps
  const edit = (patch: LinePatch, mergeKey?: string) =>
    workspace.apply(t('director.line.undo.edit'), [updateLine(clip, patch)], mergeKey ? { mergeKey } : {})
  const addressees = [
    { value: '', label: t('director.line.nobody') },
    ...nodes
      .filter((n) => n?.type === 'character' && n.id !== clip.target.nodeId)
      .map((n) => ({ value: n.id, label: nameOf(n, n.id) })),
  ]

  return (
    <div className="t3d-inspector t3d-director-line-inspector" data-director-line-inspector={clip.id}>
      <div className="t3d-inspector-title">
        <span className="t3d-inspector-title-text">
          {t(dialogue ? 'director.line.titleDialogue' : 'director.line.titleAction', { name: speaker })}
        </span>
      </div>
      <InspectorSection title={t(`director.line.${clip.kind}`)} collapsible={false}>
        <label className="t3d-director-intent">
          <span>{t('director.line.text')}</span>
          <textarea
            className="t3d-director-field-input"
            rows={3}
            value={text}
            disabled={off}
            aria-invalid={text.trim() === '' || undefined}
            data-director-line-text=""
            onChange={(e) => {
              const next = e.currentTarget.value
              setText(next)
              if (next.trim() !== '') edit({ text: next }, `director-line-text:${clip.id}`)
            }}
          />
        </label>
        <label className="t3d-director-intent">
          <span>{t('director.line.tone')}</span>
          <input
            className="t3d-director-field-input"
            value={tone}
            disabled={off}
            placeholder={t('director.line.tonePlaceholder')}
            data-director-line-tone=""
            onChange={(e) => {
              const next = e.currentTarget.value
              setTone(next)
              edit({ tone: next.trim() === '' ? null : next }, `director-line-tone:${clip.id}`)
            }}
          />
        </label>
        {dialogue ? (
          <>
            <div className="t3d-inspector-row">
              <span>{t('director.line.to')}</span>
              <Dropdown
                value={clip.addressee ?? ''}
                options={addressees}
                disabled={off}
                ariaLabel={t('director.line.to')}
                onChange={(to) => {
                  if (to !== (clip.addressee ?? '')) edit({ to: to || null })
                }}
              />
            </div>
            <ToggleRow
              label={t('director.line.voiceOver')}
              helpText={t('director.line.voiceOverHint')}
              checked={offscreen}
              disabled={off}
              onChange={(next) => edit({ offscreen: next })}
            />
          </>
        ) : null}
      </InspectorSection>
      <InspectorSection title={t('director.line.timing')} collapsible={false}>
        <FrameRangeRow
          start={clip.frameStart}
          end={clip.frameEnd}
          startReadOnly={off}
          endReadOnly={off}
          onStart={(n) => workspace.apply(t('director.line.undo.trim'), [trimLine(doc, clip, 'start', n)], { mergeKey: `director-line-range:${clip.id}` })}
          onEnd={(n) => workspace.apply(t('director.line.undo.trim'), [trimLine(doc, clip, 'end', n)], { mergeKey: `director-line-range:${clip.id}` })}
          deleteLabel={t('director.line.undo.delete')}
          onDelete={off ? undefined : () => {
            if (!workspace.apply(t('director.line.undo.delete'), [removeLine(clip.id)])) workspace.select(null)
          }}
        />
        <div className="t3d-director-hint">
          {t('director.line.seconds', {
            start: (clip.frameStart / fps).toFixed(2),
            end: ((clip.frameEnd + 1) / fps).toFixed(2),
          })}
        </div>
      </InspectorSection>
    </div>
  )
}
