// Topview Director: insert a scene template into this project (TPL-02, D-03). POST JSON {name, expectedSequence?}
// -> `template insert <root> <name> [--expected-sequence=N]` (one commit, one wrapper group) -> the CLI JSON with
// groupId / warnings; Studio's reload then lands as one undo step. Loopback + same-origin JSON.
import { runCli } from '../../../../../../src/cliRunner'
import {
  checkWriteRequest,
  cliReply,
  refusalReply,
  templateInsertArgs,
  templateNameReply,
  templatesUnsetReply,
  type RouteReply,
} from '../../../../../../src/directorRoutes'
import { requestT } from '../../../../../../src/locale/server'
import { findLocalProject } from '../../../../../../src/projectState'
import { cliCacheEnv, resolveFolders } from '../../../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function templatesDir(): string | null {
  try {
    return resolveFolders().templates.path
  } catch {
    return null
  }
}

export async function POST(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const check = checkWriteRequest(request, 'json')
  if (!check.ok) return reply(refusalReply(check, t))
  const { id } = await ctx.params
  const project = findLocalProject(id)
  if (!project) return reply({ status: 404, body: { error: t('项目不存在: {{id}}', { id }), code: 'PROJECT_NOT_FOUND' } })
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return reply({ status: 400, body: { error: t('请求体不是合法 JSON'), code: 'USAGE_INVALID' } })
  }
  const input = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  const built = templateInsertArgs(project.root, { name: input.name, expectedSequence: input.expectedSequence })
  if (!built.ok) return reply(templateNameReply(built.code, t))
  if (!templatesDir()) return reply(templatesUnsetReply(t))
  return reply(cliReply(await runCli(built.args, { env: cliCacheEnv() }), t))
}
