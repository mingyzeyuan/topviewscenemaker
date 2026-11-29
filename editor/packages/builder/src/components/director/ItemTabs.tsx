// Topview Director: the 动线 / 机位 / 剧本 tabs of the scene panel (D-07, PANL-01). Each tab lists its items from
// scenePanelData; a click selects the item (character or camera node, cut, line) and moves the playhead to its
// start. DOM hooks: data-director-tab=<paths|cameras|script>, data-director-item=<kind>:<id>.
import { useState } from 'react'
import type { ReactNode } from 'react'
import { useDirector } from '../../bridge/DirectorContext'
import { useDirectorWorkspace } from '../../bridge/useDirectorWorkspace'
import type { JumpTarget, ScenePanelData } from '../../evaluate/director/studio/scenePanel'
import { framesToSeconds } from '../../evaluate/timecode'
import { useT } from '../../locale'
import { buildNodeSelection } from '../../stores/nodeSelection'
import { cx } from '../common/cx'

type Tab = 'paths' | 'cameras' | 'script'
const TABS: Tab[] = ['paths', 'cameras', 'script']

export function ItemTabs({ data, fps, colorOf }: { data: ScenePanelData; fps: number; colorOf: (nodeId: string) => string }) {
  const t = useT()
  const { useStore } = useDirector()
  const { select, openInspector } = useStore()
  const workspace = useDirectorWorkspace()
  const [tab, setTab] = useState<Tab>('paths')
  const time = (frame: number) => t('director.path.seconds', { s: Number(framesToSeconds(frame, fps).toFixed(2)) })

  const jump = (target: JumpTarget) => {
    const sel = target.select
    if (sel.kind === 'node') {
      workspace.select(null)
      select(buildNodeSelection([sel.nodeId]))
      openInspector()
    } else {
      workspace.select(sel)
    }
    workspace.seek(target.frame)
  }

  const item = (key: string, target: JumpTarget, body: ReactNode, color?: string) => (
    <li key={key}>
      <button
        type="button"
        className="t3d-director-item"
        style={color ? { ['--t3d-identity' as string]: color } : undefined}
        data-director-item={key}
        onClick={() => jump(target)}
      >
        {body}
      </button>
    </li>
  )

  return (
    <div className="t3d-director-tabs">
      <div className="t3d-director-tablist" role="tablist">
        {TABS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={cx('t3d-director-tab', tab === id && 'is-active')}
            data-director-tab={id}
            onClick={() => setTab(id)}
          >
            {t(`director.scene.tab.${id}`)}
          </button>
        ))}
      </div>
      <ul className="t3d-director-items" role="tabpanel">
        {tab === 'paths' ? (
          data.paths.length ? data.paths.map((p) => item(`path:${p.clipId}`, p.jump, (
            <>
              <span className="t3d-director-chip" aria-hidden />
              <span className="t3d-director-item-title">{p.name}</span>
              <span className="t3d-director-item-text">
                {time(p.start)} – {time(p.end)} · {t('director.scene.waypoints', { count: p.waypoints })}
                {p.issues ? <b className="t3d-director-item-warn"> · {t('director.scene.issues', { count: p.issues })}</b> : null}
              </span>
            </>
          ), colorOf(p.nodeId))) : <li className="t3d-director-scene-empty">{t('director.scene.noPaths')}</li>
        ) : null}
        {tab === 'cameras' ? (
          data.cameras.length ? data.cameras.flatMap((c) => [
            item(`camera:${c.nodeId}`, c.jump, (
              <>
                <span className="t3d-director-item-title">{c.name}</span>
                <span className="t3d-director-item-meta">
                  {c.cuts.length ? t('director.scene.cuts', { count: c.cuts.length }) : t('director.scene.unused')}
                </span>
              </>
            )),
            ...c.cuts.map((cut) => item(`cut:${cut.cutId}`, cut.jump, (
              <span className="t3d-director-item-meta t3d-director-item-sub">{time(cut.start)} – {time(cut.end)}</span>
            ))),
          ]) : <li className="t3d-director-scene-empty">{t('help.needCamera')}</li>
        ) : null}
        {tab === 'script' ? (
          data.script.length ? data.script.map((l) => item(`line:${l.id}`, l.jump, (
            <>
              <span className="t3d-director-chip" aria-hidden />
              <span className="t3d-director-item-title">
                {l.speaker} · {t(l.kind === 'dialogue' ? 'director.line.dialogue' : 'director.line.action')}
              </span>
              <span className="t3d-director-item-meta">{time(l.start)}</span>
              <span className="t3d-director-item-text">{l.kind === 'dialogue' ? `“${l.text}”` : l.text}</span>
            </>
          ), colorOf(l.nodeId))) : <li className="t3d-director-scene-empty">{t('director.scene.noScript')}</li>
        ) : null}
      </ul>
    </div>
  )
}
