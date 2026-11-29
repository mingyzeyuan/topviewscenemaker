// Topview Director: open an export folder in the system file manager (D-06 "open folder"). POST {exportId} -> the
// folder must exist in the settings exports folder or under `.topview-3d/exports/` (08-04) -> explorer.exe / open /
// xdg-open, detached, no shell -> 204. Loopback + same-origin. Exit codes are ignored (explorer.exe exits 1 even
// when it opened the folder).
import { spawn } from 'node:child_process'
import { checkWriteRequest, openFolderCommand, refusalReply, resolveExportFolder, type RouteReply } from '../../../../../../src/directorRoutes'
import { requestT } from '../../../../../../src/locale/server'
import { findLocalProject } from '../../../../../../src/projectState'
import { resolveFolders } from '../../../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

const reply = ({ status, body }: RouteReply): Response =>
  body === undefined ? new Response(null, { status }) : Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/** The exports folder, or null (in-project only) when it is unset or the settings file is invalid. */
function exportsDir(): string | null {
  try {
    return resolveFolders().exports.path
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
  const exportId = typeof body === 'object' && body !== null ? (body as { exportId?: unknown }).exportId : undefined
  const dir = resolveExportFolder(project.root, exportId, { exportsDir: exportsDir(), projectId: id })
  if (!dir) return reply({ status: 404, body: { error: t('导出文件夹不存在'), code: 'EXPORT_NOT_FOUND' } })
  const { command, args } = openFolderCommand(process.platform, dir)
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false })
    child.on('error', () => {})
    child.unref()
  } catch {
    return reply({ status: 500, body: { error: t('无法打开文件夹'), code: 'OPEN_FOLDER_FAILED' } })
  }
  return reply({ status: 204 })
}
