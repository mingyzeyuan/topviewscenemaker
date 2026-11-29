// Topview Director: view models for the Studio export dialog (EXP-05, D-06) over the CLI's own JSON. The dry run
// (`director export --dry-run`) carries the scene.json data, sizes, warnings and, for h3 only, the prompt text and
// the segment prompts. The real run carries absolute bundle paths; they become virtual paths
// (`exports/<id>/...`, SET-03: exports folder or in-project) for the host file URL. The real run prints no scene data or prompt text (only file paths),
// so the dialog passes the dry run taken right before the run to fill the shot list and the h3 prompt.
// Malformed input throws ExportViewError. Pure.
import { formatTimecode } from '../../timecode'

export interface ShotRow {
  index: number
  cutId: string
  /** timecodes; `end` is the exclusive cut boundary, as in scene.json */
  start: string
  end: string
  camera: string
  size: string | null
  move: string | null
  angle: string | null
  intent: string | null
  visible: { name: string; color: string | null }[]
  lines: { speaker: string; kind: 'action' | 'dialogue'; text: string; voiceOver: boolean }[]
}

export interface ExportPreviewView {
  profile: 'generic' | 'h3'
  shots: ShotRow[]
  warnings: { code: string; message: string }[]
  sizes: unknown
  /** null unless h3 */
  prompt: string | null
  segments: { index: number; prompt: string }[]
}

export interface ExportResultView {
  exportId: string
  /** absolute folder as the CLI printed it (shown, not fetched) */
  exportDir: string
  whitebox: string | null
  whiteboxSize: { width: number; height: number; frames: number } | null
  sheets: string[]
  plates: string[]
  scene: string | null
  /** h3 prompt.md, relative; null for neutral profiles */
  promptFile: string | null
  /** h3 prompt text from the preview of the same run; null otherwise */
  prompt: string | null
  /** from the preview of the same run; [] without one */
  shots: ShotRow[]
}

export class ExportViewError extends Error {
  readonly code = 'EXPORT_VIEW_INVALID'
  constructor(message: string) {
    super(message)
    this.name = 'ExportViewError'
  }
}

type Obj = Record<string, unknown>

const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

function fail(message: string): never {
  throw new ExportViewError(message)
}

function obj(value: unknown, what: string): Obj {
  return isObj(value) ? value : fail(`${what} is not an object`)
}

function list(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : fail(`${what} is not a list`)
}

function frameOf(time: unknown, what: string): number {
  const frame = isObj(time) ? num(time.frame) : null
  return frame ?? fail(`${what} has no frame`)
}

function nameOf(value: unknown): string {
  if (!isObj(value)) return ''
  return str(value.name) ?? str(value.id) ?? ''
}

function shotRows(scene: Obj): ShotRow[] {
  const fps = num(scene.fps) ?? fail('scene.fps is missing')
  const colors = new Map<string, string>()
  for (const character of Array.isArray(scene.characters) ? scene.characters : []) {
    const id = isObj(character) ? str(character.id) : null
    const color = isObj(character) && isObj(character.marker) ? str(character.marker.color) : null
    if (id && color) colors.set(id, color)
  }
  return list(scene.shots, 'scene.shots').map((raw, i) => {
    const shot = obj(raw, `scene.shots[${i}]`)
    const note = isObj(shot.shot) ? shot.shot : {}
    return {
      index: num(shot.index) ?? i + 1,
      cutId: str(shot.cutId) ?? fail(`scene.shots[${i}].cutId is missing`),
      start: formatTimecode(frameOf(shot.start, `scene.shots[${i}].start`), fps),
      end: formatTimecode(frameOf(shot.end, `scene.shots[${i}].end`), fps),
      camera: nameOf(shot.camera),
      size: str(note.size),
      move: str(note.move),
      angle: str(note.angle),
      intent: str(note.intent),
      visible: (Array.isArray(shot.visible) ? shot.visible : []).filter(isObj).map((item) => ({
        name: nameOf(item),
        color: colors.get(str(item.id) ?? '') ?? null,
      })),
      lines: (Array.isArray(shot.lines) ? shot.lines : []).filter(isObj).map((line) => ({
        speaker: nameOf(line.speaker),
        kind: line.kind === 'dialogue' ? 'dialogue' as const : 'action' as const,
        text: str(line.text) ?? '',
        voiceOver: line.voiceOver === true,
      })),
    }
  })
}

