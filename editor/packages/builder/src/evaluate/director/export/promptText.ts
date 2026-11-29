// Topview Director: prompt phrase tables and text helpers (EXP-02, D-07, RESEARCH Pattern 7). Every word the prompt
// compiler writes itself comes from these tables; camera node names are never copied into a prompt. The exporter
// never translates: free text is kept as written (prompt.ts reports Chinese text in an English prompt). Pure.
import type { PaletteId } from '../colors'
import type { ShotAngle, ShotMove, ShotSize } from '../cuts'
import type { ShotSide } from './shotList'

export type PromptLang = 'en' | 'zh'

/** ranges style: shot size in the "<Size> <move> shot" header (en) or 景别 (zh). */
export const SIZE_PHRASE: Record<PromptLang, Record<ShotSize, string>> = {
  en: { wide: 'wide', full: 'full', medium: 'medium', close: 'close-up', 'extreme-close': 'extreme close-up' },
  zh: { wide: '远景', full: '全景', medium: '中景', close: '近景', 'extreme-close': '特写' },
}

export const MOVE_PHRASE: Record<PromptLang, Record<ShotMove, string>> = {
  en: { static: 'static', 'push-in': 'push-in', 'pull-out': 'pull-out', pan: 'panning', track: 'tracking', follow: 'follow' },
  zh: { static: '固定镜头', 'push-in': '推镜头', 'pull-out': '拉镜头', pan: '摇镜头', track: '移镜头', follow: '跟拍' },
}

export const ANGLE_PHRASE: Record<PromptLang, Record<ShotAngle, string>> = {
  en: { high: 'high angle', 'eye-level': 'eye level', low: 'low angle' },
  zh: { high: '俯拍', 'eye-level': '平视', low: '仰拍' },
}

/** A size as a noun phrase with its article (move targets, h3 shot headers). */
export const SIZE_NOUN: Record<PromptLang, Record<ShotSize, string>> = {
  en: {
    wide: 'a wide shot',
    full: 'a full shot',
    medium: 'a medium shot',
    close: 'a close-up',
    'extreme-close': 'an extreme close-up',
  },
  zh: SIZE_PHRASE.zh,
}

/** Push-in / pull-out with a target size; {size} = SIZE_NOUN. */
export const MOVE_TARGET: Record<PromptLang, Partial<Record<ShotMove, string>>> = {
  en: { 'push-in': 'The camera pushes in to {size}.', 'pull-out': 'The camera pulls out to {size}.' },
  zh: { 'push-in': '镜头推至{size}。', 'pull-out': '镜头拉至{size}。' },
}

export const SIDE_PHRASE: Record<PromptLang, Record<ShotSide, string>> = {
  en: { left: 'on the left', center: 'in the centre', right: 'on the right' },
  zh: { left: '画面左侧', center: '画面中间', right: '画面右侧' },
}

/** The over-the-shoulder character of an OTS framing: "in the foreground on the left" / "前景左侧". */
export const FOREGROUND_PHRASE: Record<PromptLang, Record<ShotSide, string>> = {
  en: { left: 'in the foreground on the left', center: 'in the foreground', right: 'in the foreground on the right' },
  zh: { left: '前景左侧', center: '前景', right: '前景右侧' },
}

/**
 * Environment plates (D-15, 04-17), ranges style: which plate picture(s) the shot background matches, after the shot
 * header; the scene line when there is no setting text and no scene reference; the setting text merged with scene
 * reference pictures into one line. {a} {b} {c} = plate pictures in frame order, {setting}, {pictures}.
 * Plate rule 'anchor' (D-20, 04-23): the one plate is the setting itself, not a camera view: `anchor` / `anchorRoom`
 * are the body of the `Setting: ` line (merged with scene reference pictures like the setting text).
 */
export const PLATE_PHRASE: Record<
  PromptLang,
  {
    one: string
    two: string
    three: string
    room: string
    settingWithScene: string
    sceneJoin: string
    anchor: string
    anchorRoom: string
  }
