// Topview Director: consistent project load (GET) and three-way save (PUT) through the CLI.
import { adoptProjectState, CliCallError, readProjectState } from '../../../../../src/projectState'
import type { ProjectSavePayload } from '../../../../../src/projectSyncTypes'
import { errorStatus, requestT } from '../../../../../src/locale/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const { error: errorText } = requestT(request)
  const { id } = await ctx.params
  try {
    const state = await readProjectState(id)
    return Response.json(state, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof CliCallError) return Response.json({ error: error.message, code: error.code }, { status: 500 })
    return Response.json({ error: errorText(error) }, { status: errorStatus(error, 500) })
  }
}

export async function PUT(request: Request, ctx: Ctx): Promise<Response> {
  const { t, error: errorText } = requestT(request)
  const { id } = await ctx.params
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: t('请求体不是合法 JSON') }, { status: 400 })
  }
  if (!isRecord(body) || !isRecord(body.document)) return Response.json({ error: t('保存内容为空') }, { status: 400 })
  const payload: ProjectSavePayload = { document: body.document, fcurves: body.fcurves }
  if ('base' in body) {
    payload.base = body.base as ProjectSavePayload['base']
    payload.baseSequence = body.baseSequence as number
  }
  try {
    return Response.json(await adoptProjectState(id, payload))
  } catch (error) {
    if (error instanceof CliCallError) {
      const status = error.exitCode === 2 ? 400 : error.exitCode === 1 ? 409 : 500
      return Response.json({ error: error.message, code: error.code }, { status })
    }
    return Response.json({ error: errorText(error) }, { status: errorStatus(error, 500) })
  }
}
