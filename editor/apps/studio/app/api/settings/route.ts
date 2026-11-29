// Topview Director: the settings panel's route (SET-02). GET -> `settings show` JSON; POST {folder: path, dryRun?} ->
// `settings set --name=value [--dry-run]` JSON (the CLI is the only writer and validates; the cache is refused here,
// D-08). After a real save Studio drops its settings cache, so new folders apply without a restart (D-01).
// Loopback only; writes are same-origin JSON.
import { runCli } from '../../../src/cliRunner'
import { checkWriteRequest, cliReply, readRefusal, refusalReply, settingsSetArgs, type RouteReply } from '../../../src/directorRoutes'
import { requestT } from '../../../src/locale/server'
import { cliCacheEnv, invalidateSettings } from '../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export async function GET(request: Request): Promise<Response> {
  const { t } = requestT(request)
  const refused = readRefusal(request.headers.get('host'), t)
  if (refused) return reply(refused)
  return reply(cliReply(await runCli(['settings', 'show'], { env: cliCacheEnv() }), t))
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
  const args = settingsSetArgs(body)
  if (!args.ok) return reply({ status: 400, body: { error: t('设置内容无效'), code: 'USAGE_INVALID' } })
  const result = cliReply(await runCli(['settings', 'set', ...args.args], { env: cliCacheEnv() }), t)
  if (result.status === 200 && !args.args.includes('--dry-run')) invalidateSettings()
  return reply(result)
}
