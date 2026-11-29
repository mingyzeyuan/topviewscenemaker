// Topview Director 09-06: a new empty CLI project from the workbench. POST JSON {name} -> `project init <name>` (a bare
// name: the CLI creates it in the projects folder, refuses an existing one with PROJECT_EXISTS and returns projectId /
// url). The name passes templateName() first; no projects folder -> 409 (a bare name would land in the server's cwd).
// Loopback + same-origin JSON. Project ids are hashes, so this static segment never shadows a real `[id]`.
import { runCli } from '../../../../src/cliRunner'
import { checkWriteRequest, cliReply, projectNewArgs, refusalReply, templateNameReply, type RouteReply } from '../../../../src/directorRoutes'
import { requestT } from '../../../../src/locale/server'
import { cliCacheEnv, resolveFolders } from '../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function projectsFolder(): string | null {
  try {
    return resolveFolders().projects.path
  } catch {
    return null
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
  const built = projectNewArgs(body)
  if (!built.ok) return reply(templateNameReply(built.code, t))
  if (!projectsFolder()) return reply({ status: 409, body: { error: t('项目文件夹未设置'), code: 'PROJECTS_FOLDER_UNSET' } })
  return reply(cliReply(await runCli(built.args, { env: cliCacheEnv() }), t))
}
