// Topview Director: rename or delete one scene template (D-06, D-16). PATCH JSON {to} -> `template rename <name>
// <to>`; DELETE -> `template delete <name>` (the CLI moves it to <templates>/.backup). Both names pass templateName()
// before any CLI call. Loopback + same-origin.
import { runCli } from '../../../../src/cliRunner'
import {
  checkWriteRequest,
  cliReply,
  refusalReply,
  templateDeleteArgs,
  templateNameReply,
  templateRenameArgs,
  templatesUnsetReply,
  type RouteReply,
  type TemplateArgs,
} from '../../../../src/directorRoutes'
import { requestT } from '../../../../src/locale/server'
import { cliCacheEnv, resolveFolders } from '../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ name: string }> }
type T = ReturnType<typeof requestT>['t']

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function templatesDir(): string | null {
  try {
    return resolveFolders().templates.path
  } catch {
    return null
  }
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

async function run(built: TemplateArgs, t: T): Promise<Response> {
  if (!built.ok) return reply(templateNameReply(built.code, t))
  if (!templatesDir()) return reply(templatesUnsetReply(t))
  return reply(cliReply(await runCli(built.args, { env: cliCacheEnv() }), t))
}

export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const check = checkWriteRequest(request, 'json')
  if (!check.ok) return reply(refusalReply(check, t))
  const { name } = await ctx.params
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return reply({ status: 400, body: { error: t('请求体不是合法 JSON'), code: 'USAGE_INVALID' } })
  }
  const to = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).to : undefined
  return run(templateRenameArgs(decode(name), to), t)
}

export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const check = checkWriteRequest(request, 'none')
  if (!check.ok) return reply(refusalReply(check, t))
  const { name } = await ctx.params
  return run(templateDeleteArgs(decode(name)), t)
}
