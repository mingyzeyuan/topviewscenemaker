// Topview Director: a new CLI project from a scene template (TPL-02, D-15). POST JSON {template, name} ->
// `project init <name> --template=<t>` (a bare name: the CLI creates it in the projects folder and returns
// projectId / url). Both names pass templateName() first; no projects or templates folder -> 409 (a bare name
// without a projects folder would land in the server's cwd). Loopback + same-origin JSON.
import { runCli } from '../../../../src/cliRunner'
import {
  checkWriteRequest,
  cliReply,
  refusalReply,
  templateNameReply,
  templateNewArgs,
  templatesUnsetReply,
  type RouteReply,
} from '../../../../src/directorRoutes'
import { requestT } from '../../../../src/locale/server'
import { cliCacheEnv, resolveFolders } from '../../../../src/settings'
import { DELETE as deleteTemplate, PATCH as renameTemplate } from '../[name]/route'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function folders(): { templates: string | null; projects: string | null } {
  try {
    const all = resolveFolders()
    return { templates: all.templates.path, projects: all.projects.path }
  } catch {
    return { templates: null, projects: null }
  }
}

export async function POST(request: Request): Promise<Response> {
  const { t } = requestT(request)
  const check = checkWriteRequest(request, 'json')
  if (!check.ok) return reply(refusalReply(check, t))
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return reply({ status: 400, body: { error: t('请求体不是合法 JSON'), code: 'USAGE_INVALID' } })
  }
  const built = templateNewArgs(body)
  if (!built.ok) return reply(templateNameReply(built.code, t))
  const dirs = folders()
  if (!dirs.templates) return reply(templatesUnsetReply(t))
  if (!dirs.projects) return reply({ status: 409, body: { error: t('项目文件夹未设置'), code: 'PROJECTS_FOLDER_UNSET' } })
  return reply(cliReply(await runCli(built.args, { env: cliCacheEnv() }), t))
}

// A template literally named `new`: this static segment shadows `[name]`, so its rename / delete land here.
const asNew = { params: Promise.resolve({ name: 'new' }) }
export const PATCH = (request: Request): Promise<Response> => renameTemplate(request, asNew)
export const DELETE = (request: Request): Promise<Response> => deleteTemplate(request, asNew)
