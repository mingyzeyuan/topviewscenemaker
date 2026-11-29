// Topview Director: the optional host capability the Director workspace uses to reach the CLI through its host
// (EXP-05, D-06, D-07, RESEARCH Q7/Q8): export preview and jobs, bundle file URLs, open folder, reference binding and
// `director show`. The builder never fetches; a host that can run the CLI (Studio, project source) implements these
// methods on its HostAdapter and `directorHostOf` finds them. Drafts have no CLI project, so they get null.
// Host layer: no imports outside contract/.

export interface DirectorExportOptions {
  profile?: 'generic' | 'h3'
  figures?: 'proxy' | 'mannequin'
  /** 10-02 (D-08): clay = props and primitives in one clay grey */
  props?: 'textured' | 'clay'
  plates?: 'auto' | 'first' | 'none' | 'anchor'
  shortSide?: number
  /** h3 only */
  max?: string
  /** h3 only */
  lang?: 'en' | 'zh'
  /** h3 only */
  promptStyle?: 'ranges' | 'h3-shots'
  /** h3 only */
  group?: 'cuts' | 'scene'
  name?: string
}

/** A failed host call rejects with an Error carrying these fields (`code` = the CLI or route code). */
export interface DirectorHostError {
  code: string
  message: string
  details?: unknown
}

/** `director export --dry-run` JSON as the CLI prints it (scene, references, sizes, warnings, prompt?, segments?). */
export type DirectorExportPreview = Record<string, unknown>

export interface DirectorExportStatus {
  jobId: string
  state: 'running' | 'done' | 'failed' | 'cancelled'
  elapsedMs: number
  /** the CLI export result (exportDir, manifest, whitebox, scene, sheets, plates, prompt?) when done */
  result?: Record<string, unknown>
  error?: DirectorHostError
}

export interface DirectorShow {
  /** store tombstones (05-07): deleted node / clip ids and who deleted them */
  deleted: { id: string; by: 'studio' | 'cli' }[]
  characters?: unknown[]
  references?: unknown
  [key: string]: unknown
}

export interface DirectorHost {
  directorExportPreview(documentId: string, options: DirectorExportOptions): Promise<DirectorExportPreview>
  directorExportStart(documentId: string, options: DirectorExportOptions): Promise<{ jobId: string }>
  directorExportStatus(documentId: string, jobId: string): Promise<DirectorExportStatus>
  directorExportCancel(documentId: string, jobId: string): Promise<void>
  /** URL of a file under the project's `.topview-3d/` (`references/...`, `exports/<id>/...`), segments encoded */
  directorFileUrl(documentId: string, relPath: string): string
  directorOpenFolder(documentId: string, exportId: string): Promise<void>
  directorBindReference(documentId: string, req: { nodeId: string; file: Blob; description: string }): Promise<void>
  directorShow(documentId: string): Promise<DirectorShow>
}

const METHODS: readonly (keyof DirectorHost)[] = [
  'directorExportPreview',
  'directorExportStart',
  'directorExportStatus',
  'directorExportCancel',
  'directorFileUrl',
  'directorOpenFolder',
  'directorBindReference',
  'directorShow',
]

/** The adapter itself when it implements every DirectorHost method, else null (drafts, other hosts). */
export function directorHostOf(adapter: unknown): DirectorHost | null {
  if (typeof adapter !== 'object' || adapter === null) return null
  const host = adapter as Record<string, unknown>
  return METHODS.every((name) => typeof host[name] === 'function') ? (adapter as DirectorHost) : null
}

// ---- 08-05: the reference inbox (SET-04, D-06), a separate capability so hosts without an inbox keep DirectorHost

export interface InboxItem {
  name: string
  size: number
  mtimeMs: number
  /** over 25 MB: shown greyed, `director ref` would refuse it */
  tooLarge: boolean
}

export interface DirectorInboxHost {
  /** folder null: no inbox folder set, or it does not exist */
  directorInboxList(): Promise<{ folder: string | null; items: InboxItem[] }>
  directorInboxFileUrl(name: string): string
  /** copies the inbox image into the project through `director ref`; the inbox file stays */
  directorBindInbox(documentId: string, req: { nodeId: string; name: string; description: string }): Promise<void>
}

const INBOX_METHODS: readonly (keyof DirectorInboxHost)[] = ['directorInboxList', 'directorInboxFileUrl', 'directorBindInbox']

