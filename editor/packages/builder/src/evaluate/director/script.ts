// Topview Director: script segment validator (D-08, D-09). Pure, report-only, never throws.
// One action lane and one dialogue lane per character; segments in the same lane must not overlap (closed ranges).
import type { DirectorDocument, DraftNode, ScriptClip } from '../../contract/types'
import { rangesOverlap } from '../frameRange'
import type { DirectorIssue } from './issues'

function rangeValid(clip: ScriptClip): boolean {
  return (
    Number.isInteger(clip.frameStart) &&
    Number.isInteger(clip.frameEnd) &&
    clip.frameStart >= 0 &&
    clip.frameEnd >= clip.frameStart
  )
}

export function validateScriptClips(doc: DirectorDocument): DirectorIssue[] {
  const clips = doc.content?.timeline?.animation?.scriptClips
  if (!Array.isArray(clips) || clips.length === 0) return []
  const nodes = new Map<string, DraftNode>()
  for (const node of doc.content.nodes ?? []) nodes.set(node.id, node)

  const issues: DirectorIssue[] = []
  const lanes = new Map<string, ScriptClip[]>()
  for (const clip of clips) {
    const nodeId = clip.target?.nodeId
    const valid = rangeValid(clip)
    if (!valid) issues.push({ code: 'SCRIPT_RANGE_INVALID', severity: 'error', clipId: clip.id })
    const target = nodes.get(nodeId)
    if (!target) issues.push({ code: 'SCRIPT_TARGET_MISSING', severity: 'error', clipId: clip.id, nodeId })
    else if (target.type !== 'character') {
      issues.push({ code: 'SCRIPT_TARGET_NOT_CHARACTER', severity: 'error', clipId: clip.id, nodeId })
    }
    if (clip.addressee !== undefined) {
      if (clip.kind !== 'dialogue') {
        issues.push({ code: 'SCRIPT_ADDRESSEE_ON_ACTION', severity: 'warning', clipId: clip.id, nodeId: clip.addressee })
      } else if (!nodes.has(clip.addressee)) {
        issues.push({ code: 'SCRIPT_ADDRESSEE_MISSING', severity: 'warning', clipId: clip.id, nodeId: clip.addressee })
      }
    }
    if (typeof clip.text !== 'string' || clip.text.trim() === '') {
      issues.push({ code: 'SCRIPT_TEXT_EMPTY', severity: 'warning', clipId: clip.id })
    }
    // Invalid ranges are already reported; they would only add noise as overlaps.
    if (!valid) continue
    const key = `${nodeId}|${clip.kind}`
    const lane = lanes.get(key)
    if (lane) lane.push(clip)
    else lanes.set(key, [clip])
  }

  for (const lane of lanes.values()) {
    const sorted = [...lane].sort((a, b) => a.frameStart - b.frameStart || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    for (let j = 1; j < sorted.length; j++) {
      for (let i = 0; i < j; i++) {
        if (!rangesOverlap(sorted[i], sorted[j])) continue
        issues.push({
          code: 'SCRIPT_LANE_OVERLAP',
          severity: 'error',
          clipId: sorted[j].id,
          otherClipId: sorted[i].id,
          nodeId: sorted[j].target?.nodeId,
        })
      }
    }
  }
  return issues
}
