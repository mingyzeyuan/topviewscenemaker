// Topview Director: browser side of the Studio director routes (05-09). LocalHostAdapter attaches these
// DirectorHost methods for CLI projects only, so `directorHostOf(adapter)` is null for drafts. `fetch` is injected
// (tests pass a fake). No runtime relative imports (node --test type stripping runs this file as is).
import type {
  DirectorExportOptions,
  DirectorExportStatus,
  DirectorHost,
  DirectorInboxHost,
  DirectorLibraryHost,
  DirectorLibraryImportResult,
  DirectorLibraryList,
  DirectorLibraryModel,
  DirectorShow,
  DirectorTemplateHost,
  DirectorTemplateSummary,
  InboxItem,
} from '@topview/3d-builder'

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

const base = (projectId: string): string => `/api/projects/${encodeURIComponent(projectId)}/director`

/** `references/...` or `exports/<id>/...` (relative to `.topview-3d/`) -> the file route, each segment encoded. */
export function directorFileUrl(projectId: string, relPath: string): string {
  return `${base(projectId)}/file/${relPath.split(/[\\/]/).filter(Boolean).map(encodeURIComponent).join('/')}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The route's `{error, code, details?}` as an Error with `code` / `details` (DirectorHostError fields). */
export async function hostError(res: Response): Promise<Error & { code: string; details?: unknown }> {
  const body: unknown = await res.json().catch(() => null)
  const message = isRecord(body) && typeof body.error === 'string' ? body.error : `HTTP ${res.status}`
  const code = isRecord(body) && typeof body.code === 'string' ? body.code : `HTTP_${res.status}`
  const error = new Error(message) as Error & { code: string; details?: unknown }
  error.code = code
  if (isRecord(body) && body.details !== undefined) error.details = body.details
  return error
}

async function json(fetchImpl: Fetch, url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetchImpl(url, { cache: 'no-store', ...init })
  if (!res.ok) throw await hostError(res)
  return res.status === 204 ? undefined : res.json()
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export function createDirectorClient(fetchImpl: Fetch): DirectorHost {
  return {
    async directorExportPreview(projectId: string, options: DirectorExportOptions) {
      return (await json(fetchImpl, `${base(projectId)}/export`, post({ dryRun: true, options }))) as Record<string, unknown>
    },
    async directorExportStart(projectId: string, options: DirectorExportOptions) {
      return (await json(fetchImpl, `${base(projectId)}/export`, post({ options }))) as { jobId: string }
    },
    async directorExportStatus(projectId: string, jobId: string) {
      return (await json(fetchImpl, `${base(projectId)}/export?job=${encodeURIComponent(jobId)}`)) as DirectorExportStatus
    },
    async directorExportCancel(projectId: string, jobId: string) {
      await json(fetchImpl, `${base(projectId)}/export?job=${encodeURIComponent(jobId)}`, { method: 'DELETE' })
    },
    directorFileUrl,
    async directorOpenFolder(projectId: string, exportId: string) {
      await json(fetchImpl, `${base(projectId)}/open`, post({ exportId }))
    },
    async directorBindReference(projectId: string, req: { nodeId: string; file: Blob; description: string }) {
      const form = new FormData()
      form.set('nodeId', req.nodeId)
      form.set('description', req.description)
      form.set('file', req.file)
      await json(fetchImpl, `${base(projectId)}/reference`, { method: 'POST', body: form })
    },
    async directorShow(projectId: string) {
      return (await json(fetchImpl, `${base(projectId)}/show`)) as DirectorShow
    },
  }
}

/** 08-05 (SET-04): the reference inbox routes; attached with the DirectorHost methods (CLI projects only). */
export function createInboxClient(fetchImpl: Fetch): DirectorInboxHost {
  return {
    async directorInboxList() {
      return (await json(fetchImpl, '/api/inbox')) as { folder: string | null; items: InboxItem[] }
    },
    directorInboxFileUrl(name: string) {
      return `/api/inbox/file/${encodeURIComponent(name)}`
    },
    async directorBindInbox(projectId: string, req: { nodeId: string; name: string; description: string }) {
      await json(fetchImpl, `${base(projectId)}/inbox-ref`, post(req))
    },
  }
}

/** 09-04 (TPL-01, TPL-02): the scene template routes; attached with the DirectorHost methods (CLI projects only). */
export function createTemplateClient(fetchImpl: Fetch): DirectorTemplateHost {
  return {
    async directorTemplateList() {
      const body = (await json(fetchImpl, '/api/templates')) as { templates?: DirectorTemplateSummary[] }
      return Array.isArray(body?.templates) ? body.templates : []
    },
    directorTemplateThumbUrl(name: string) {
      return `/api/templates/${encodeURIComponent(name)}/thumb`
    },
    async directorTemplateSave(projectId: string, input: { name: string; overwrite: boolean; thumb: Blob | null }) {
      const form = new FormData()
      form.set('name', input.name)
      if (input.overwrite) form.set('overwrite', 'true')
      if (input.thumb) form.set('thumb', input.thumb)
      return (await json(fetchImpl, `${base(projectId)}/template`, { method: 'POST', body: form })) as Record<string, unknown>
    },
    async directorTemplateInsert(projectId: string, input: { name: string; expectedSequence?: number }) {
      return (await json(fetchImpl, `${base(projectId)}/template-insert`, post(input))) as Record<string, unknown>
    },
  }
}

/** 10-05 (LIB-02, LIB-03): the model library routes; attached with the DirectorHost methods (CLI projects only). */
export function createLibraryClient(fetchImpl: Fetch): DirectorLibraryHost {
  const item = (id: string) => `/api/library/${encodeURIComponent(id)}`
  const write = (method: string, body: unknown): RequestInit => ({ ...post(body), method })
  return {
    async libraryList() {
      const body = (await json(fetchImpl, '/api/library')) as Partial<DirectorLibraryList> | null
      const models = (Array.isArray(body?.models) ? body.models : []).map((model: Omit<DirectorLibraryModel, 'coverUrl'>) => ({
        ...model,
        coverUrl: model.cover ? `/api/local-assets/cover/${encodeURIComponent(model.id)}` : null,
      }))
      return {
        folder: typeof body?.folder === 'string' ? body.folder : '',
        models,
        categories: isRecord(body?.categories) ? (body.categories as Record<string, number>) : {},
        suggested: Array.isArray(body?.suggested) ? body.suggested : [],
      }
    },
    async libraryImport(projectId, input) {
      const form = new FormData()
      form.set('file', input.file, input.file.name)
      if (input.cover) form.set('cover', input.cover, 'cover.png')
      form.set('name', input.name)
      if (input.category) form.set('category', input.category)
      if (input.size !== undefined) form.set('size', String(input.size))
      if (input.target === 'project') form.set('projectId', projectId)
      return (await json(fetchImpl, '/api/library/import', { method: 'POST', body: form })) as DirectorLibraryImportResult
    },
    async libraryUpdate(id, patch) {
      return (await json(fetchImpl, item(id), write('PATCH', patch))) as Record<string, unknown>
    },
    async libraryDelete(id) {
      return (await json(fetchImpl, item(id), { method: 'DELETE' })) as Record<string, unknown>
    },
  }
}

/**
 * The draft-null mechanism: the DirectorHost (and 08-05 DirectorInboxHost, 09-04 DirectorTemplateHost, 10-05 DirectorLibraryHost) methods are attached to the adapter only
 * for a CLI project source, so a draft adapter has none of them and `directorHostOf` / `directorInboxOf` return null.
 */
export function attachDirectorHost<T extends object>(adapter: T, source: 'draft' | 'project', fetchImpl: Fetch): T {
  if (source === 'project') Object.assign(adapter, createDirectorClient(fetchImpl), createInboxClient(fetchImpl), createTemplateClient(fetchImpl), createLibraryClient(fetchImpl))
  return adapter
}
