// Topview Director: one scene template's thumbnail (D-05), for the template picker. No CLI call: the file is read
// only through resolveTemplateThumb (name rule, realpath inside the templates folder, magic bytes): bad name or a
// link out -> 403, missing -> 404, not PNG / JPEG / WebP -> 415. ETag of size-mtime. Loopback only.
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { contentTypeOf, readRefusal, resolveTemplateThumb } from '../../../../../src/directorRoutes'
import { requestT } from '../../../../../src/locale/server'
import { resolveFolders } from '../../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ name: string }> }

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

export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const refused = readRefusal(request.headers.get('host'), t)
  if (refused) return Response.json(refused.body, { status: refused.status })
  const { name } = await ctx.params
  const dir = templatesDir()
  const notFound = () => Response.json({ error: t('文件不存在'), code: 'FILE_NOT_FOUND' }, { status: 404 })
  if (!dir) return notFound()
  const resolved = resolveTemplateThumb(dir, decode(name))
  if (!resolved.ok) {
    if (resolved.status === 404) return notFound()
    if (resolved.status === 415) return Response.json({ error: t('缩略图格式无效'), code: 'TEMPLATE_THUMB_INVALID' }, { status: 415 })
    return Response.json({ error: t('文件路径无效'), code: 'FILE_PATH_INVALID' }, { status: 403 })
  }
  const stat = statSync(resolved.path)
  const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`
  const headers = { 'Content-Type': contentTypeOf(resolved.path), 'Cache-Control': 'no-cache', ETag: etag }
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers })
  const body = Readable.toWeb(createReadStream(resolved.path)) as ReadableStream
  return new Response(body, { status: 200, headers: { ...headers, 'Content-Length': String(stat.size) } })
}
