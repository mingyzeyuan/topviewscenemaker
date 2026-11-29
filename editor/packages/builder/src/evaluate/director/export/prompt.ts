// Topview Director: prompt compiler for export (EXP-02, D-07, D-08, RESEARCH Pattern 7). Deterministic string
// building from the shot list and the phrase tables in promptText.ts: no LLM, no randomness, no clock.
// - Style 'ranges' (D-07): one line per cut, "[m:ss-m:ss] <size> <move> shot, <angle>. <intent>. <who does what>."
//   The bundle prompt.md uses sequence time and the bundle-global <Picture N>; a segment prompt.txt uses segment-local
//   time (edit frame - editStart) and the segment's <Picture 1..k>.
// - Style 'h3-shots': the official H3 grammar (subject_definitions, detailed_description with [Shot N] At MM:SS.mmm,
//   speakers (Sx), <d>[Language] ...</d>, overall_soundscape, non_diegetic_music). The H3 guide writes the body in
//   English, so h3-shots ignores `lang` for its structure and camera wording; dialogue stays verbatim in any language
//   and Chinese free text in the body is reported like any English prompt.
// - Names (D-07): every character and bound-prop name in free text (intent, action text, tone, descriptions) becomes
//   its label (longest name first); dialogue is never changed; primitive and unbound prop names stay. A bound node
//   without a picture in this prompt is called by its description; an unbound character is "a person" / "一个人".
//   Camera node names are never written: camera wording comes only from the phrase tables.
// - Setting text (D-16, content.director.setting.text): once per prompt. ranges: first line `Setting: <text>.` /
//   `场景：<text>。`; with scene-reference pictures the two make one line (`Setting: <text>, as shown in <Picture 1>
//   (...).`); h3-shots: [Shot 1] begins `The scene takes place in <text>.` when the segment has no plates.
//   Names in it are substituted like other free text; mixed-language field `setting.text`.
// - Plates (D-15, 04-17, segment prompts only): ranges and h3-shots say after the shot header (h3: after the camera
//   sentence) which plate pictures the background matches (`The background matches <Picture N>.`, moving `The view
//   moves from <Picture 1> through <Picture 2> to <Picture 3>.`). ranges with plates but no setting text and no scene
//   reference: `Setting: the room shown in the reference pictures.`. h3-shots: one subject_definitions line per plate
//   (`<Picture N> shows the setting from the shot k camera: <text>.`); <Subject j> counts only character/prop pictures.
// - Anchor plate (D-20, 04-23, opts.anchor): the segment's one plate is the setting, not a camera view. ranges:
//   `Setting: <Picture 1>, <text>.` / `场景：<Picture 1>，<text>。` (no text: `Setting: the room in <Picture 1>.`),
//   merged with scene references like the setting text; h3-shots: `<Picture 1> shows the setting: <text>.`; no
//   per-shot "background matches" / "view moves" sentence.
// - Identity colours (D-09, 05-08, opts.nodes[].color from colors.ts characterColors): every character visible in the
//   prompt's shots, in node order, is mapped to its whitebox figure colour, then one guard line says the colours only
//   mark who is who. ranges: after the scene lines, before the first shot (`In <Video 1>, <Picture M> is the blue
//   figure.`; without a picture here `In <Video 1>, the blue figure is <label>.`); the mapping line is usually the first
//   mention, so the description goes there. h3-shots: a pictured character's subject line ends `; in <Video 1> they are
//   the blue figure.`, others get `In <Video 1>, the blue figure is <label>.` after the subject lines, the guard last.
//   Nodes without a colour are not mapped. Neutral plans have no prompt, so no prose.
// - Mixed language runs after substitution: lang en (or h3-shots) and a free-text field still holding Han characters
//   is kept verbatim and listed in PROMPT_MIXED_LANGUAGE.fields. Words over maxWords -> PROMPT_TOO_LONG (warning).
import type { DirectorDocument } from '../../../contract/types'
import { formatPromptRange } from '../../frameRange'
import { characterColors } from '../colors'
import type { PaletteId } from '../colors'
import type { PromptStyle } from './profiles'
import {
  ANGLE_PHRASE,
  COLOR_WORD,
  FIGURE_PHRASE,
  FOREGROUND_PHRASE,
  H3_ANGLE,
  H3_CAMERA,
  H3_TEXT,
  MOVE_PHRASE,
  MOVE_TARGET,
  PLATE_PHRASE,
  SIDE_PHRASE,
  SIZE_NOUN,
  SIZE_PHRASE,
  WORDS,
  capitalize,
  countWords,
  dialogueLanguage,
  endSentence,
  fill,
  hasHan,
  substituteNames,
} from './promptText'
import type { PromptLang } from './promptText'
import { isPlatePicture } from './references'
import type { NumberedReference, ReferenceBinding, SegmentPicture } from './references'
import type { Shot, ShotScriptItem, ShotVisible } from './shotList'

