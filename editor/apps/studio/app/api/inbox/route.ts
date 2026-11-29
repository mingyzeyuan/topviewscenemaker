// Topview Director: the reference inbox list (SET-04, D-06). GET -> {folder, source, items:[{name, size, mtimeMs,
// type, tooLarge}]}: PNG / JPEG / WebP regular files directly in the settings inbox folder, newest first, at most 500
// (listInbox: one name rule, realpath guard). Inbox unset, missing or the settings file invalid -> {folder: null,
// items: []}. Loopback only.
import { statSync } from 'node:fs'
import { listInbox, readRefusal } from '../../../src/directorRoutes'
import { requestT } from '../../../src/locale/server'
import { resolveFolders, type FolderInfo } from '../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function inboxFolder(): FolderInfo | null {
  try {
    return resolveFolders().inbox
  } catch {
    return null
  }
}

function isDir(dir: string): boolean {
  try {
    return statSync(dir).isDirectory()
  } catch {
    return false
  }
}

export async function GET(request: Request): Promise<Response> {
  const { t } = requestT(request)
  const refused = readRefusal(request.headers.get('host'), t)
  if (refused) return Response.json(refused.body, { status: refused.status })
  const inbox = inboxFolder()
  const headers = { 'Cache-Control': 'no-store' }
  if (!inbox?.path || !isDir(inbox.path)) {
    return Response.json({ folder: null, source: inbox?.source ?? null, items: [] }, { headers })
  }
  return Response.json({ folder: inbox.path, source: inbox.source, items: listInbox(inbox.path) }, { headers })
}
