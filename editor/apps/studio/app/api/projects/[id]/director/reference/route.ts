// Topview Director: bind a reference image to a character or prop from Studio (PANL-01, D-07). POST multipart
// (nodeId, description, file) -> the image goes to a private temp folder -> `director ref <root> --node <id> --image
// <tmp> --description <text>` (the CLI copies it into the project and records the binding) -> temp removed -> the CLI
// JSON. Loopback + same-origin; PNG / JPEG / WebP by magic bytes, at most 25 MB.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runCli } from '../../../../../../src/cliRunner'
import { checkReferenceUpload, checkWriteRequest, cliReply, refusalReply, type RouteReply } from '../../../../../../src/directorRoutes'
import { requestT } from '../../../../../../src/locale/server'
import { findLocalProject } from '../../../../../../src/projectState'
import { cliCacheEnv } from '../../../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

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
    return reply({ status: 400, body: { error: t('参考图格式无效'), code: 'DIRECTOR_REFERENCE_INVALID' } })
  }
  const file = form.get('file')
  if (!(file instanceof Blob)) return reply({ status: 400, body: { error: t('参考图格式无效'), code: 'DIRECTOR_REFERENCE_INVALID' } })
  const bytes = new Uint8Array(await file.arrayBuffer())
  const upload = checkReferenceUpload(
    { nodeId: form.get('nodeId'), description: form.get('description'), size: bytes.byteLength, head: bytes.subarray(0, 16) },
    t,
  )
  if (!upload.ok) return reply(upload.reply)
  const dir = await mkdtemp(path.join(os.tmpdir(), 'topview-director-ref-'))
  try {
    const image = path.join(dir, `reference.${upload.ext}`)
    await writeFile(image, bytes)
    // `--flag=value`: a description starting with '-' must not read as an option
    const args = ['director', 'ref', project.root, `--node=${upload.nodeId}`, `--image=${image}`, `--description=${upload.description}`]
    return reply(cliReply(await runCli(args, { env: cliCacheEnv() }), t))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
