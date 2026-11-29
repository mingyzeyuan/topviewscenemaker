// Topview Director: node lookup by id or exact name (D-10). A ref that matches more than one node is
// reported as ambiguous with candidates, never guessed. Names: NFC + trim; case-insensitive only for ASCII.
import type { DirectorDocument, DraftNode } from '../../contract/types'

export type NodeRef = string | { node: string } | { name: string }

export interface NodeCandidate {
  id: string
  type: string
  name?: string
}

export type NodeLookup =
  | { ok: true; node: DraftNode }
  | {
      ok: false
      code: 'DIRECTOR_TARGET_NOT_FOUND' | 'DIRECTOR_TARGET_AMBIGUOUS'
      ref: string
      message: string
      candidates: NodeCandidate[]
    }

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x7f) return false
  return true
}

function norm(text: string): string {
  return text.normalize('NFC').trim()
}

function sameName(a: string, b: string): boolean {
  if (a === b) return true
  return isAscii(a) && isAscii(b) && a.toLowerCase() === b.toLowerCase()
}

export function refLabel(ref: unknown): string {
  if (typeof ref === 'string') return `'${ref}'`
  if (ref && typeof ref === 'object') {
    const r = ref as Record<string, unknown>
    if (typeof r.node === 'string') return `node ${r.node}`
    if (typeof r.name === 'string') return `name '${r.name}'`
  }
  try {
    return JSON.stringify(ref) ?? String(ref)
  } catch {
    return String(ref)
  }
}

type Mode = 'any' | 'id' | 'name'

function parseRef(ref: unknown): { mode: Mode; key: string } | null {
  if (typeof ref === 'string') return { mode: 'any', key: norm(ref) }
  if (ref && typeof ref === 'object') {
    const r = ref as Record<string, unknown>
    if (typeof r.node === 'string') return { mode: 'id', key: norm(r.node) }
    if (typeof r.name === 'string') return { mode: 'name', key: norm(r.name) }
  }
  return null
}

function matches(nodes: readonly DraftNode[], mode: Mode, key: string): DraftNode[] {
  return nodes.filter(
    (n) =>
      ((mode === 'any' || mode === 'id') && n.id === key) ||
      ((mode === 'any' || mode === 'name') && typeof n.name === 'string' && sameName(norm(n.name), key)),
  )
}

function candidate(n: DraftNode): NodeCandidate {
  return typeof n.name === 'string' ? { id: n.id, type: n.type, name: n.name } : { id: n.id, type: n.type }
}

function sortedCandidates(nodes: readonly DraftNode[]): NodeCandidate[] {
  return nodes.map(candidate).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function findNode(doc: DirectorDocument, ref: unknown, opts?: { types?: string[] }): NodeLookup {
  const label = refLabel(ref)
  const all = doc.content?.nodes ?? []
  const parsed = parseRef(ref)
  if (!parsed || parsed.key === '') {
    return {
      ok: false,
      code: 'DIRECTOR_TARGET_NOT_FOUND',
      ref: label,
      message: `invalid node reference ${label}: use a node id or name, {"node": "<id>"} or {"name": "<name>"}`,
      candidates: [],
    }
  }
  const types = opts?.types
  const pool = types && types.length > 0 ? all.filter((n) => types.includes(n.type)) : all
  const hits = matches(pool, parsed.mode, parsed.key)
  if (hits.length === 1) return { ok: true, node: hits[0] }
  if (hits.length > 1) {
    return {
      ok: false,
      code: 'DIRECTOR_TARGET_AMBIGUOUS',
      ref: label,
      message: `${label} matches ${hits.length} nodes; use {"node": "<id>"} to pick one`,
      candidates: sortedCandidates(hits),
    }
  }
  const typeNote = types && types.length > 0 ? ` of type ${types.join(' or ')}` : ''
  // Matches of the wrong type are listed so the agent sees what it hit.
  const wrongType = types && types.length > 0 ? matches(all, parsed.mode, parsed.key) : []
  return {
    ok: false,
    code: 'DIRECTOR_TARGET_NOT_FOUND',
    ref: label,
    message: `no node${typeNote} matches ${label}`,
    candidates: sortedCandidates(wrongType),
  }
}
