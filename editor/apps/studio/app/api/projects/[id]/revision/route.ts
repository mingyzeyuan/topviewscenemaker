// Topview Director: cheap change poll for a CLI project (reads metadata.json, no Python).
import { readProjectRevision } from '../../../../../src/projectState'
import { requestT } from '../../../../../src/locale/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const { id } = await ctx.params
  const revision = readProjectRevision(id)
  if (revision === null) return Response.json({ error: t('项目不存在: {{id}}', { id }) }, { status: 404 })
  if (revision === 'busy') return Response.json({ retry: true }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  return Response.json(revision, { headers: { 'Cache-Control': 'no-store' } })
}
