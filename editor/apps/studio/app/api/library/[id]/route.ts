// Topview Director: rename / re-categorise or delete one library model (LIB-03, D-07). PATCH JSON {name?, category?}
// -> `library update <id> --name=… --category=…`; DELETE -> `library delete <id>` (the CLI moves the files to
// <library>/.backup; LIBRARY_MODEL_IN_USE -> 409 with details.projects). The id passes libraryId() before any CLI
// call. Loopback + same-origin.
import { runCli } from '../../../../src/cliRunner'
import {
  checkWriteRequest,
  cliReply,
  libraryId,
  libraryRefusal,
  libraryUnsetReply,
  libraryUpdateArgs,
  refusalReply,
  type LibraryArgs,
  type RouteReply,
} from '../../../../src/directorRoutes'
import { requestT } from '../../../../src/locale/server'
import { cliCacheEnv, resolveFolders } from '../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }
type T = ReturnType<typeof requestT>['t']

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function libraryDir(): string | null {
  try {
    return resolveFolders().library.path
  } catch {
    return null
  }
}

async function run(built: LibraryArgs, t: T): Promise<Response> {
  if (!built.ok) return reply(libraryRefusal(built.code, t))
  if (!libraryDir()) return reply(libraryUnsetReply(t))
  return reply(cliReply(await runCli(built.args, { env: cliCacheEnv() }), t))
}

export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const check = checkWriteRequest(request, 'json')
  if (!check.ok) return reply(refusalReply(check, t))
  const { id } = await ctx.params
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return reply({ status: 400, body: { error: t('请求体不是合法 JSON'), code: 'USAGE_INVALID' } })
  }
  return run(libraryUpdateArgs(id, body), t)
}

export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const check = checkWriteRequest(request, 'none')
  if (!check.ok) return reply(refusalReply(check, t))
  const { id } = await ctx.params
  return run(libraryId(id) ? { ok: true, args: ['library', 'delete', id] } : { ok: false, code: 'USAGE_INVALID' }, t)
}