export type { PromptLang } from './promptText'

/** Every node (for name substitution): id -> name and node type; characters carry their identity colour (D-09). */
export type NodeNames = Map<string, { name: string; kind: string; color?: PaletteId }>

export interface PromptWarning {
  code: 'PROMPT_MIXED_LANGUAGE' | 'PROMPT_TOO_LONG'
  fields?: string[]
  words?: number
  limit?: number
  cutId?: string
}

export interface CompiledPrompt {
  text: string
  perShot: string[]
  words: number
  warnings: PromptWarning[]
}

/** The bundle prompt numbers references with this syntax (segments use the profile's refSyntax). */
const BUNDLE_REF_SYNTAX = '<Picture {n}>'

export function nodeNamesOf(doc: DirectorDocument): NodeNames {
  const colors = characterColors(doc)
  const out: NodeNames = new Map()
  for (const n of doc.content.nodes ?? []) {
    if (!n || typeof n.id !== 'string') continue
    const color = colors.get(n.id)?.name
    out.set(n.id, { name: typeof n.name === 'string' ? n.name : '', kind: String(n.type), ...(color ? { color } : {}) })
  }
  return out
}

interface Label {
  text: string
  /** written after the label at its first mention (ranges only) */
  description: string | null
  descField: string | null
}

interface ScenePicture {
  picture: string
  refId: string
  description: string
}

interface Ctx {
  /** phrase language (h3-shots: always en) */
  lang: PromptLang
  /** report Han text in free-text fields */
  checkMixed: boolean
  fps: number
  editStart: number
  labels: Map<string, Label>
  names: { name: string; label: string }[]
  mixed: string[]
  described: Set<string>
  speakers: Map<string, number>
  /** scene setting text after name substitution, or null */
  setting: string | null
  /** cutId -> the plate pictures of that cut in frame order (segment prompts with plates) */
  plates: Map<string, string[]>
  /** plateId -> the first shot (1-based, in this prompt) that uses it */
  plateShot: Map<string, number>
  /** the anchor plate picture when the segment's plate is the setting (plate rule 'anchor'), else null */
  anchor: string | null
  /** character node id -> identity colour id (D-09), node order */
  colors: Map<string, PaletteId>
  /** character node ids that have a picture in this prompt */
  pictured: Set<string>
}

function newCtx(
  lang: PromptLang,
  checkMixed: boolean,
  fps: number,
  editStart: number,
  nodes: NodeNames,
  pictureOf: Map<string, { picture: string; binding: ReferenceBinding | null }>,
  bindings: ReferenceBinding[],
  h3: boolean,
): Ctx {
  const W = WORDS[lang]
  const bindingOf = new Map(bindings.filter((b) => b.bind.nodeId !== null).map((b) => [b.bind.nodeId!, b]))
  const labels = new Map<string, Label>()
  for (const [id, node] of nodes) {
    if (node.kind !== 'character' && node.kind !== 'prop') continue
    const pic = pictureOf.get(id)
    const binding = pic?.binding ?? bindingOf.get(id) ?? null
    const descField = binding?.description ? `${binding.id}.description` : null
    if (pic) {
      labels.set(id, { text: pic.picture, description: h3 ? null : binding?.description || null, descField })
    } else if (binding) {
      labels.set(id, { text: binding.description || (node.kind === 'character' ? W.unbound : W.unboundProp), description: null, descField })
    } else if (node.kind === 'character') {
      labels.set(id, { text: W.unbound, description: null, descField: null })
    }
  }
  const names: { name: string; label: string }[] = []
  for (const [id, label] of labels) {
    const name = nodes.get(id)?.name ?? ''
    if (name) names.push({ name, label: label.text })
  }
  const ctx: Ctx = {
    lang, checkMixed, fps, editStart, labels, names, mixed: [], described: new Set(), speakers: new Map(), setting: null,
    plates: new Map(), plateShot: new Map(), anchor: null, colors: new Map(), pictured: new Set(),
  }
  for (const [id, node] of nodes) {
    if (node.kind !== 'character') continue
    if (node.color) ctx.colors.set(id, node.color)
    if (pictureOf.has(id)) ctx.pictured.add(id)
  }
  for (const label of labels.values()) if (label.description) label.description = substituteNames(label.description, names)
  return ctx
}

