// Modified in Topview Director (fork of Topview 3D Builder), 2026.
'use client'

import { useCallback, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { CreateDialog } from './components/CreateDialog'
import { DraftCard } from './components/DraftCard'
import { PlusIcon } from './components/icons'
import { StudioOverlay } from './components/StudioOverlay'
import { DEFAULT_FPS, DEFAULT_FRAMES, DRAFT_QUERY_KEY, PROJECT_QUERY_KEY } from './constants'
import { useStudioT } from '../../src/locale'
import { useWorkbenchDrafts } from './hooks/useWorkbenchDrafts'
import { LanguageMenu } from './components/LanguageMenu'
import { SettingsDialog } from './components/SettingsDialog'
import { NewFromTemplateButton } from './components/NewFromTemplateDialog'
import { NewProjectButton } from './components/NewProjectDialog'
import { TemplatesSection } from './components/TemplatesSection'
import { buildWorkbenchHref, isValidDraftId, readDraftQuery } from './utils'
import './styles.css'

// Topview Director 09-06: New draft is hidden (kept, not deleted, for cheap upstream merges); New project makes an
// empty CLI project instead, so every new scene gets Save as template / Insert template. Existing drafts still open.
const SHOW_DRAFT_CREATE = false

export function WorkbenchClient() {
  const t = useStudioT()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { data, projects, error, busy, createDraft, removeDraft, reload } = useWorkbenchDrafts()
  const [createOpen, setCreateOpen] = useState(false)
  const editingId = readDraftQuery(searchParams.get(DRAFT_QUERY_KEY))
  const projectId = editingId ? null : readDraftQuery(searchParams.get(PROJECT_QUERY_KEY))
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [fps, setFps] = useState(DEFAULT_FPS)
  const [frames, setFrames] = useState(DEFAULT_FRAMES)
  const [withCamera, setWithCamera] = useState(true)

  const syncQuery = useCallback(
    (open: { draft?: string; project?: string } | null) => {
      const href = buildWorkbenchHref(searchParams.toString(), open)
      if (href === `${window.location.pathname}${window.location.search}`) return
      router.replace(href, { scroll: false })
    },
    [router, searchParams],
  )

  const openCreate = () => {
    setName(t('新草稿'))
    setFps(DEFAULT_FPS)
    setFrames(DEFAULT_FRAMES)
    setWithCamera(true)
    setCreateOpen(true)
  }

  const openStudio = useCallback(
    (id: string) => {
      if (isValidDraftId(id)) syncQuery({ draft: id })
    },
    [syncQuery],
  )

  const openProject = useCallback(
    (id: string) => {
      if (isValidDraftId(id)) syncQuery({ project: id })
    },
    [syncQuery],
  )

  const openCreatedProject = useCallback(
    async (id: string) => {
      await reload()
      openProject(id)
    },
    [reload, openProject],
  )

  const closeStudio = useCallback(() => {
    syncQuery(null)
  }, [syncQuery])

  const create = async () => {
    const id = await createDraft({ name, fps, frames, withCamera })
    if (!id) return
    setCreateOpen(false)
    openStudio(id)
  }

  const remove = async (id: string) => {
    setConfirmingId(null)
    if (editingId === id) closeStudio()
    await removeDraft(id)
  }

  const closeCreate = () => {
    if (busy) return
    setCreateOpen(false)
  }

  return (
    <>
      <main className="wb">
        <header className="wb-hero">
          <div className="wb-hero-top">
            <p className="wb-kicker">Topview · Scene3D Studio</p>
            <div className="wb-hero-actions">
              <LanguageMenu />
              <SettingsDialog />
              <NewFromTemplateButton onCreated={openCreatedProject} />
              <NewProjectButton onCreated={openCreatedProject} />
              {SHOW_DRAFT_CREATE ? (
                <button type="button" className="wb-cta" onClick={openCreate} disabled={busy}>
                  <PlusIcon />{t('新建草稿')}</button>
              ) : null}
            </div>
          </div>
          <h1 className="wb-title">{t('3D 导演台')}</h1>
          <p className="wb-sub">{t('本地草稿工作台。草稿保存在本机，素材来自本地素材清单，全程离线。')}</p>
        </header>

        {error && <div className="wb-error">{error}</div>}

        {SHOW_DRAFT_CREATE || !data || data.user.length > 0 ? (
        <section className="wb-section">
          <div className="wb-section-head">
            <h2>{t('我的草稿')}</h2>
            {data ? <span className="wb-count">{data.user.length}</span> : null}
          </div>
          <div className="wb-grid">
            {SHOW_DRAFT_CREATE ? (
            <button type="button" className="wb-new-card" onClick={openCreate} disabled={busy}>
              <span className="wb-new-card-cover">
                <span className="wb-plus">
                  <PlusIcon />
                </span>
              </span>
              <span className="wb-card-body">
                <span className="wb-card-title">{t('从空白开始')}</span>
                <span className="wb-card-meta">{t('空白场景 · 可配置帧率')}</span>
              </span>
            </button>
            ) : null}
            {data
              ? data.user.map((draft) => (
                  <DraftCard
                    key={draft.id}
                    draft={draft}
                    confirming={confirmingId === draft.id}
                    busy={busy}
                    onOpen={openStudio}
                    onConfirmingChange={setConfirmingId}
                    onRemove={() => void remove(draft.id)}
                  />
                ))
              : Array.from({ length: 3 }, (_, i) => <div key={`user-sk-${i}`} className="wb-skeleton" />)}
          </div>
        </section>
        ) : null}

        {projects.length > 0 ? (
          <section className="wb-section">
            <div className="wb-section-head">
              <h2>{t('CLI 项目')}</h2>
              <span className="wb-count">{projects.length}</span>
            </div>
            <div className="wb-grid">
              {projects.map((project) => (
                <DraftCard key={project.id} draft={project} onOpen={openProject} />
              ))}
            </div>
          </section>
        ) : null}

        <TemplatesSection onCreated={openCreatedProject} />

        {createOpen && (
          <CreateDialog
            busy={busy}
            name={name}
            fps={fps}
            frames={frames}
            withCamera={withCamera}
            error={error}
            onName={setName}
            onFps={setFps}
            onFrames={setFrames}
            onCamera={setWithCamera}
            onClose={closeCreate}
            onSubmit={() => void create()}
          />
        )}
      </main>
      {editingId ? <StudioOverlay documentId={editingId} onClose={closeStudio} /> : null}
      {projectId ? <StudioOverlay documentId={projectId} source="project" onClose={closeStudio} /> : null}
    </>
  )
}
