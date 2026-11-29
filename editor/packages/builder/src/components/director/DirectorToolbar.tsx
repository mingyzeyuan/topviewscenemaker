// Topview Director: Director panel toolbar. Mode switch | start, a large play / pause, end | timecode (Director
// playhead / total of the timeline frame range), the Cut / Free view toggle (05-11) | actions (05-10: notice, Snap,
// zoom, Fit; later Lines, Export) and undo / redo on the right. Play, timecode and view follow DirectorWorkspace.
// 05-17: the Lines toggle (speech bubbles and subtitles on / off, in memory) leads the actions.
// 05-18: the primary Export button (dialog: options, dry-run preview, job, result) at the right end.
// 05-21 (D-10, D-19): the icon-only undo / redo became the text-labelled GlobalUndo pair (same as the top bar).
// 05-22 (D-10, D-11, D-12): labelled cut actions right after the transport: Add shot (camera picker), Split (at the
// playhead), Delete (the selected cut), then the GlobalUndo pair moved here from the right side. Swap stays in the
// cut's right-click menu only (D-11). Each action is one workspace.apply, so one undo step.
import { useState, type ReactNode } from 'react'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorState, useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { addShotAt, cutAt, removeCut, splitAt } from '../../evaluate/director/studio/cutEdits'
import { formatTimecode } from '../../evaluate/timecode'
import { useT } from '../../locale'
import { cx } from '../common/cx'
import { Tooltip } from '../common/Tooltip'
import { FilmModeSwitch } from '../film/FilmModeSwitch'
import { IconPause, IconPlay, IconToEnd, IconToStart } from '../leftrail/icons'
import { CameraPicker } from './CameraPicker'
import { DirectorExportButton } from './ExportDialog'
import { GlobalUndo } from './GlobalUndo'
import { boundsOf, cameraNames, cutsOf } from './utils'

export function DirectorToolbar({ disabled, actions }: { disabled?: boolean; actions?: ReactNode }) {
  const t = useT()
  const { useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const doc = useStore((s) => s.doc)
  const playing = useDirectorState((w) => w.playing)
  const exporting = useStore((s) => s.exporting)
  const tl = doc?.content.timeline
  const off = disabled || !tl
  const playLabel = t(playing ? 'director.toolbar.pause' : 'director.toolbar.play')

  return (
    <div className="t3d-timeline-toolbar t3d-film-toolbar t3d-director-toolbar">
      <div className="t3d-film-toolbar-left">
        <FilmModeSwitch disabled={exporting} />
      </div>
      <div className="t3d-film-toolbar-center">
        <div className="t3d-film-transport t3d-director-transport">
          <Tooltip label={t('director.toolbar.toStart')} side="top">
            <button
              type="button"
              className="t3d-timeline-icon-btn"
              aria-label={t('director.toolbar.toStart')}
              disabled={off}
              onClick={() => tl && workspace.seek(tl.frameStart)}
            >
              <IconToStart />
            </button>
          </Tooltip>
          <Tooltip label={playLabel} side="top">
            <button
              type="button"
              className="t3d-timeline-icon-btn t3d-director-play"
              aria-label={playLabel}
              aria-pressed={playing}
              data-director-play=""
              disabled={off}
              onClick={() => workspace.togglePlay()}
            >
              {playing ? <IconPause /> : <IconPlay />}
            </button>
          </Tooltip>
          <Tooltip label={t('director.toolbar.toEnd')} side="top">
            <button
              type="button"
              className="t3d-timeline-icon-btn"
              aria-label={t('director.toolbar.toEnd')}
              disabled={off}
              onClick={() => tl && workspace.seek(tl.frameEnd)}
            >
              <IconToEnd />
            </button>
          </Tooltip>
        </div>
        <CutActions disabled={off} />
        {tl ? <DirectorTimecode frameStart={tl.frameStart} frameEnd={tl.frameEnd} fps={tl.fps} /> : null}
        <DirectorViewToggle disabled={off} />
      </div>
      <div className="t3d-film-toolbar-right">
        <div className="t3d-director-actions" data-director-actions="">
          <LinesToggle disabled={off} />
          {actions}
        </div>
        <span className="t3d-film-toolbar-divider" aria-hidden />
        <DirectorExportButton disabled={off || exporting} />
      </div>
    </div>
  )
}

/** D-10: Add shot, Split, Delete, Undo, Redo. Disabled when the action would change nothing, write-locked or exporting. */
function CutActions({ disabled }: { disabled: boolean }) {
  const t = useT()
  const { useStore } = useDirector()
  const workspace = useDirectorWorkspace()
  const doc = useStore((s) => s.doc)
  const writeLocked = useStore((s) => s.writeLocked)
  const exporting = useStore((s) => s.exporting)
  const playhead = useDirectorState((w) => w.playhead)
  const selection = useDirectorState((w) => w.selection)
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null)
  const off = disabled || !doc || writeLocked || exporting
  const cuts = cutsOf(doc)
  const bounds = boundsOf(doc)
  const cameras = [...cameraNames(doc)]
  const under = cutAt(cuts, Math.round(playhead))?.cut
  const canAdd = !off && cameras.some(([id]) => addShotAt(cuts, id, playhead, bounds).length > 0)
  const split = off ? [] : splitAt(cuts, playhead)
  const selected = selection?.kind === 'cut' ? cuts.find((c) => c.id === selection.id) : undefined

  const addShot = (cameraId: string) => {
    const now = workspace.document
    const edits = addShotAt(cutsOf(now), cameraId, workspace.playhead, boundsOf(now))
    if (edits.length > 0) workspace.apply(t('director.gesture.addShot'), edits)
  }

  return (
    <div className="t3d-director-cut-actions" data-director-cut-actions="">
      <Tooltip label={t('director.toolbar.addShotHint')} side="top">
        <button
          type="button"
          className="t3d-director-action-btn"
          data-director-action="add-shot"
          aria-haspopup="menu"
          aria-expanded={picker !== null}
          disabled={!canAdd}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setPicker({ x: r.left, y: r.bottom + 4 })
          }}
        >
          {t('director.toolbar.addShot')}
        </button>
      </Tooltip>
      <Tooltip label={t('director.toolbar.splitHint')} side="top">
        <button
          type="button"
          className="t3d-director-action-btn"
          data-director-action="split"
          disabled={split.length === 0}
          onClick={() => {
            const edits = splitAt(cutsOf(workspace.document), workspace.playhead)
            if (edits.length > 0) workspace.apply(t('director.gesture.split'), edits)
          }}
        >
          {t('director.toolbar.split')}
        </button>
      </Tooltip>
      <Tooltip label={t('director.toolbar.deleteHint')} side="top">
        <button
          type="button"
          className="t3d-director-action-btn"
          data-director-action="delete"
          disabled={off || !selected}
          onClick={() => {
            if (!selected) return
            if (!workspace.apply(t('director.gesture.delete'), removeCut(selected.id))) workspace.select(null)
          }}
        >
          {t('director.toolbar.delete')}
        </button>
      </Tooltip>
      <GlobalUndo tooltipSide="top" />
      {picker ? (
        <CameraPicker
          anchor={picker}
          cameras={cameras}
          disabledIds={under ? new Set([under.cameraNodeId]) : undefined}
          onPick={addShot}
          onClose={() => setPicker(null)}
        />
      ) : null}
    </div>
  )
}

