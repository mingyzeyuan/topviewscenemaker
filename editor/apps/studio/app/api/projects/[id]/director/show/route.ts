// Topview Director: `director show <root>` for the Director workspace (05-07: characters with colours, cuts,
// references, and the store tombstones `deleted` for setServerDeleted). Read-only; loopback only.
import { runCli } from '../../../../../../src/cliRunner'
import { cliReply, readRefusal } from '../../../../../../src/directorRoutes'
import { requestT } from '../../../../../../src/locale/server'
import { findLocalProject } from '../../../../../../src/projectState'
import { cliCacheEnv } from '../../../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const headers = { 'Cache-Control': 'no-store' }
  const refused = readRefusal(request.headers.get('host'), t)
  if (refused) return Response.json(refused.body, { status: refused.status, headers })
  const { id } = await ctx.params
  const project = findLocalProject(id)
  if (!project) return Response.json({ error: t('项目不存在: {{id}}', { id }), code: 'PROJECT_NOT_FOUND' }, { status: 404, headers })
  const { status, body } = cliReply(await runCli(['director', 'show', project.root], { env: cliCacheEnv() }), t)
  return Response.json(body, { status, headers })
}
