// Topview Director: bottom Director panel. Same height / collapse wrapper as the scene timeline (timelineOpen,
// timelineHeight); the toolbar, then a scrollable body: the cut editor (05-10) = seconds ruler, the cut row on top,
// a "Cameras" group with one lane per camera, and one playhead over all rows. Zoom and Snap are panel state.
// 05-15: a "Cast" group with one lane per character (identity chip, name, path row with draggable waypoint markers).
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorState, useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { characterColors } from '../../evaluate/director/colors'
import { cameraLaneRanges, timelineLayout } from '../../evaluate/director/studio/layout'
import { useT } from '../../locale'
import { clampTimelineHeight } from '../../stores/EditorStore'
import { nodeIdsOf } from '../../stores/nodeSelection'
import { cx } from '../common/cx'
import { RangeSlider } from '../common/RangeSlider'
import { Tooltip } from '../common/Tooltip'
import { IconFit } from '../film/icons'
import { useVerticalResize } from '../leftrail/hooks/usePanelResize'
import { IconChevron, IconSnapMagnet } from '../leftrail/icons'
import { CameraLane } from './CameraLane'
import { CharacterLane, type CastMember } from './CharacterLane'
import { LEFT_W, ROW_HEIGHTS, TRACK_INSET } from './constants'
import { CutRow } from './CutRow'
import { DirectorPlayhead } from './DirectorPlayhead'
import { DirectorRuler } from './DirectorRuler'
import { DirectorToolbar } from './DirectorToolbar'
import { EditFailureNotice } from './EditFailureNotice'
import type { TrackCtx } from './types'
import { boundsOf, cameraNames, cutsOf } from './utils'

const ZOOM_MAX = 16

export function DirectorPanel() {
  const t = useT()
  const { useStore } = useDirector()
  const doc = useStore((s) => s.doc)
  const open = useStore((s) => s.timelineOpen)
  const height = useStore((s) => s.timelineHeight)
  const toggleTimeline = useStore((s) => s.toggleTimeline)
  const setTimelineHeight = useStore((s) => s.setTimelineHeight)
  const { onPointerDown } = useVerticalResize(height, open, setTimelineHeight, clampTimelineHeight)
  const [zoom, setZoom] = useState(1)
  const [snap, setSnap] = useState(true)
  const bodyRef = useRef<HTMLDivElement>(null)

  const actions = doc ? (
    <>
      <EditFailureNotice />
      <Tooltip label={t('director.toolbar.snap')} side="top">
        <button
          type="button"
          className="t3d-timeline-icon-btn t3d-director-toggle"
          aria-label={t('director.toolbar.snap')}
          aria-pressed={snap}
          data-director-snap=""
          onClick={() => setSnap(!snap)}
        >
          <IconSnapMagnet />
        </button>
      </Tooltip>
      <RangeSlider
        className="t3d-director-zoom"
        aria-label={t('director.toolbar.zoom')}
        value={zoom}
        min={1}
        max={ZOOM_MAX}
        step={0.25}
        onChange={(e) => setZoom(Number(e.currentTarget.value))}
      />
      <Tooltip label={t('director.toolbar.fit')} side="top">
        <button
          type="button"
          className="t3d-timeline-icon-btn"
          aria-label={t('director.toolbar.fit')}
          onClick={() => {
            setZoom(1)
            bodyRef.current?.scrollTo({ left: 0 })
          }}
        >
          <IconFit />
        </button>
      </Tooltip>
    </>
  ) : null

  return (
    <div
      className={cx('t3d-timeline', 't3d-film-panel', 't3d-director-panel', !open && 'is-collapsed')}
      data-director-panel=""
      data-tutorial-anchor="timeline"
      style={{ ['--t3d-timeline-height' as string]: `${height}px` }}
    >
      <Tooltip label={open ? t('timeline.collapse') : t('timeline.expand')} side="top">
        <button type="button" className="t3d-timeline-fold" onClick={toggleTimeline}>
          <IconChevron className="t3d-timeline-fold-icon" />
        </button>
      </Tooltip>
      {open ? (
        <div
          className="t3d-timeline-resize"
          role="separator"
          aria-orientation="horizontal"
          aria-label={t('timeline.resize')}
          onPointerDown={onPointerDown}
        />
      ) : null}
      <DirectorToolbar disabled={!doc} actions={actions} />
      {open ? (
        doc ? (
          <div ref={bodyRef} className="t3d-director-body" data-director-body="">
            <CutEditor zoom={zoom} snap={snap} bodyRef={bodyRef} />
          </div>
        ) : (
          <div className="t3d-director-loading" role="status">{t('common.loading')}</div>
        )
      ) : null}
    </div>
  )
}

