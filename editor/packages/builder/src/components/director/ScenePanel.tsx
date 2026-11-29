// Topview Director: the left scene panel while the Director is active (D-07, PANL-01), in the upstream left slot
// (.t3d-leftrail* styles, usePanelResize, the library's open / width store fields). Scene name (or the draft id)
// and setting text, an "Asset library" link back to Scene mode, the cast (CastList: thumbnails, identity colours,
// reference drop), the reference inbox (InboxStrip, CLI projects only, 08-05) and the 动线 / 机位 / 剧本 tabs (ItemTabs)
// that jump to their items. 09-04: Save as template / Insert template next to the library link (CLI projects).
// 09-06: both moved below the title row, one full-width line each, so the title and their notices never overlap.
import { useMemo, useRef } from 'react'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { characterColors } from '../../evaluate/director/colors'
import { scenePanelData } from '../../evaluate/director/studio/scenePanel'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { Tooltip } from '../common/Tooltip'
import { usePanelResize } from '../leftrail/hooks/usePanelResize'
import { IconChevron } from '../leftrail/icons'
import { CastList } from './CastList'
import { useRefDrop } from './hooks/useRefDrop'
import { InboxStrip } from './InboxStrip'
import { ItemTabs } from './ItemTabs'
import { TemplateInsertButton } from './TemplateInsertButton'
import { TemplateSaveButton } from './TemplateSaveButton'

export function ScenePanel() {
  const t = useT()
  const { useStore, session } = useDirector()
  const workspace = useDirectorWorkspace()
  const doc = useStore((s) => s.doc)
  const draftId = useStore((s) => s.draftId)
  const open = useStore((s) => s.libraryOpen)
  const width = useStore((s) => s.libraryContentWidth)
  const writeLocked = useStore((s) => s.writeLocked)
  const exporting = useStore((s) => s.exporting)
  const { toggleLibrary, setLibraryContentWidth } = useStore()
  const contentRef = useRef<HTMLDivElement>(null)
  const { onPointerDown } = usePanelResize(contentRef, width, open, setLibraryContentWidth)
  const drop = useRefDrop()
  const data = useMemo(
    () => (doc ? scenePanelData(doc, session.docModel.fcurves?.encode() ?? null) : null),
    [doc, session],
  )
  const colors = useMemo(() => (doc ? characterColors(doc) : new Map()), [doc])
  if (!doc || !data) return null

  return (
    <div className="t3d-leftrail-slot">
      <div className="t3d-leftrail t3d-director-scene">
        <div
          ref={contentRef}
          className={cx('t3d-leftrail-content', 't3d-director-scene-content', !open && 'is-collapsed')}
          data-director-scene-panel=""
        >
          <div className="t3d-director-scene-head">
            <div className="t3d-leftrail-pane-title" title={data.name ?? draftId}>{data.name ?? draftId}</div>
            <button
              type="button"
              className="t3d-director-scene-link"
              data-director-library=""
              onClick={() => workspace.leave('scene')}
            >
              {t('director.scene.library')}
            </button>
          </div>
          <div className="t3d-director-scene-actions">
            <TemplateSaveButton variant="panel" />
            <TemplateInsertButton variant="panel" />
          </div>
          <p className={cx('t3d-director-scene-setting', !data.setting && 'is-empty')}>
            {data.setting ?? t('director.scene.noSetting')}
          </p>
          <div className="t3d-director-scene-section">{t('director.scene.cast')}</div>
          <CastList cast={data.cast} colors={colors} drop={drop} locked={writeLocked || exporting} />
          <InboxStrip />
          <ItemTabs data={data} fps={doc.content.timeline.fps} colorOf={(id) => colors.get(id)?.hex ?? '#9A9A9A'} />
        </div>
        {open ? (
          <>
            <div
              className="t3d-leftrail-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label={t('library.resizeLeftPanel')}
              onPointerDown={onPointerDown}
            />
            <Tooltip label={t('library.collapseContent')} side="right">
              <button type="button" className="t3d-leftrail-collapse" onClick={toggleLibrary}>
                <IconChevron className="t3d-leftrail-chevron-icon" />
              </button>
            </Tooltip>
          </>
        ) : (
          <Tooltip label={t('library.expandContent')} side="right">
            <button type="button" className="t3d-leftrail-expand" onClick={toggleLibrary}>
              <IconChevron className="t3d-leftrail-chevron-expand" />
            </button>
          </Tooltip>
        )}
      </div>
    </div>
  )
}
