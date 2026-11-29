// Topview Director: bind a reference inbox image to a character or prop (SET-04, D-06). POST JSON {nodeId, name,
// description} -> `director ref <root> --node=<id> --image=<absolute inbox path> --description=<text>` (the CLI copies
// the image into the project; the inbox file stays) -> the CLI JSON. Studio checks the name and the realpath guard
// first and passes the resolved absolute path, so the child's cwd does not matter. Loopback + same-origin JSON.
import { runCli } from '../../../../../../src/cliRunner'
import { checkReferenceFields, checkWriteRequest, cliReply, refusalReply, resolveInboxFile, type RouteReply } from '../../../../../../src/directorRoutes'
import { requestT } from '../../../../../../src/locale/server'
import { findLocalProject } from '../../../../../../src/projectState'
import { cliCacheEnv, resolveFolders } from '../../../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function inboxDir(): string | null {
  try {
    return resolveFolders().inbox.path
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
  const fields = checkReferenceFields(input.nodeId, input.description, t)
  if (!fields.ok) return reply(fields.reply)
  const inbox = inboxDir()
  const file = inbox ? resolveInboxFile(inbox, input.name) : ({ ok: false, status: 404 } as const)
  if (!file.ok) {
    if (file.status === 404) return reply({ status: 404, body: { error: t('文件不存在'), code: 'FILE_NOT_FOUND' } })
    return reply({ status: file.status, body: { error: t('文件路径无效'), code: 'FILE_PATH_INVALID' } })
  }
  // `--flag=value`: a description starting with '-' must not read as an option
  const args = ['director', 'ref', project.root, `--node=${fields.nodeId}`, `--image=${file.path}`, `--description=${fields.description}`]
  return reply(cliReply(await runCli(args, { env: cliCacheEnv() }), t))
}