> = {
  en: {
    one: 'The background matches {a}.',
    two: 'The view moves from {a} to {b}.',
    three: 'The view moves from {a} through {b} to {c}.',
    room: 'Setting: the room shown in the reference pictures.',
    settingWithScene: 'Setting: {setting}, as shown in {pictures}.',
    sceneJoin: ', ',
    anchor: '{a}, {setting}',
    anchorRoom: 'the room in {a}',
  },
  zh: {
    one: '背景同{a}。',
    two: '画面从{a}移到{b}。',
    three: '画面从{a}经{b}移到{c}。',
    room: '场景：参考图中的房间。',
    settingWithScene: '场景：{setting}，如{pictures}所示。',
    sceneJoin: '、',
    anchor: '{a}，{setting}',
    anchorRoom: '{a}中的房间',
  },
}

/** Identity colour words (D-09), palette order (colors.ts IDENTITY_PALETTE). */
export const COLOR_WORD: Record<PromptLang, Record<PaletteId, string>> = {
  en: {
    blue: 'blue', red: 'red', green: 'green', yellow: 'yellow', pink: 'pink',
    cyan: 'cyan', purple: 'purple', lime: 'lime', navy: 'navy', teal: 'teal',
  },
  zh: {
    blue: '蓝色', red: '红色', green: '绿色', yellow: '黄色', pink: '粉色',
    cyan: '青色', purple: '紫色', lime: '黄绿色', navy: '深蓝色', teal: '蓝绿色',
  },
}

/**
 * Identity colour mapping (D-09), ranges style (h3 profile only): after the scene lines, one line per character
 * visible in the prompt's shots (node order), then the guard line. {picture} = the character's picture (with its
 * description at the first mention), {label} = the label of a character without a picture here, {colour} = COLOR_WORD.
 */
export const FIGURE_PHRASE: Record<PromptLang, { bound: string; unbound: string; guard: string }> = {
  en: {
    bound: 'In <Video 1>, {picture} is the {colour} figure.',
    unbound: 'In <Video 1>, the {colour} figure is {label}.',
    guard: 'The coloured figures in <Video 1> only mark who is who; clothing and appearance come from the pictures.',
  },
  zh: {
    bound: '<Video 1>中，{picture}是{colour}人形。',
    unbound: '<Video 1>中，{colour}人形是{label}。',
    guard: '<Video 1>中的颜色只用来区分人物，服装和外貌以参考图为准。',
  },
}

export const WORDS: Record<
  PromptLang,
  {
    setting: string
    shot: string
    walks: string
    stands: string
    voiceOver: string
    unbound: string
    unboundProp: string
    sentenceEnd: string
    sentenceJoin: string
    descOpen: string
    descClose: string
  }
> = {
  en: {
    setting: 'Setting: ',
    shot: 'shot',
    walks: 'walks',
    stands: 'stands',
    voiceOver: '(voice-over)',
    unbound: 'a person',
    unboundProp: 'an object',
    sentenceEnd: '.',
    sentenceJoin: ' ',
    descOpen: ' (',
    descClose: ')',
  },
  zh: {
    setting: '场景：',
    shot: '',
    walks: '行走',
    stands: '站立',
    voiceOver: '（画外音）',
    unbound: '一个人',
    unboundProp: '一个物体',
    sentenceEnd: '。',
    sentenceJoin: '',
    descOpen: '（',
    descClose: '）',
  },
}

/**
 * h3-shots wording, from the official H3 prompt guide (camera table: Push In / Pull Out / Pan / Truck / Tracking
 * Shot / Static Shot). The guide writes the body in English, so these are English only.
 */
export const H3_ANGLE: Record<ShotAngle, string> = { high: 'from a high angle', 'eye-level': 'at eye level', low: 'from a low angle' }

export const H3_CAMERA: Record<ShotMove, string> = {
  static: 'The camera holds a static shot.',
  'push-in': 'The camera pushes in{to}.',
  'pull-out': 'The camera pulls out{to}.',
  pan: 'The camera pans across the scene.',
  track: 'The camera trucks sideways with the action.',
  follow: 'A tracking shot follows {subject}.',
}

