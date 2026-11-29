// Topview Director: read-only files of a CLI project for the Director (export previews, reference thumbnails).
// Only `.topview-3d/references/...` and `exports/<id>/...` (resolveDirectorFile: the settings exports folder first,
// then `.topview-3d/exports/`, 08-04); one HTTP Range (200 / 206 / 416) so the whitebox player can seek; streamed
// from disk. Loopback only.
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { contentTypeOf, parseRange, readRefusal, resolveDirectorFile } from '../../../../../../../src/directorRoutes'
import { requestT } from '../../../../../../../src/locale/server'
import { findLocalProject } from '../../../../../../../src/projectState'
import { resolveFolders } from '../../../../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string; path: string[] }> }

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/** The exports folder, or null (in-project only) when it is unset or the settings file is invalid. */
function exportsDir(): string | null {
  try {
    return resolveFolders().exports.path
  } catch {
    return null
  }
}

function stream(file: string, start: number, end: number): ReadableStream {
  return Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream
}

export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const refused = readRefusal(request.headers.get('host'), t)
  if (refused) return Response.json(refused.body, { status: refused.status })
  const { id, path } = await ctx.params
  const project = findLocalProject(id)
  if (!project) return Response.json({ error: t('项目不存在: {{id}}', { id }), code: 'PROJECT_NOT_FOUND' }, { status: 404 })
  const resolved = resolveDirectorFile(project.root, path.map(decode).join('/'), { exportsDir: exportsDir(), projectId: id })
  if (!resolved.ok) {
    const error = resolved.status === 404 ? t('文件不存在') : t('文件路径无效')
    return Response.json({ error, code: resolved.status === 404 ? 'FILE_NOT_FOUND' : 'FILE_PATH_INVALID' }, { status: resolved.status })
  }
  const size = statSync(resolved.path).size
  const headers = {
    'Content-Type': contentTypeOf(resolved.path),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
  }
  const range = parseRange(request.headers.get('range'), size)
  if (range.kind === 'unsatisfiable') {
    return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
  }
  if (range.kind === 'partial') {
    return new Response(stream(resolved.path, range.start, range.end), {
      status: 206,
      headers: { ...headers, 'Content-Range': `bytes ${range.start}-${range.end}/${size}`, 'Content-Length': String(range.end - range.start + 1) },
    })
  }
  if (size === 0) return new Response(new Uint8Array(0), { status: 200, headers: { ...headers, 'Content-Length': '0' } })
  return new Response(stream(resolved.path, 0, size - 1), { status: 200, headers: { ...headers, 'Content-Length': String(size) } })
}