function checkMixed(ctx: Ctx, field: string, value: string): void {
  if (ctx.checkMixed && hasHan(value) && !ctx.mixed.includes(field)) ctx.mixed.push(field)
}

/** Free text with names replaced; reported when it still holds Han text in an English body. */
function free(ctx: Ctx, field: string, value: string): string {
  const out = substituteNames(value, ctx.names)
  checkMixed(ctx, field, out)
  return out
}

function labelOf(ctx: Ctx, nodeId: string | null | undefined): string {
  return (nodeId ? ctx.labels.get(nodeId)?.text : undefined) ?? WORDS[ctx.lang].unbound
}

/** A sentence in the prompt language: capitalised (en) and closed. */
function sentence(ctx: Ctx, text: string): string {
  return endSentence(ctx.lang === 'en' ? capitalize(text) : text, ctx.lang)
}

function intentSentence(ctx: Ctx, shot: Shot): string | null {
  const intent = shot.shot.intent
  if (typeof intent !== 'string' || !intent.trim()) return null
  return sentence(ctx, free(ctx, `${shot.cutId}.intent`, intent.trim()))
}

function visibleSentences(ctx: Ctx, shot: Shot): string[] {
  const W = WORDS[ctx.lang]
  const out: string[] = []
  for (const v of shot.visible) {
    const label = ctx.labels.get(v.nodeId)?.text
    if (!label) continue
    if (v.kind === 'prop') {
      out.push(ctx.lang === 'en' ? sentence(ctx, `${label} is ${SIDE_PHRASE.en[v.side]}`) : `${label}在${SIDE_PHRASE.zh[v.side]}。`)
      continue
    }
    if (shot.script.some((s) => s.kind === 'action' && s.nodeId === v.nodeId)) continue
    out.push(characterSentence(ctx, label, v, W))
  }
  return out
}

function characterSentence(ctx: Ctx, label: string, v: ShotVisible, W: (typeof WORDS)[PromptLang]): string {
  const where = v.foreground ? FOREGROUND_PHRASE[ctx.lang][v.side] : SIDE_PHRASE[ctx.lang][v.side]
  const verb = v.moving ? W.walks : W.stands
  return ctx.lang === 'en' ? sentence(ctx, `${label} ${verb} ${where}`) : `${label}在${where}${verb}。`
}

function actionSentence(ctx: Ctx, item: ShotScriptItem): string {
  const label = labelOf(ctx, item.nodeId)
  const text = free(ctx, `${item.id}.text`, item.text.trim())
  return sentence(ctx, ctx.lang === 'en' ? `${label} ${text}` : `${label}${text}`)
}

function toneOf(ctx: Ctx, item: ShotScriptItem): string | null {
  return item.tone && item.tone.trim() ? free(ctx, `${item.id}.tone`, item.tone.trim()) : null
}

/** ranges dialogue: en `<label> says in a <tone> tone: "..."`, zh `<label><tone>地说：“...”`; voice-over marked. */
function rangesDialogue(ctx: Ctx, item: ShotScriptItem): string {
  const W = WORDS[ctx.lang]
  const label = labelOf(ctx, item.nodeId)
  const tone = toneOf(ctx, item)
  if (ctx.lang === 'en') {
    const who = item.offscreen ? `${label} ${W.voiceOver}` : label
    const head = tone ? `${who} says in a ${tone} tone` : item.offscreen ? who : `${who} says`
    return `${capitalize(head)}: "${item.text}"`
  }
  const who = item.offscreen ? `${label}${W.voiceOver}` : label
  const head = tone ? `${who}${tone}地说` : item.offscreen ? who : `${who}说`
  return `${head}：“${item.text}”`
}

function scriptSentences(ctx: Ctx, shot: Shot, dialogue: (item: ShotScriptItem) => string): string[] {
  return shot.script.map((item) => (item.kind === 'action' ? actionSentence(ctx, item) : dialogue(item)))
}