export const H3_TEXT = {
  firstShot: '[Shot 1] ',
  /** scene setting text (D-16) at the start of [Shot 1] when no plate carries it */
  place: 'The scene takes place in {setting}',
  cut: '[Shot {n}] At {time}, the shot cuts to ',
  noSize: 'a new shot',
  subject: '{subject} is the person in {picture}',
  subjectProp: '{subject} is the object in {picture}',
  /** identity colour (D-09) closing a visible character's subject line; {colour} = COLOR_WORD.en */
  subjectFigure: '; in <Video 1> they are the {colour} figure',
  /** a visible character without a picture in this segment, after the subject lines */
  figure: 'In <Video 1>, the {colour} figure is {label}.',
  /** once, the last subject_definitions line, when any figure line was written */
  figureGuard: 'The coloured figures in <Video 1> only mark who is who; clothing and appearance come from the pictures.',
  setting: '{picture} shows the setting: {description}.',
  /** a scene picture without description, or the anchor plate (04-23) without setting text */
  settingBare: '{picture} shows the setting.',
  /** a plate picture (04-17) in subject_definitions; {k} = the first shot of the segment that uses it */
  plateSetting: '{picture} shows the setting from the shot {k} camera: {setting}.',
  plateSettingBare: '{picture} shows the setting from the shot {k} camera.',
  says: 'says',
  voiceOver: 'says in an off-screen voiceover',
  lipsClosed: ' while their lips remain completely closed.',
  sceneTransOut: ' <scenetrans> The line continues seamlessly across the cut.',
  sceneTransIn: '<scenetrans> The line from the previous shot carries over.',
  cutoff: ' <cutoff>',
  soundscape: 'overall_soundscape: Quiet indoor room tone.',
  music: 'non_diegetic_music: N/A',
} as const

const HAN = /\p{Script=Han}/u
const HAN_ALL = /\p{Script=Han}/gu
const WORDISH = /[\p{L}\p{N}]/u

export function hasHan(text: string): boolean {
  return HAN.test(text)
}

/** Whitespace tokens (with a letter or digit) plus one per Han character. */
export function countWords(text: string): number {
  const han = text.match(HAN_ALL)?.length ?? 0
  const tokens = text
    .replace(HAN_ALL, ' ')
    .split(/\s+/)
    .filter((t) => WORDISH.test(t)).length
  return han + tokens
}

/** Dialogue language tag for <d>[Language] ...</d>: Han characters -> Chinese, otherwise English. */
export function dialogueLanguage(text: string): 'Chinese' | 'English' {
  return hasHan(text) ? 'Chinese' : 'English'
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Replace every name with its label in one pass, longest name first (so 铁头刘二 wins over 铁头刘). Names made of
 * Latin letters or digits only match whole words.
 */
export function substituteNames(text: string, names: { name: string; label: string }[]): string {
  const list = names.filter((n) => n.name.length > 0).sort((a, b) => b.name.length - a.name.length || (a.name < b.name ? -1 : 1))
  if (list.length === 0 || !text) return text
  const labels = new Map(list.map((n) => [n.name, n.label]))
  const alt = list
    .map((n) => (/^[A-Za-z0-9_ ]+$/.test(n.name) ? `(?<![A-Za-z0-9_])${escapeRe(n.name)}(?![A-Za-z0-9_])` : escapeRe(n.name)))
    .join('|')
  return text.replace(new RegExp(alt, 'g'), (m) => labels.get(m) ?? m)
}

/** First letter upper-cased when it is a lower-case Latin letter. */
export function capitalize(text: string): string {
  return text.length > 0 && /[a-z]/.test(text[0]) ? text[0].toUpperCase() + text.slice(1) : text
}

/** Close a sentence with the language's full stop unless it already ends in one. */
export function endSentence(text: string, lang: PromptLang): string {
  const t = text.trim()
  if (!t) return t
  return /[.!?。！？…]$/.test(t) ? t : t + WORDS[lang].sentenceEnd
}

/** "<Picture {n}>" style templates. */
export function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? values[k] : m))
}
