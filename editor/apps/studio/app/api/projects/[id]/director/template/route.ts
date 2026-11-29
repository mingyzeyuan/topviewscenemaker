// Topview Director: save this project's set as a scene template (TPL-01, D-04, D-05). POST multipart {name,
// overwrite?, thumb?} -> the thumbnail (PNG / JPEG / WebP by magic bytes, at most 25 MB) goes to a private temp
// folder -> `template save <root> <name> [--overwrite] (--thumb=<tmp> | --no-thumb)` -> temp removed -> the CLI JSON
// (TEMPLATE_EXISTS -> 409, the dialog then offers overwrite). Loopback + same-origin.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runCli } from '../../../../../../src/cliRunner'
import {
  checkWriteRequest,
  cliReply,
  MAX_REFERENCE_BYTES,
  refusalReply,
  sniffImage,
  templateName,
  templateNameReply,
  templateSaveArgs,
  templatesUnsetReply,
  type RouteReply,
} from '../../../../../../src/directorRoutes'
import { requestT } from '../../../../../../src/locale/server'
import { findLocalProject } from '../../../../../../src/projectState'
import { cliCacheEnv, resolveFolders } from '../../../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function templatesDir(): string | null {
  try {
    return resolveFolders().templates.path
  } catch {
    return null
  }
}

export async function POST(request: Request, ctx: Ctx): Promise<Response> {
  const { t } = requestT(request)
  const check = checkWriteRequest(request, 'multipart')
  if (!check.ok) return reply(refusalReply(check, t))
  const { id } = await ctx.params
  const project = findLocalProject(id)
  if (!project) return reply({ status: 404, body: { error: t('项目不存在: {{id}}', { id }), code: 'PROJECT_NOT_FOUND' } })
  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return reply({ status: 400, body: { error: t('请求类型不支持'), code: 'USAGE_INVALID' } })
  }
  const name = form.get('name')
  if (!templateName(name)) return reply(templateNameReply('TEMPLATE_NAME_INVALID', t))
  if (!templatesDir()) return reply(templatesUnsetReply(t))
  const overwrite = form.get('overwrite') === 'true'
  const thumb = form.get('thumb')
  let bytes: Uint8Array | null = null
  let ext: 'png' | 'jpg' | 'webp' | null = null
  if (thumb instanceof Blob && thumb.size > 0) {
    bytes = new Uint8Array(await thumb.arrayBuffer())
    ext = bytes.byteLength <= MAX_REFERENCE_BYTES ? sniffImage(bytes.subarray(0, 16)) : null
    if (!ext) return reply({ status: 400, body: { error: t('缩略图格式无效'), code: 'TEMPLATE_THUMB_INVALID' } })
  }
  const dir = bytes && ext ? await mkdtemp(path.join(os.tmpdir(), 'topview-director-thumb-')) : null
  try {
    let file: string | null = null
    if (dir && bytes && ext) {
      file = path.join(dir, `thumb.${ext}`)
      await writeFile(file, bytes)
    }
    const built = templateSaveArgs(project.root, { name, overwrite, thumb: file })
    if (!built.ok) return reply(templateNameReply(built.code, t))
    return reply(cliReply(await runCli(built.args, { env: cliCacheEnv() }), t))
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true })
  }
}
