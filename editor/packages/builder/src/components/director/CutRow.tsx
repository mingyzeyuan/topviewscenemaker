// Topview Director: the cut row (D-02). One block per cut of the active list (index, camera name, size · move
// label), hatched spans no cut covers, a handle on every boundary between two cuts. Click a cut = select it and seek
// to its start; drag a handle = move the boundary; right-click = Split here / Swap camera with next / Delete.
// 05-22 (D-12): a + button on top of every boundary opens the camera picker and inserts a short cut at the start of
// the following cut (insertBetween), then selects it; the boundary drag still works below the button.
// 05-23 (D-15): the size and move icon became one "size · move" label button; clicking it selects the cut (which
// opens the right panel) and opens ShotMenu to change either as one undo step. Write-locked: label only, no menu.
import { useEffect, useRef, useState } from 'react'
import { insertBetween, removeCut, splitAt, swapWithNext } from '../../evaluate/director/studio/cutEdits'
import { uncoveredSpans } from '../../evaluate/director/studio/layout'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { CameraPicker } from './CameraPicker'
import { LEFT_W, ROW_HEIGHTS } from './constants'
import { useCutDrag } from './hooks/useCutDrag'
import { ShotMenu } from './ShotMenu'
import type { TrackCtx } from './types'
import { cutsOf } from './utils'

interface Menu {
  x: number
  y: number
  index: number
  frame: number
}

export function CutRow({ ctx, selectedId }: { ctx: TrackCtx; selectedId: string | null }) {
  const t = useT()
  const trackRef = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [insert, setInsert] = useState<{ index: number; x: number; y: number } | null>(null)
  const [shotMenu, setShotMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const { layout, cuts, workspace } = ctx
  const menuCut = shotMenu ? cuts.find((c) => c.id === shotMenu.id) : undefined
  const spans = uncoveredSpans(ctx.doc)
  const fps = ctx.doc.content.timeline.fps
  const cameras = [...ctx.cameraNames]
  /** cameras the + after cut `index` cannot insert (next cut's camera, or the next cut too short for any) */
  const blocked = (index: number) => new Set(cameras.filter(([id]) => insertBetween(cuts, index, id, fps).length === 0).map(([id]) => id))

  const insertCut = (index: number, cameraId: string) => {
    const before = cutsOf(workspace.document)
    const edits = insertBetween(before, index, cameraId, fps)
    if (edits.length === 0 || workspace.apply(t('director.gesture.insertCut'), edits)) return
    const start = before[index + 1].sourceFrameStart
    const added = cutsOf(workspace.document).find((c) => c.sourceFrameStart === start)
    if (added) workspace.select({ kind: 'cut', id: added.id })
  }

  return (
    <div className="t3d-director-row" style={{ height: ROW_HEIGHTS.cut }}>
      <div className="t3d-director-row-name" style={{ width: LEFT_W }}>{t('director.timeline.cuts')}</div>
      <div ref={trackRef} className="t3d-director-row-track" style={{ width: ctx.trackWidth }} data-director-cut-row="">
        {spans.map((s) => (
          <div
            key={`gap-${s.start}`}
            className="t3d-director-uncovered"
            title={t('director.timeline.uncovered')}
            style={{ left: layout.frameToX(s.start), width: layout.frameToX(s.end + 1) - layout.frameToX(s.start) }}
          />
        ))}
        {cuts.length === 0 ? <div className="t3d-director-empty">{t('director.timeline.noCuts')}</div> : null}
        {cuts.map((cut, i) => {
          const size = cut.director?.shot?.size
          const move = cut.director?.shot?.move ?? 'static'
          const shotLabel = `${size ? t(`director.shotSize.${size}`) : t('director.inspector.unset')} · ${t(`director.move.${move}`)}`
          const name = ctx.cameraNames.get(cut.cameraNodeId) ?? cut.cameraNodeId
          const left = layout.frameToX(cut.sourceFrameStart)
          return (
            <div
              key={cut.id}
              className={cx('t3d-director-cut', cut.id === selectedId && 'is-selected')}
              style={{ left: left + 1, width: Math.max(2, layout.frameToX(cut.sourceFrameEnd + 1) - left - 2) }}
              title={`${i + 1}. ${name}`}
              data-director-cut={cut.id}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                workspace.select({ kind: 'cut', id: cut.id })
                workspace.seek(cut.sourceFrameStart)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                if (ctx.locked) return
                const x = e.clientX - (trackRef.current?.getBoundingClientRect().left ?? 0)
                workspace.select({ kind: 'cut', id: cut.id })
                setMenu({ x: e.clientX, y: e.clientY, index: i, frame: layout.xToFrame(x) })
              }}
            >
              <span className="t3d-director-cut-index">{i + 1}</span>
              <span className="t3d-director-cut-name">{name}</span>
              <button
                type="button"
                className="t3d-director-cut-shot"
                title={ctx.locked ? shotLabel : `${shotLabel} · ${t('director.timeline.shotLabelHint')}`}
                data-director-cut-shot={cut.id}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  if (ctx.locked) return
                  const r = e.currentTarget.getBoundingClientRect()
                  setShotMenu({ id: cut.id, x: r.left, y: r.bottom + 4 })
                }}
              >
                {shotLabel}
              </button>
            </div>
          )
        })}
        {cuts.slice(0, -1).map((cut, i) => (
          <BoundaryHandle key={`b-${cut.id}`} ctx={ctx} index={i} trackEl={() => trackRef.current} />
        ))}
        {cuts.slice(0, -1).map((cut, i) => (
          <button
            key={`i-${cut.id}`}
            type="button"
            className="t3d-director-insert"
            style={{ left: layout.frameToX(cut.sourceFrameEnd + 1) }}
            aria-label={t('director.timeline.insertCut')}
            title={t('director.timeline.insertCut')}
            data-director-insert={i}
            disabled={ctx.locked || blocked(i).size === cameras.length}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setInsert({ index: i, x: r.left, y: r.bottom + 4 })
            }}
          >
            +
          </button>
        ))}
      </div>
      {menu ? <CutMenu ctx={ctx} menu={menu} onClose={() => setMenu(null)} /> : null}
      {insert ? (
        <CameraPicker
          anchor={insert}
          cameras={cameras}
          disabledIds={blocked(insert.index)}
          onPick={(id) => insertCut(insert.index, id)}
          onClose={() => setInsert(null)}
        />
      ) : null}
      {shotMenu && menuCut ? <ShotMenu anchor={shotMenu} cut={menuCut} onClose={() => setShotMenu(null)} /> : null}
    </div>
  )
}