function warningRows(value: unknown): { code: string; message: string }[] {
  return (Array.isArray(value) ? value : []).filter(isObj).map((warning) => ({
    code: str(warning.code) ?? 'WARNING',
    message: Object.entries(warning)
      .filter(([key]) => key !== 'code')
      .map(([key, field]) => `${key}: ${typeof field === 'string' ? field : JSON.stringify(field)}`)
      .join(', '),
  }))
}

export function exportPreviewView(dryRun: unknown): ExportPreviewView {
  const data = obj(dryRun, 'export preview')
  const scene = obj(data.scene, 'export preview scene')
  const profileId = isObj(data.profile) ? str(data.profile.id) : str(data.profile)
  const h3 = profileId === 'h3'
  return {
    profile: h3 ? 'h3' : 'generic',
    shots: shotRows(scene),
    warnings: warningRows(data.warnings),
    sizes: data.sizes ?? null,
    prompt: h3 ? str(data.prompt) : null,
    segments: h3
      ? (Array.isArray(data.segments) ? data.segments : []).filter(isObj).map((segment, i) => ({
        index: num(segment.index) ?? i + 1,
        prompt: str(segment.prompt) ?? '',
      }))
      : [],
  }
}

/**
 * A bundle file -> virtual `exports/<id>/rest` (either separator). Files under the result's `exportDir` (the exports
 * folder, SET-03; case-insensitive prefix) first, then old in-project results (`.../.topview-3d/exports/<id>/rest`).
 */
function relative(file: unknown, exportId: string, exportDir: string, what: string): string {
  const value = (str(file) ?? fail(`${what} is not a path`)).replace(/\\/g, '/')
  const dir = exportDir.replace(/\\/g, '/').replace(/\/+$/, '')
  if (dir && value.toLowerCase().startsWith(`${dir.toLowerCase()}/`)) {
    return `exports/${exportId}/${value.slice(dir.length + 1)}`
  }
  const at = value.lastIndexOf(`/exports/${exportId}/`)
  return at >= 0 ? value.slice(at + 1) : fail(`${what} is not inside the export folder`)
}

export function exportResultView(result: unknown, preview?: ExportPreviewView | null): ExportResultView {
  const data = obj(result, 'export result')
  const exportId = str(data.exportId) ?? fail('export result has no exportId')
  const whitebox = isObj(data.whitebox) ? data.whitebox : null
  const width = whitebox ? num(whitebox.width) : null
  const height = whitebox ? num(whitebox.height) : null
  const frames = whitebox ? num(whitebox.frames) : null
  const h3 = data.profile === 'h3'
  const exportDir = str(data.exportDir) ?? ''
  return {
    exportId,
    exportDir,
    whitebox: whitebox ? relative(whitebox.file, exportId, exportDir, 'whitebox.file') : null,
    whiteboxSize: width !== null && height !== null && frames !== null ? { width, height, frames } : null,
    sheets: (Array.isArray(data.sheets) ? data.sheets : [])
      .map((p, i) => relative(p, exportId, exportDir, `sheets[${i}]`)),
    plates: (Array.isArray(data.plates) ? data.plates : [])
      .map((p, i) => relative(p, exportId, exportDir, `plates[${i}]`)),
    scene: data.scene == null ? null : relative(data.scene, exportId, exportDir, 'scene'),
    promptFile: h3 && data.prompt != null ? relative(data.prompt, exportId, exportDir, 'prompt') : null,
    prompt: h3 ? preview?.prompt ?? null : null,
    shots: preview?.shots ?? [],
  }
}
