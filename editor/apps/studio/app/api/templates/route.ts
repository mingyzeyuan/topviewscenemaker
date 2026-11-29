// Topview Director: the scene template list (TPL-01, TPL-02). GET -> `template list` (the CLI JSON: {folder,
// templates: [{name, createdAt, counts, thumb, invalid?}]}). No templates folder -> 409 TEMPLATES_FOLDER_UNSET.
// Loopback only.
import { runCli } from '../../../src/cliRunner'
import { cliReply, readRefusal, templatesUnsetReply, type RouteReply } from '../../../src/directorRoutes'
import { requestT } from '../../../src/locale/server'
import { cliCacheEnv, resolveFolders } from '../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function templatesDir(): string | null {
  try {
    return resolveFolders().templates.path
  } catch {
    return null
  }
}

export async function GET(request: Request): Promise<Response> {
  const { t } = requestT(request)
  const refused = readRefusal(request.headers.get('host'), t)
  if (refused) return reply(refused)
  if (!templatesDir()) return reply(templatesUnsetReply(t))
  return reply(cliReply(await runCli(['template', 'list'], { env: cliCacheEnv() }), t))
}
