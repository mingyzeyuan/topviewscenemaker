// Topview Director: the model library list (LIB-02, D-03). GET -> `library list` (the CLI JSON: {folder, models,
// categories, suggested}). No library folder -> 409 LIBRARY_FOLDER_UNSET. Loopback only.
import { runCli } from '../../../src/cliRunner'
import { cliReply, libraryUnsetReply, readRefusal, type RouteReply } from '../../../src/directorRoutes'
import { requestT } from '../../../src/locale/server'
import { cliCacheEnv, resolveFolders } from '../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function libraryDir(): string | null {
  try {
    return resolveFolders().library.path
  } catch {
    return null
  }
}

export async function GET(request: Request): Promise<Response> {
  const { t } = requestT(request)
  const refused = readRefusal(request.headers.get('host'), t)
  if (refused) return reply(refused)
  if (!libraryDir()) return reply(libraryUnsetReply(t))
  return reply(cliReply(await runCli(['library', 'list'], { env: cliCacheEnv() }), t))
}