function useWidth(ref: { current: HTMLElement | null }): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setWidth(el.clientWidth)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}

function CutEditor({ zoom, snap, bodyRef }: { zoom: number; snap: boolean; bodyRef: { current: HTMLDivElement | null } }) {
  const t = useT()
  const { useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const doc = useStore((s) => s.doc)
  const writeLocked = useStore((s) => s.writeLocked)
  const exporting = useStore((s) => s.exporting)
  const playhead = useDirectorState((w) => w.playhead)
  const selection = useDirectorState((w) => w.selection)
  const nodeSelection = useStore((s) => s.selection)
  const [camerasOpen, setCamerasOpen] = useState(true)
  const [castOpen, setCastOpen] = useState(true)
  const width = useWidth(bodyRef)
  if (!doc) return null

  const bounds = boundsOf(doc)
  const avail = Math.max(240, width - LEFT_W)
  const layout = timelineLayout({ first: bounds.first, last: bounds.last, widthPx: avail, zoom, insetPx: TRACK_INSET })
  const ctx: TrackCtx = {
    doc,
    workspace,
    layout,
    bounds,
    trackWidth: Math.ceil(layout.frameToX(bounds.last + 1) + TRACK_INSET),
    cuts: cutsOf(doc),
    cameraNames: cameraNames(doc),
    playhead,
    snap,
    locked: writeLocked || exporting,
  }
  const lanes = cameraLaneRanges(doc)
  const selectedId = selection?.kind === 'cut' ? selection.id : null
  const colors = characterColors(doc)
  const cast: CastMember[] = doc.content.nodes
    .filter((n) => n?.type === 'character')
    .map((n) => ({
      nodeId: n.id,
      name: typeof n.name === 'string' && n.name ? n.name : n.id,
      color: colors.get(n.id)?.hex ?? '#9A9A9A',
    }))
  const paths = doc.content.timeline.animation.waypointPathClips ?? []
  const selectedNodes = new Set(nodeIdsOf(nodeSelection))

  return (
    <div className={cx('t3d-director-grid', ctx.locked && 't3d-director-locked')} style={{ width: LEFT_W + ctx.trackWidth }}>
      <DirectorRuler ctx={ctx} fps={doc.content.timeline.fps} />
      <CutRow ctx={ctx} selectedId={selectedId} />
      <div
        className={cx('t3d-director-row', 't3d-director-group', !camerasOpen && 'is-collapsed')}
        style={{ height: ROW_HEIGHTS.group }}
        role="button"
        aria-expanded={camerasOpen}
        onClick={() => setCamerasOpen(!camerasOpen)}
      >
        <div className="t3d-director-row-name" style={{ width: LEFT_W }}>
          <IconChevron className="t3d-director-twisty" />
          {t('director.timeline.cameras')}
        </div>
        <div className="t3d-director-row-track" style={{ width: ctx.trackWidth }}>
          {lanes.length === 0 ? <div className="t3d-director-empty">{t('help.needCamera')}</div> : null}
        </div>
      </div>
      {camerasOpen ? lanes.map((lane) => <CameraLane key={lane.cameraId} ctx={ctx} lane={lane} selectedId={selectedId} />) : null}
      <GroupRow ctx={ctx} label={t('director.timeline.cast')} open={castOpen} onToggle={() => setCastOpen(!castOpen)}>
        {cast.length === 0 ? <div className="t3d-director-empty">{t('director.timeline.noCharacters')}</div> : null}
      </GroupRow>
      {castOpen
        ? cast.map((member) => (
          <CharacterLane
            key={member.nodeId}
            ctx={ctx}
            member={member}
            clip={paths.find((c) => c?.target?.nodeId === member.nodeId) ?? null}
            selection={selection}
            nodeSelected={selectedNodes.has(member.nodeId)}
          />
        ))
        : null}
      <DirectorPlayhead ctx={ctx} />
    </div>
  )
}

function GroupRow({ ctx, label, open, onToggle, children }: {
  ctx: TrackCtx
  label: string
  open: boolean
  onToggle: () => void
  children?: ReactNode
}) {
  return (
    <div
      className={cx('t3d-director-row', 't3d-director-group', !open && 'is-collapsed')}
      style={{ height: ROW_HEIGHTS.group }}
      role="button"
      aria-expanded={open}
      onClick={onToggle}
    >
      <div className="t3d-director-row-name" style={{ width: LEFT_W }}>
        <IconChevron className="t3d-director-twisty" />
        {label}
      </div>
      <div className="t3d-director-row-track" style={{ width: ctx.trackWidth }}>{children}</div>
    </div>
  )
}
