// Topview Director: waypoint labels and handles over the 3D view (D-03, PATH-04, PATH-05). Every label of
// workspace.pathViews is projected at (x, 0.02, z) in a rAF loop (the FloatingAnchor pattern; hidden when the
// projection is not visible). Handles: drag moves the waypoint (useWaypointDrag), a click on a line inserts one and
// add-path mode appends floor clicks (useProjectedPaths). Each change is one `path` edit (05-13 pathEdits) through
// workspace.apply, so one undo step. After a change, the edit warnings and the lint issues of that path show as a
// chip on the waypoint (`director.issue.<CODE>` when the key exists, else a generic sentence).
// 05-24 (D-13, D-14): dragging the start handle moves the character's placed position (workspace.placeCharacter, one
// undo step with a move sync); right-clicking a waypoint handle opens DirectorMenu with "Add 1 s wait".
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorState, useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import { lintDirectorScene } from '../../evaluate/director/lint/lintScene'
import { addWaitSeconds, insertWaypoint, moveWaypoint, type PathEdit } from '../../evaluate/director/studio/pathEdits'
import { PATH_FLOOR_Y, secondsLabel, type PathView, type WaypointLabel } from '../../evaluate/director/studio/pathView'
import { useT } from '../../locale'
import { DirectorMenu } from './DirectorMenu'
import { WaypointHandle } from './WaypointHandle'
import { useProjectedPaths, type PathHit } from './hooks/useProjectedPaths'
import { useWaypointDrag } from './hooks/useWaypointDrag'

interface Chip {
  clipId: string
  waypointId: string
  codes: string[]
  /** the path views right after the edit; any later document change hides the chip */
  views: readonly PathView[]
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object'
const keyOf = (l: Pick<WaypointLabel, 'clipId' | 'waypointId'>, index: number) =>
  index === 0 ? `${l.clipId}:start` : `${l.clipId}:${l.waypointId}`

export function WaypointLabels({ container }: { container: HTMLElement | null }) {
  const t = useT()
  const { stage, useStore, session } = useDirector()
  const workspace = useDirectorWorkspace()
  const views = useDirectorState((w) => w.pathViews)
  const selection = useDirectorState((w) => w.selection)
  const addMode = useDirectorState((w) => w.pathMode !== null)
  const writeLocked = useStore((s) => s.writeLocked)
  const [chip, setChip] = useState<Chip | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; clipId: string; waypointId: string } | null>(null)
  const anchors = useRef(new Map<string, HTMLDivElement>())
  const canvas = useCallback(
    () => container?.querySelector<HTMLCanvasElement>('canvas.t3d-viewport-canvas') ?? null,
    [container],
  )

  /** Apply one path edit; on success show this path's edit warnings + lint issues on `waypointId`. */
  const commit = (label: string, edit: PathEdit, clipId: string, waypointId: string): boolean => {
    if (workspace.apply(label, [edit])) return false
    const codes = new Set<string>()
    for (const w of workspace.lastWarnings) {
      if (isObj(w) && w.clipId === clipId && typeof w.code === 'string') codes.add(w.code)
    }
    const doc = workspace.document
    if (doc) {
      const fcurves = session.docModel.fcurves?.encode() ?? null
      for (const issue of lintDirectorScene(doc, fcurves).issues) if (issue.clipId === clipId) codes.add(issue.code)
    }
    setChip(codes.size > 0 ? { clipId, waypointId, codes: [...codes], views: workspace.pathViews } : null)
    return true
  }

  const clipOf = (clipId: string) =>
    workspace.document?.content.timeline.animation.waypointPathClips?.find((c) => c.id === clipId) ?? null

  const { preview, onPointerDown } = useWaypointDrag({
    stage,
    canvas,
    editable: !writeLocked,
    onDrop: (d) => {
      if (d.waypointId === 'start') {
        const nodeId = views.find((v) => v.clipId === d.clipId)?.nodeId
        if (nodeId) workspace.placeCharacter(nodeId, d.x, d.z, t('director.path.undo.start'))
        return
      }
      const clip = clipOf(d.clipId)
      if (clip) commit(t('director.path.undo.move'), moveWaypoint(clip, d.waypointId, d.x, d.z), d.clipId, d.waypointId)
    },
  })