/** First mention of `label` not followed by a possessive 's (the description must not split "<Picture 2>'s"). */
function mentionAt(text: string, label: string): number {
  let at = text.indexOf(label)
  const first = at
  while (at >= 0 && /^['’]s\b/.test(text.slice(at + label.length))) at = text.indexOf(label, at + label.length)
  return at >= 0 ? at : first
}

/** Insert each label's description after its first mention in this prompt (ranges). */
function describeFirstMentions(ctx: Ctx, text: string): string {
  const W = WORDS[ctx.lang]
  const hits: { at: number; label: Label }[] = []
  const seen = new Set<string>()
  for (const label of ctx.labels.values()) {
    if (!label.description || ctx.described.has(label.text) || seen.has(label.text)) continue
    const at = mentionAt(text, label.text)
    if (at < 0) continue
    seen.add(label.text)
    hits.push({ at, label })
  }
  hits.sort((a, b) => b.at - a.at)
  let out = text
  for (const { at, label } of hits) {
    const end = at + label.text.length
    out = `${out.slice(0, end)}${W.descOpen}${label.description}${W.descClose}${out.slice(end)}`
    ctx.described.add(label.text)
  }
  return out
}

function rangeOf(ctx: Ctx, shot: Shot): string {
  return formatPromptRange(
    { frameStart: shot.edit.frameStart - ctx.editStart, frameEnd: shot.edit.frameEnd - ctx.editStart },
    ctx.fps,
  )
}

function rangesHeader(ctx: Ctx, shot: Shot): string[] {
  const { size, move, angle } = shot.shot
  const out: string[] = []
  if (ctx.lang === 'en') {
    const kind = [size && SIZE_PHRASE.en[size], move && MOVE_PHRASE.en[move]].filter(Boolean).join(' ')
    const head = [kind && `${kind} ${WORDS.en.shot}`, angle && ANGLE_PHRASE.en[angle]].filter(Boolean).join(', ')
    if (head) out.push(sentence(ctx, head))
  } else {
    const head = [size && SIZE_PHRASE.zh[size], move && MOVE_PHRASE.zh[move], angle && ANGLE_PHRASE.zh[angle]].filter(Boolean)
    if (head.length > 0) out.push(`${head.join('，')}。`)
  }
  const to = shot.move?.to
  const target = shot.move ? MOVE_TARGET[ctx.lang][shot.move.kind] : undefined
  if (to && target) out.push(fill(target, { size: SIZE_NOUN[ctx.lang][to] }))
  return out
}

/** Which plate pictures this shot's background matches (null without plates). */
function plateSentence(ctx: Ctx, shot: Shot): string | null {
  const pics = ctx.plates.get(shot.cutId) ?? []
  const P = PLATE_PHRASE[ctx.lang]
  if (pics.length === 0) return null
  if (pics.length === 1) return fill(P.one, { a: pics[0] })
  if (pics.length === 2) return fill(P.two, { a: pics[0], b: pics[1] })
  return fill(P.three, { a: pics[0], b: pics.slice(1, -1).join(P.sceneJoin), c: pics[pics.length - 1] })
}

const hasPlates = (ctx: Ctx): boolean => ctx.plateShot.size > 0 || ctx.anchor !== null

/** Setting text without its closing full stop, for templates that close the sentence themselves. */
const openSetting = (text: string): string => text.replace(/[.。!?！？…]+$/u, '')

function rangesShot(ctx: Ctx, shot: Shot): string {
  const parts = [
    ...rangesHeader(ctx, shot),
    plateSentence(ctx, shot),
    intentSentence(ctx, shot),
    ...visibleSentences(ctx, shot),
    ...scriptSentences(ctx, shot, (item) => rangesDialogue(ctx, item)),
  ].filter((p): p is string => !!p)
  return describeFirstMentions(ctx, `${rangeOf(ctx, shot)} ${parts.join(WORDS[ctx.lang].sentenceJoin)}`)
}

/** Read the setting text once per prompt (names substituted, reported as field setting.text). */
function useSetting(ctx: Ctx, text: string | null | undefined): void {
  ctx.setting = typeof text === 'string' && text.trim() ? free(ctx, 'setting.text', text.trim()) : null
}

function settingTextLine(ctx: Ctx): string | null {
  return ctx.setting ? `${WORDS[ctx.lang].setting}${endSentence(ctx.setting, ctx.lang)}` : null
}

function scenePictures(ctx: Ctx, scene: ScenePicture[]): string {
  const W = WORDS[ctx.lang]
  const items = scene.map((s) => {
    const description = s.description ? free(ctx, `${s.refId}.description`, s.description) : ''
    return description ? `${s.picture}${W.descOpen}${description}${W.descClose}` : s.picture
  })
  return items.join(PLATE_PHRASE[ctx.lang].sceneJoin)
}

/** The scene lines of a ranges prompt: setting text and scene references in one line, or the plate room line. */
function sceneLines(ctx: Ctx, scene: ScenePicture[]): string[] {
  const W = WORDS[ctx.lang]
  const P = PLATE_PHRASE[ctx.lang]
  if (ctx.anchor) {
    const body = ctx.setting
      ? fill(P.anchor, { a: ctx.anchor, setting: openSetting(ctx.setting) })
      : fill(P.anchorRoom, { a: ctx.anchor })
    if (scene.length > 0) return [fill(P.settingWithScene, { setting: body, pictures: scenePictures(ctx, scene) })]
    return [`${W.setting}${body}${W.sentenceEnd}`]
  }
  if (ctx.setting && scene.length > 0) {
    return [fill(PLATE_PHRASE[ctx.lang].settingWithScene, { setting: openSetting(ctx.setting), pictures: scenePictures(ctx, scene) })]
  }
  const text = settingTextLine(ctx)
  if (text) return [text]
  if (scene.length > 0) return [`${W.setting}${scenePictures(ctx, scene)}${W.sentenceEnd}`]
  return hasPlates(ctx) ? [PLATE_PHRASE[ctx.lang].room] : []
}

/** Characters visible in these shots that have an identity colour, in node order (D-09). */
function figuresOf(ctx: Ctx, shots: Shot[]): { nodeId: string; colour: PaletteId }[] {
  const visible = new Set(shots.flatMap((s) => s.visible.filter((v) => v.kind === 'character').map((v) => v.nodeId)))
  return [...ctx.colors].filter(([id]) => visible.has(id)).map(([nodeId, colour]) => ({ nodeId, colour }))
}

/** ranges: one mapping line per visible character, then the guard; descriptions at their first mention. */
function figureLines(ctx: Ctx, shots: Shot[]): string[] {
  const F = FIGURE_PHRASE[ctx.lang]
  const figures = figuresOf(ctx, shots)
  if (figures.length === 0) return []
  const lines = figures.map(({ nodeId, colour }) => {
    const label = labelOf(ctx, nodeId)
    const values = { colour: COLOR_WORD[ctx.lang][colour], label, picture: label }
    return describeFirstMentions(ctx, fill(ctx.pictured.has(nodeId) ? F.bound : F.unbound, values))
  })
  return [...lines, F.guard]
}

function rangesPrompt(ctx: Ctx, shots: Shot[], scene: ScenePicture[]): { text: string; perShot: string[] } {
  const lines = [...sceneLines(ctx, scene), ...figureLines(ctx, shots)]
  const perShot = shots.map((shot) => rangesShot(ctx, shot))
  return { text: [...lines, ...perShot].join('\n'), perShot }
}

/** MM:SS.mmm for h3-shots cut times. */
function h3Time(frame: number, fps: number): string {
  const ms = Math.round((frame / fps) * 1000)
  const mm = Math.floor(ms / 60000)
  const ss = Math.floor(ms / 1000) % 60
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`
}

function h3Dialogue(ctx: Ctx, shot: Shot, item: ShotScriptItem, nextInPrompt: boolean): string {
  const label = labelOf(ctx, item.nodeId)
  if (!ctx.speakers.has(item.nodeId)) ctx.speakers.set(item.nodeId, ctx.speakers.size + 1)
  const tone = toneOf(ctx, item)
  const verb = item.offscreen ? H3_TEXT.voiceOver : H3_TEXT.says
  let out = `${capitalize(label)} (S${ctx.speakers.get(item.nodeId)}) ${verb}${tone ? ` in a ${tone} tone` : ''}: `
  out += `<d>[${dialogueLanguage(item.text)}] ${item.text}</d>`
  if (item.offscreen && shot.visible.some((v) => v.nodeId === item.nodeId)) out += H3_TEXT.lipsClosed
  if (item.continuesIntoNext) out += nextInPrompt ? H3_TEXT.sceneTransOut : H3_TEXT.cutoff
  return out
}

function h3Shot(ctx: Ctx, shots: Shot[], i: number): string {
  const shot = shots[i]
  const { size, move, angle } = shot.shot
  const framing = [size ? SIZE_NOUN.en[size] : H3_TEXT.noSize, angle ? H3_ANGLE[angle] : ''].filter(Boolean).join(' ')
  // with plates the setting text sits in the plate lines of subject_definitions instead
  const place = ctx.setting && !hasPlates(ctx) ? `${endSentence(fill(H3_TEXT.place, { setting: ctx.setting }), 'en')} ` : ''
  const head =
    i === 0
      ? `${H3_TEXT.firstShot}${place}${endSentence(capitalize(framing), 'en')}`
      : `${fill(H3_TEXT.cut, { n: String(i + 1), time: h3Time(shot.edit.frameStart - ctx.editStart, ctx.fps) })}${framing}.`
  const carried = i > 0 && shots[i - 1].script.some((s) => s.kind === 'dialogue' && s.continuesIntoNext)
  const camera = move
    ? fill(H3_CAMERA[move], {
        to: shot.move?.to ? ` to ${SIZE_NOUN.en[shot.move.to]}` : '',
        subject: shot.move?.subjectId ? labelOf(ctx, shot.move.subjectId) : 'the subject',
      })
    : null
  const nextInPrompt = i < shots.length - 1
  const parts = [
    head,
    carried ? H3_TEXT.sceneTransIn : null,
    camera,
    plateSentence(ctx, shot),
    intentSentence(ctx, shot),
    ...visibleSentences(ctx, shot),
    ...scriptSentences(ctx, shot, (item) => h3Dialogue(ctx, shot, item, nextInPrompt)),
  ].filter((p): p is string => !!p)
  return parts.join(' ')
}

function h3Prompt(ctx: Ctx, shots: Shot[], pictures: SegmentPicture[], refById: Map<string, ReferenceBinding>) {
  const defs: string[] = []
  const figures = figuresOf(ctx, shots)
  const colourOf = new Map(figures.map((f) => [f.nodeId, COLOR_WORD.en[f.colour]]))
  let subject = 0
  for (const p of pictures) {
    if (isPlatePicture(p) && ctx.anchor) {
      defs.push(
        ctx.setting
          ? fill(H3_TEXT.setting, { picture: p.picture, description: openSetting(ctx.setting) })
          : fill(H3_TEXT.settingBare, { picture: p.picture }),
      )
      continue
    }
    if (isPlatePicture(p)) {
      const values = { picture: p.picture, k: String(ctx.plateShot.get(p.plateId) ?? 1) }
      defs.push(
        ctx.setting
          ? fill(H3_TEXT.plateSetting, { ...values, setting: openSetting(ctx.setting) })
          : fill(H3_TEXT.plateSettingBare, values),
      )
      continue
    }
    const b = refById.get(p.refId)
    const description = b?.description ? free(ctx, `${b.id}.description`, b.description) : ''
    if (p.bind.type === 'scene') {
      defs.push(fill(description ? H3_TEXT.setting : H3_TEXT.settingBare, { picture: p.picture, description }))
      continue
    }
    subject++
    const head = fill(p.bind.type === 'prop' ? H3_TEXT.subjectProp : H3_TEXT.subject, { subject: `<Subject ${subject}>`, picture: p.picture })
    const colour = p.bind.type === 'character' && p.bind.nodeId ? colourOf.get(p.bind.nodeId) : undefined
    const figure = colour ? fill(H3_TEXT.subjectFigure, { colour }) : ''
    defs.push(`${head}${description ? `, ${description}` : ''}${figure}.`)
  }
  for (const f of figures) {
    if (!ctx.pictured.has(f.nodeId)) defs.push(fill(H3_TEXT.figure, { colour: colourOf.get(f.nodeId)!, label: labelOf(ctx, f.nodeId) }))
  }
  if (figures.length > 0) defs.push(H3_TEXT.figureGuard)
  const perShot = shots.map((_, i) => h3Shot(ctx, shots, i))
  const text = ['subject_definitions:', ...defs, 'detailed_description:', ...perShot, H3_TEXT.soundscape, H3_TEXT.music].join('\n')
  return { text, perShot }
}

function finish(ctx: Ctx, built: { text: string; perShot: string[] }, maxWords: number | null): CompiledPrompt {
  // descriptions written in this prompt: after a first mention (ranges) or as the label itself (no picture here)
  for (const label of ctx.labels.values()) {
    if (!label.descField) continue
    const used = label.description ? ctx.described.has(label.text) : built.text.includes(label.text)
    if (used) checkMixed(ctx, label.descField, label.description ?? label.text)
  }
  const words = countWords(built.text)
  const warnings: PromptWarning[] = []
  if (ctx.mixed.length > 0) warnings.push({ code: 'PROMPT_MIXED_LANGUAGE', fields: [...ctx.mixed] })
  if (maxWords !== null && words > maxWords) warnings.push({ code: 'PROMPT_TOO_LONG', words, limit: maxWords })
  return { text: built.text, perShot: built.perShot, words, warnings }
}

/** Bundle prompt.md body: always style 'ranges', sequence time, bundle-global <Picture N>. */
export function compileSequencePrompt(
  shots: Shot[],
  refs: NumberedReference[],
  opts: { lang: PromptLang; fps: number; nodes: NodeNames; setting?: string | null },
): CompiledPrompt {
  const pictureOf = new Map<string, { picture: string; binding: ReferenceBinding | null }>()
  const scene: ScenePicture[] = []
  for (const r of refs) {
    const picture = fill(BUNDLE_REF_SYNTAX, { n: String(r.n) })
    if (r.bind.type === 'scene') scene.push({ picture, refId: r.id, description: r.description })
    else if (r.bind.nodeId) pictureOf.set(r.bind.nodeId, { picture, binding: r })
  }
  const ctx = newCtx(opts.lang, opts.lang === 'en', opts.fps, 0, opts.nodes, pictureOf, refs, false)
  useSetting(ctx, opts.setting)
  return finish(ctx, rangesPrompt(ctx, shots, scene), null)
}

/** Segment prompt.txt: segment-local time (edit frame - editStart) and the segment's <Picture 1..k>. */
export function compileSegmentPrompt(
  shots: Shot[],
  pictures: SegmentPicture[],
  refs: ReferenceBinding[],
  opts: {
    lang: PromptLang
    style: PromptStyle
    fps: number
    editStart: number
    nodes: NodeNames
    maxWords: number | null
    setting?: string | null
    /** plates.ts byCut: cutId -> plate ids in frame order (plate pictures are matched by plateId) */
    plates?: Record<string, string[]>
    /** plate rule 'anchor' (D-20): the segment's plate picture is the setting; no per-shot plate sentence */
    anchor?: boolean
  },
): CompiledPrompt {
  const h3 = opts.style === 'h3-shots'
  const refById = new Map(refs.map((r) => [r.id, r]))
  const pictureOf = new Map<string, { picture: string; binding: ReferenceBinding | null }>()
  const scene: ScenePicture[] = []
  const platePicture = new Map<string, string>()
  let subject = 0
  for (const p of pictures) {
    if (isPlatePicture(p)) {
      platePicture.set(p.plateId, p.picture)
      continue
    }
    const binding = refById.get(p.refId) ?? null
    if (p.bind.type === 'scene') {
      scene.push({ picture: p.picture, refId: p.refId, description: binding?.description ?? '' })
    } else if (p.bind.nodeId) {
      subject++
      pictureOf.set(p.bind.nodeId, { picture: h3 ? `<Subject ${subject}>` : p.picture, binding })
    }
  }
  // h3-shots: English body whatever opts.lang (see the header comment)
  const lang: PromptLang = h3 ? 'en' : opts.lang
  const ctx = newCtx(lang, lang === 'en', opts.fps, opts.editStart, opts.nodes, pictureOf, refs, h3)
  useSetting(ctx, opts.setting)
  // anchor: the one plate picture is the setting line; otherwise each shot cites its own plates
  if (opts.anchor) ctx.anchor = pictures.find(isPlatePicture)?.picture ?? null
  shots.forEach((shot, i) => {
    if (ctx.anchor) return
    const ids = (opts.plates?.[shot.cutId] ?? []).filter((id) => platePicture.has(id))
    if (ids.length === 0) return
    ctx.plates.set(shot.cutId, ids.map((id) => platePicture.get(id)!))
    for (const id of ids) if (!ctx.plateShot.has(id)) ctx.plateShot.set(id, i + 1)
  })
  const built = h3 ? h3Prompt(ctx, shots, pictures, refById) : rangesPrompt(ctx, shots, scene)
  return finish(ctx, built, opts.maxWords)
}
