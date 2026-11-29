// Topview Director: import a GLB/GLTF into the model library or one project (LIB-02, D-03, D-05, D-09). POST
// multipart {file, cover?, name, category?, size?, projectId?} -> the model (at most 256 MB, glTF magic or a JSON
// .gltf) and the browser cover (PNG only; anything else is dropped, the CLI then renders one) go to a private temp
// folder -> `library import <tmp> --name=… [--category=…] [--size=…] [--cover=<tmp>] [--project=<root>]` -> temp
// removed -> the CLI JSON. Loopback + same-origin.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runCli } from '../../../../src/cliRunner'
import {
  checkWriteRequest,
  cliReply,
  libraryImportArgs,
  libraryRefusal,
  libraryUnsetReply,
  MAX_MODEL_BYTES,
  MAX_REFERENCE_BYTES,
  refusalReply,
  sniffImage,
  sniffModel,
  type RouteReply,
} from '../../../../src/directorRoutes'
import { requestT } from '../../../../src/locale/server'
import { findLocalProject } from '../../../../src/projectState'
import { cliCacheEnv, resolveFolders } from '../../../../src/settings'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const reply = ({ status, body }: RouteReply): Response => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function libraryDir(): string | null {
  try {
    return resolveFolders().library.path
  } catch {
    return null
  }
}

/** The upload's base name as a safe temp file name (the CLI records it as `importedFrom.file`); extension kept. */
function tempName(name: string, kind: 'glb' | 'gltf'): string {
  const stem = path
    .basename(name)
    .replace(/\.(glb|gltf)$/i, '')
    .replace(/[^A-Za-z0-9._ -]+/g, '_')
    .replace(/^[.\s-]+/, '')
    .slice(0, 80)
  return `${stem || 'model'}.${kind}`
}

export async function POST(request: Request): Promise<Response> {
  const { t } = requestT(request)
  const check = checkWriteRequest(request, 'multipart')
  if (!check.ok) return reply(refusalReply(check, t))
  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return reply({ status: 400, body: { error: t('请求类型不支持'), code: 'USAGE_INVALID' } })
  }
  const file = form.get('file')
  if (!(file instanceof Blob) || file.size === 0) return reply(libraryRefusal('ASSET_IMPORT_INVALID', t))
  if (file.size > MAX_MODEL_BYTES) return reply(libraryRefusal('ASSET_TOO_LARGE', t))
  const fileName = file instanceof File ? file.name : ''
  const bytes = new Uint8Array(await file.arrayBuffer())
  const kind = sniffModel(fileName, bytes.subarray(0, 64))
  if (!kind) return reply(libraryRefusal('ASSET_IMPORT_INVALID', t))
  const projectId = form.get('projectId')
  let root: string | null = null
  if (typeof projectId === 'string' && projectId) {
    const project = findLocalProject(projectId)
    if (!project) return reply({ status: 404, body: { error: t('项目不存在: {{id}}', { id: projectId }), code: 'PROJECT_NOT_FOUND' } })
    root = project.root
  } else if (!libraryDir()) {
    return reply(libraryUnsetReply(t))
  }
  const cover = form.get('cover')
  let coverBytes: Uint8Array | null = null
  if (cover instanceof Blob && cover.size > 0 && cover.size <= MAX_REFERENCE_BYTES) {
    const candidate = new Uint8Array(await cover.arrayBuffer())
    if (sniffImage(candidate.subarray(0, 16)) === 'png') coverBytes = candidate
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'topview-director-model-'))
  try {
    const modelFile = path.join(dir, tempName(fileName, kind))
    const coverFile = coverBytes ? path.join(dir, 'cover.png') : null
    const built = libraryImportArgs(modelFile, {
      name: form.get('name'),
      category: form.get('category') ?? undefined,
      size: form.get('size') ?? undefined,
      cover: coverFile,
      project: root,
    })
    if (!built.ok) return reply(libraryRefusal(built.code, t))
    await writeFile(modelFile, bytes)
    if (coverFile && coverBytes) await writeFile(coverFile, coverBytes)
    return reply(cliReply(await runCli(built.args, { env: cliCacheEnv() }), t))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