  const onInsert = (hit: PathHit) => {
    const clip = clipOf(hit.view.clipId)
    const doc = workspace.document
    if (!clip || !doc) return
    const edit = insertWaypoint(clip, hit.afterIndex, hit.x, hit.z, doc, doc.content.timeline.fps)
    if (!edit) return
    const id = edit.waypoints[hit.afterIndex + 1]?.id
    if (!id || !commit(t('director.path.undo.add'), edit, clip.id, id)) return
    workspace.select({ kind: 'waypoint', clipId: clip.id, waypointId: id })
  }

  useProjectedPaths({
    container,
    stage,
    views,
    enabled: !writeLocked,
    addMode,
    onInsert,
    onAdd: (x, z) => {
      workspace.addPathPoint(x, z, t('director.path.undo.add'))
    },
  })

  // Positions: the labels (with the dragged one at its preview point), projected every frame.
  const placed = useRef<{ key: string; x: number; z: number }[]>([])
  placed.current = views.flatMap((v) => v.labels.map((l, i) => {
    const id = i === 0 ? 'start' : l.waypointId
    const drag = preview && preview.clipId === l.clipId && preview.waypointId === id ? preview : null
    return { key: keyOf(l, i), x: drag?.x ?? l.x, z: drag?.z ?? l.z }
  }))
  useEffect(() => {
    if (!container) return
    let raf = 0
    const tick = () => {
      for (const p of placed.current) {
        const el = anchors.current.get(p.key)
        if (!el) continue
        const at = stage.projectWorldToContainer(container, p.x, PATH_FLOOR_Y, p.z)
        if (!at || !at.visible) {
          el.style.visibility = 'hidden'
        } else {
          el.style.visibility = 'visible'
          el.style.transform = `translate(${at.x}px, ${at.y}px)`
        }
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [container, stage])

  const textOf = (l: WaypointLabel, i: number) => {
    if (i === 0) return t('director.path.depart', { s: secondsLabel(l.seconds) })
    const at = t('director.path.seconds', { s: secondsLabel(l.seconds) })
    return l.waitSeconds > 0 ? `${at} · ${t('director.path.wait', { s: secondsLabel(l.waitSeconds) })}` : at
  }
  const warningOf = (l: WaypointLabel) => {
    if (!chip || chip.views !== views || chip.clipId !== l.clipId || chip.waypointId !== l.waypointId) return null
    const lines = chip.codes.map((code) => {
      const key = `director.issue.${code}`
      const text = t(key)
      return text === key ? t('director.issue.generic') : text
    })
    return { text: t('director.path.warnings', { count: String(chip.codes.length) }), detail: [...new Set(lines)].join('\n') }
  }

  return (
    <>
      {views.map((view) => view.labels.map((l, i) => {
        const key = keyOf(l, i)
        return (
          <WaypointHandle
            key={key}
            clipId={l.clipId}
            waypointId={i === 0 ? 'start' : l.waypointId}
            isStart={i === 0}
            color={view.color}
            text={textOf(l, i)}
            selected={i > 0 && selection?.kind === 'waypoint' && selection.clipId === l.clipId && selection.waypointId === l.waypointId}
            dragging={preview?.clipId === l.clipId && preview.waypointId === (i === 0 ? 'start' : l.waypointId)}
            editable={!writeLocked}
            hint={t('director.path.handleHint')}
            startHint={t('director.path.startHint')}
            warning={i > 0 ? warningOf(l) : null}
            anchorRef={(el) => {
              if (el) anchors.current.set(key, el)
              else anchors.current.delete(key)
            }}
            onPointerDown={(e) => onPointerDown(e, l.clipId, i === 0 ? 'start' : l.waypointId)}
            onContextMenu={i === 0 ? undefined : (e) => {
              e.preventDefault()
              e.stopPropagation()
              workspace.select({ kind: 'waypoint', clipId: l.clipId, waypointId: l.waypointId })
              setMenu({ x: e.clientX, y: e.clientY, clipId: l.clipId, waypointId: l.waypointId })
            }}
          />
        )
      }))}
      {menu ? (
        <DirectorMenu
          at={menu}
          onClose={() => setMenu(null)}
          items={[{
            key: 'add-wait',
            label: t('director.path.addWait'),
            disabled: writeLocked,
            run: () => {
              const clip = clipOf(menu.clipId)
              const fps = workspace.document?.content.timeline.fps
              if (!clip || !fps) return
              commit(t('director.path.undo.wait'), addWaitSeconds(clip, menu.waypointId, 1, fps), menu.clipId, menu.waypointId)
            },
          }]}
        />
      ) : null}
    </>
  )
}