/** The adapter itself when it implements every DirectorInboxHost method, else null (drafts, other hosts). */
export function directorInboxOf(adapter: unknown): DirectorInboxHost | null {
  if (typeof adapter !== 'object' || adapter === null) return null
  const host = adapter as Record<string, unknown>
  return INBOX_METHODS.every((name) => typeof host[name] === 'function') ? (adapter as DirectorInboxHost) : null
}

// ---- 09-04: scene templates (TPL-01, TPL-02), a separate capability (CLI projects only)

export interface DirectorTemplateSummary {
  name: string
  createdAt?: string
  counts?: Record<string, number>
  /** thumbnail file name inside the template, null without one */
  thumb?: string | null
  /** the CLI's reason when the template folder cannot be read; shown greyed */
  invalid?: string
}

export interface DirectorTemplateHost {
  directorTemplateList(): Promise<DirectorTemplateSummary[]>
  directorTemplateThumbUrl(name: string): string
  /** `template save`; rejects with code TEMPLATE_EXISTS unless `overwrite` (the old one goes to .backup) */
  directorTemplateSave(documentId: string, input: { name: string; overwrite: boolean; thumb: Blob | null }): Promise<Record<string, unknown>>
  /** `template insert`; the result carries `groupId` and `warnings` */
  directorTemplateInsert(documentId: string, input: { name: string; expectedSequence?: number }): Promise<Record<string, unknown>>
}

const TEMPLATE_METHODS: readonly (keyof DirectorTemplateHost)[] = [
  'directorTemplateList',
  'directorTemplateThumbUrl',
  'directorTemplateSave',
  'directorTemplateInsert',
]

/** The adapter itself when it implements every DirectorTemplateHost method, else null (drafts, other hosts). */
export function directorTemplateOf(adapter: unknown): DirectorTemplateHost | null {
  if (typeof adapter !== 'object' || adapter === null) return null
  const host = adapter as Record<string, unknown>
  return TEMPLATE_METHODS.every((name) => typeof host[name] === 'function') ? (adapter as DirectorTemplateHost) : null
}

// ---- 10-05: the model library (LIB-02, LIB-03), a separate capability (CLI projects only, so deletes see the D-07 scan)

/** One library model as `library list` returns it, plus the cover URL the host resolves. */
export interface DirectorLibraryModel {
  id: string
  /** the library reference stored in `metadata.modelUrl` (`library:lib_…`) */
  key: string
  name: string
  category?: string
  /** cover file inside the library, absent without one */
  cover?: string
  /** a plain URL for `<img>`, null without a cover */
  coverUrl: string | null
}

export interface DirectorLibraryList {
  folder: string
  models: DirectorLibraryModel[]
  /** used categories with their counts */
  categories: Record<string, number>
  /** the built-in suggestions (D-04) */
  suggested: string[]
}

export interface DirectorLibraryImportInput {
  file: File
  /** browser-rendered PNG; null sends none and the CLI renders one (D-05) */
  cover: Blob | null
  name: string
  category?: string
  /** longest side in metres; absent = 1.0 (D-09) */
  size?: number
  target: 'library' | 'project'
}

export interface DirectorLibraryImportResult {
  target: 'library' | 'project'
  model: { id: string; key: string; name: string; category?: string | null }
  warnings?: string[]
}

export interface DirectorLibraryHost {
  /** `library list`; rejects with code LIBRARY_FOLDER_UNSET without a library folder */
  libraryList(): Promise<DirectorLibraryList>
  /** `library import`; `target: 'project'` imports into `documentId`'s own assets */
  libraryImport(documentId: string, input: DirectorLibraryImportInput): Promise<DirectorLibraryImportResult>
  /** `library update` (rename / re-categorise; placed objects keep their names) */
  libraryUpdate(id: string, patch: { name?: string; category?: string }): Promise<Record<string, unknown>>
  /** `library delete`; rejects with code LIBRARY_MODEL_IN_USE and `details.projects` while a project uses it */
  libraryDelete(id: string): Promise<Record<string, unknown>>
}

const LIBRARY_METHODS: readonly (keyof DirectorLibraryHost)[] = ['libraryList', 'libraryImport', 'libraryUpdate', 'libraryDelete']

/** The adapter itself when it implements every DirectorLibraryHost method, else null (drafts, other hosts). */
export function directorLibraryOf(adapter: unknown): DirectorLibraryHost | null {
  if (typeof adapter !== 'object' || adapter === null) return null
  const host = adapter as Record<string, unknown>
  return LIBRARY_METHODS.every((name) => typeof host[name] === 'function') ? (adapter as DirectorLibraryHost) : null
}