/** Follows the Director playhead (seek, scrub, live-cut playback and the scene clock fallback). */
function DirectorTimecode({ frameStart, frameEnd, fps }: { frameStart: number; frameEnd: number; fps: number }) {
  const t = useT()
  const frame = useDirectorState((w) => w.playhead)
  const current = formatTimecode(Math.min(frameEnd, Math.max(frameStart, frame)) - frameStart, fps)
  const total = formatTimecode(frameEnd - frameStart + 1, fps)
  const full = t('director.toolbar.timecode', { current, total })
  // 05-22: a narrow toolbar (director.css container query) shows only the current time; the title keeps the total
  return (
    <span className="t3d-director-timecode" data-director-timecode="" aria-live="off" title={full}>
      <span className="t3d-director-timecode-full">{full}</span>
      <span className="t3d-director-timecode-short" aria-hidden>{current}</span>
    </span>
  )
}

/** Cut = watch through each shot's camera; Free = orbit the scene. Key C toggles it too. */
function DirectorViewToggle({ disabled }: { disabled: boolean }) {
  const t = useT()
  const workspace = useDirectorWorkspace()
  const view = useDirectorState((w) => w.view)
  return (
    <div
      className="t3d-film-mode t3d-director-view"
      role="radiogroup"
      aria-label={t('director.view.label')}
      data-director-view={view}
    >
      {(['cut', 'free'] as const).map((value) => {
        const label = t(value === 'cut' ? 'director.view.cut' : 'director.view.free')
        return (
          <Tooltip key={value} label={t(value === 'cut' ? 'director.view.cutHint' : 'director.view.freeHint')} side="top">
            <button
              type="button"
              role="radio"
              aria-label={label}
              aria-checked={view === value}
              className={cx('t3d-film-mode-btn', view === value && 'is-active')}
              disabled={disabled}
              data-director-view-option={value}
              onClick={() => workspace.setView(value)}
            >
              {label}
            </button>
          </Tooltip>
        )
      })}
    </div>
  )
}

function LinesToggle({ disabled }: { disabled: boolean }) {
  const t = useT()
  const workspace = useDirectorWorkspace()
  const on = useDirectorState((w) => w.linesVisible)
  return (
    <Tooltip label={t('director.speech.toggleHint')} side="top">
      <button
        type="button"
        className={cx('t3d-timeline-icon-btn', 't3d-director-toggle', 't3d-director-lines-toggle')}
        aria-pressed={on}
        disabled={disabled}
        data-director-lines={on ? 'on' : 'off'}
        onClick={() => workspace.setLinesVisible(!on)}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4">
          <path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" strokeLinejoin="round" />
        </svg>
        <span>{t('director.speech.toggle')}</span>
      </button>
    </Tooltip>
  )
}
