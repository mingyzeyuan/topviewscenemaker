// Topview Director: export from Studio through the CLI (EXP-05, D-06). POST {dryRun: true, options} -> the
// `director export --dry-run` JSON; POST {options} -> 202 {jobId} (a background `director export` job); GET ?job= ->
// job status; DELETE ?job= -> cancel (204). Loopback only; writes are same-origin and typed. Never writes files itself.
import { runCli } from '../../../../../../src/cliRunner'
import {
  checkWriteRequest,
  cliReply,
  exportArgs,
  jobRegistry,
  jobReply,
  readRefusal,
  refusalReply,
  type RouteReply,
} from '../../../../../../src/directorRoutes'
import { requestT } from '../../../../../../src/locale/server'
import { findLocalProject } from '../../../../../../src/projectState'
import { cliCacheEnv } from '../../../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

function reply({ status, body }: RouteReply): Response {
  if (body === undefined) return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
  if (!isRecord(body)) return reply({ status: 400, body: { error: t('请求体不是合法 JSON'), code: 'USAGE_INVALID' } })
  const dryRun = body.dryRun === true
  const args = exportArgs(project.root, body.options ?? {}, { dryRun })
  if (!args.ok) {
    return reply({ status: 400, body: { error: t('导出选项无效：{{field}}', { field: args.field }), code: 'USAGE_INVALID', details: args } })
  }
  if (dryRun) return reply(cliReply(await runCli(args.args, { env: cliCacheEnv() }), t))
  const job = jobRegistry().start(args.args, (cliArgs, options) => runCli(cliArgs, { ...options, env: cliCacheEnv() }))
  return reply({ status: 202, body: { jobId: job.jobId } })
}

export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const refused = readRefusal(request.headers.get('host'), t)
  if (refused) return reply(refused)
  const { id } = await ctx.params
  if (!findLocalProject(id)) return reply({ status: 404, body: { error: t('项目不存在: {{id}}', { id }), code: 'PROJECT_NOT_FOUND' } })
  const status = jobRegistry().get(new URL(request.url).searchParams.get('job') ?? '')
  if (!status) return reply({ status: 404, body: { error: t('导出任务不存在'), code: 'EXPORT_JOB_NOT_FOUND' } })
  return reply({ status: 200, body: jobReply(status, t) })
}

export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const check = checkWriteRequest(request, 'none')
  if (!check.ok) return reply(refusalReply(check, t))
  const { id } = await ctx.params
  if (!findLocalProject(id)) return reply({ status: 404, body: { error: t('项目不存在: {{id}}', { id }), code: 'PROJECT_NOT_FOUND' } })
  const jobId = new URL(request.url).searchParams.get('job') ?? ''
  const registry = jobRegistry()
  if (!registry.get(jobId)) return reply({ status: 404, body: { error: t('导出任务不存在'), code: 'EXPORT_JOB_NOT_FOUND' } })
  registry.cancel(jobId)
  return reply({ status: 204 })
}
