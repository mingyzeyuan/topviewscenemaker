// Topview Director: the dialogue spoken at a frame (D-05, SCRP-04). Dialogue script clips whose closed range covers
// the frame; voice-over lines (`director.offscreen === true`) go to the subtitle list, the rest are speech bubbles
// (the Studio moves a bubble to the subtitle line when its speaker is not on screen). Sorted by start, then id;
// the colour is the speaker's identity colour. Action lines never show. Pure.
import type { DirectorDocument, ScriptClip } from '../../../contract/types'
import { characterColors } from '../colors'

export interface SpeechLine {
  id: string
  nodeId: string
  name: string
  text: string
  color: string
  offscreen: boolean
}

const FALLBACK_COLOR = '#9A9A9A'

export function linesAt(doc: DirectorDocument, frame: number): { bubbles: SpeechLine[]; subtitles: SpeechLine[] } {
  const bubbles: SpeechLine[] = []
  const subtitles: SpeechLine[] = []
  const clips = (doc?.content?.timeline?.animation?.scriptClips ?? []).filter(
    (c): c is ScriptClip => !!c && c.kind === 'dialogue' && c.frameStart <= frame && frame <= c.frameEnd,
  )
  if (clips.length === 0) return { bubbles, subtitles }
  clips.sort((a, b) => a.frameStart - b.frameStart || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const colors = characterColors(doc)
  for (const c of clips) {
    const nodeId = c.target?.nodeId
    const node = doc.content.nodes.find((n) => n?.id === nodeId)
    const offscreen = (c as ScriptClip & { director?: { offscreen?: unknown } }).director?.offscreen === true
    const line: SpeechLine = {
      id: c.id,
      nodeId,
      name: typeof node?.name === 'string' && node.name ? node.name : nodeId,
      text: c.text,
      color: colors.get(nodeId)?.hex ?? FALLBACK_COLOR,
      offscreen,
    }
    if (offscreen) subtitles.push(line)
    else bubbles.push(line)
  }
  return { bubbles, subtitles }
}