function BoundaryHandle({ ctx, index, trackEl }: { ctx: TrackCtx; index: number; trackEl: () => HTMLElement | null }) {
  const drag = useCutDrag(ctx, index, trackEl)
  const edge = drag.preview ?? ctx.cuts[index].sourceFrameEnd + 1
  return (
    <div
      className={cx('t3d-director-boundary', drag.preview !== null && 'is-dragging')}
      style={{ left: ctx.layout.frameToX(edge) }}
      data-director-boundary={index}
      onPointerDown={ctx.locked ? undefined : drag.onPointerDown}
    />
  )
}

function CutMenu({ ctx, menu, onClose }: { ctx: TrackCtx; menu: Menu; onClose: () => void }) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const { cuts, workspace } = ctx
  const cut = cuts[menu.index]

  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [onClose])

  if (!cut) return null
  const split = splitAt(cuts, menu.frame)
  const swap = swapWithNext(cuts, menu.index)
  const run = (label: string, edits: ReturnType<typeof removeCut>) => {
    onClose()
    if (edits.length > 0) workspace.apply(label, edits)
  }
  const items = [
    { key: 'split', label: t('director.menu.split'), edits: split, gesture: t('director.gesture.split') },
    { key: 'swap', label: t('director.menu.swap'), edits: swap, gesture: t('director.gesture.swap') },
    { key: 'delete', label: t('director.menu.delete'), edits: removeCut(cut.id), gesture: t('director.gesture.delete') },
  ]
  return (
    <div ref={ref} className="t3d-dropdown-menu t3d-director-menu" role="menu" style={{ left: menu.x, top: menu.y }}>
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          className="t3d-dropdown-option"
          disabled={item.edits.length === 0}
          data-director-menu={item.key}
          onClick={() => run(item.gesture, item.edits)}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
