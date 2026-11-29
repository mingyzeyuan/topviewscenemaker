// Topview Director: workbench fetch helpers for scene templates (D-06, D-15, D-16). Every name is URL-encoded here and
// checked again by the server (templateName); errors keep the route's code so the UI can show them inline.

export interface TemplateRow {
  name: string
  createdAt?: string | null
  counts?: Record<string, number> | null
  thumb?: string | null
  invalid?: string
}

export class TemplateError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) {
    super(message)
  }
}

async function call(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch(url, { cache: 'no-store', ...init })
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const code = typeof body.code === 'string' ? body.code : 'HTTP_ERROR'
    throw new TemplateError(typeof body.error === 'string' ? body.error : `HTTP ${res.status}`, code, res.status)
  }
  return body
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

const one = (name: string) => `/api/templates/${encodeURIComponent(name)}`

export async function listTemplates(): Promise<TemplateRow[]> {
  const body = await call('/api/templates')
  return Array.isArray(body.templates) ? (body.templates as TemplateRow[]) : []
}

export async function renameTemplate(name: string, to: string): Promise<void> {
  await call(one(name), json('PATCH', { to }))
}

export async function deleteTemplate(name: string): Promise<void> {
  await call(one(name), { method: 'DELETE' })
}

/** `project init <name> --template <t>` through the route; returns the Studio project id. */
export async function newFromTemplate(template: string, name: string): Promise<string> {
  const body = await call('/api/templates/new', json('POST', { template, name }))
  if (typeof body.projectId !== 'string') throw new TemplateError(`HTTP 500`, 'CLI_OUTPUT_INVALID', 500)
  return body.projectId
}

/** 09-06: `project init <name>` (empty CLI project) through the route; returns the Studio project id. */
export async function newProject(name: string): Promise<string> {
  const body = await call('/api/projects/new', json('POST', { name }))
  if (typeof body.projectId !== 'string') throw new TemplateError(`HTTP 500`, 'CLI_OUTPUT_INVALID', 500)
  return body.projectId
}

export function templateThumbUrl(row: TemplateRow): string | null {
  return row.thumb && !row.invalid ? `${one(row.name)}/thumb` : null
}
