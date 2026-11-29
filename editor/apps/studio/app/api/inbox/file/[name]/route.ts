// Topview Director: one reference inbox image (SET-04, D-06), the cast panel's thumbnail (the browser scales it).
// Name rule + realpath guard (resolveInboxFile); the first 16 bytes must sniff as PNG / JPEG / WebP; at most 25 MB.
// Streamed with Cache-Control no-cache and an ETag of size-mtime. Loopback only.
import { createReadStream, openSync, readSync, closeSync, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { contentTypeOf, MAX_REFERENCE_BYTES, readRefusal, resolveInboxFile, sniffImage } from '../../../../../src/directorRoutes'
import { requestT } from '../../../../../src/locale/server'
import { resolveFolders } from '../../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ name: string }> }

function inboxDir(): string | null {
  try {
    return resolveFolders().inbox.path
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

function head(file: string): Uint8Array {
  const bytes = new Uint8Array(16)
  const fd = openSync(file, 'r')
  try {
    return bytes.subarray(0, readSync(fd, bytes, 0, 16, 0))
  } finally {
    closeSync(fd)
  }
}

export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const refused = readRefusal(request.headers.get('host'), t)
  if (refused) return Response.json(refused.body, { status: refused.status })
  const { name } = await ctx.params
  const inbox = inboxDir()
  const notFound = () => Response.json({ error: t('文件不存在'), code: 'FILE_NOT_FOUND' }, { status: 404 })
  if (!inbox) return notFound()
  const resolved = resolveInboxFile(inbox, decode(name))
  if (!resolved.ok) {
    if (resolved.status === 404) return notFound()
    return Response.json({ error: t('文件路径无效'), code: 'FILE_PATH_INVALID' }, { status: resolved.status })
  }
  const stat = statSync(resolved.path)
  if (stat.size > MAX_REFERENCE_BYTES) {
    return Response.json({ error: t('参考图过大'), code: 'DIRECTOR_REFERENCE_INVALID' }, { status: 413 })
  }
  if (!sniffImage(head(resolved.path))) {
    return Response.json({ error: t('参考图格式无效'), code: 'DIRECTOR_REFERENCE_INVALID' }, { status: 415 })
  }
  const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`
  const headers = { 'Content-Type': contentTypeOf(resolved.path), 'Cache-Control': 'no-cache', ETag: etag }
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers })
  const body = Readable.toWeb(createReadStream(resolved.path)) as ReadableStream
  return new Response(body, { status: 200, headers: { ...headers, 'Content-Length': String(stat.size) } })
}
