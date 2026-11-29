// Topview Director: prompt compiler (EXP-02, D-07, D-08, RESEARCH Pattern 7). Wave 0 tests on the export fixture
// (04-02): styles 'ranges' (D-07) and 'h3-shots' (official H3 grammar), languages en and zh, name substitution,
// mixed-language report, segment-local time, word count. Segments come from planSegments: [c1] [c2] [c3 + c4].
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'vitest'
import type { DirectorDocument, DraftNode } from '../../../../contract/types'
import { buildExportPlan } from '../exportPlan'
import type { ExportOptions } from '../exportPlan'
import { planPlates } from '../plates'
import { H3_PROFILE } from '../profiles'
import { compileSegmentPrompt, compileSequencePrompt, nodeNamesOf } from '../prompt'
import type { CompiledPrompt, NodeNames, PromptLang } from '../prompt'
import { ANGLE_PHRASE, MOVE_PHRASE, SIZE_PHRASE, countWords, hasHan } from '../promptText'
import { numberBundleReferences, referenceBindings, segmentPictures } from '../references'
import type { ReferenceBinding, SegmentPicture, SegmentPlates } from '../references'
import { planSegments } from '../segments'
import { compileShotList } from '../shotList'
import type { Shot } from '../shotList'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)
const load = (): DirectorDocument => JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
const loadSet = (): DirectorDocument =>
  JSON.parse(readFileSync(join(dirname(FIXTURE), 'director-export-set-scene.json'), 'utf8')) as DirectorDocument

function shotsOf(doc: DirectorDocument): Shot[] {
  const r = compileShotList(doc, null)
  if (!r.ok) throw new Error(r.message)
  return r.shots
}

function segmentsOf(shots: Shot[]): Shot[][] {
  const plan = planSegments(shots.map((s) => ({ cutId: s.cutId, frames: s.frames })), H3_PROFILE, { fps: 24 })
  if (!plan.ok) throw new Error(plan.message)
  return plan.segments.map((seg) => seg.cutIds.map((id) => shots.find((s) => s.cutId === id)!))
}

function picturesOf(index: number, shots: Shot[], bindings: ReferenceBinding[]): SegmentPicture[] {
  const r = segmentPictures(index, shots, bindings, H3_PROFILE)
  if (!r.ok) throw new Error(r.message)
  return r.pictures
}

const DOC = load()
const SHOTS = shotsOf(DOC)
const BINDINGS = referenceBindings(DOC)
const REFS = numberBundleReferences(BINDINGS, SHOTS)
const NODES = nodeNamesOf(DOC)
const SEGMENTS = segmentsOf(SHOTS)
const editStartOf = (seg: Shot[]): number => seg[0].edit.frameStart

const sequence = (lang: PromptLang, shots = SHOTS, refs = REFS, nodes = NODES, setting?: string): CompiledPrompt =>
  compileSequencePrompt(shots, refs, { lang, fps: 24, nodes, setting })

function segment(
  i: number,
  style: 'ranges' | 'h3-shots',
  lang: PromptLang = 'en',
  opts: { shots?: Shot[]; bindings?: ReferenceBinding[]; maxWords?: number | null; setting?: string } = {},
): CompiledPrompt {
  const shots = opts.shots ?? SEGMENTS[i - 1]
  const bindings = opts.bindings ?? BINDINGS
  return compileSegmentPrompt(shots, picturesOf(i, shots, bindings), bindings, {
    lang, style, fps: 24, editStart: editStartOf(shots), nodes: NODES, maxWords: opts.maxWords ?? null, setting: opts.setting,
  })
}

const count = (text: string, needle: string): number => text.split(needle).length - 1

/** Text outside quoted dialogue ("..." / “...” / <d>...</d>). */
const outsideDialogue = (text: string): string =>
  text.replace(/<d>[\s\S]*?<\/d>/g, ' ').replace(/"[^"]*"/g, ' ').replace(/“[^”]*”/g, ' ')

/** Identity colour mapping (D-09): defaults blue (铁头刘) and red (掌柜) in node order; guard lines. */
const EN_GUARD = 'The coloured figures in <Video 1> only mark who is who; clothing and appearance come from the pictures.'
const ZH_GUARD = '<Video 1>中的颜色只用来区分人物，服装和外貌以参考图为准。'
const H3_GUARD = EN_GUARD
const EN_MAPPING = [
  'In <Video 1>, <Picture 2> (a stocky bald man in a grey robe) is the blue figure.',
  'In <Video 1>, <Picture 3> (an old innkeeper with a thin grey beard) is the red figure.',
  EN_GUARD,
]
/** The same nodes without colours: no mapping lines (pre-D-09 placement of descriptions). */
const COLOURLESS: NodeNames = new Map([...NODES].map(([id, n]) => [id, { name: n.name, kind: n.kind }]))

const CHARACTER_NAMES = DOC.content.nodes.filter((n) => n.type === 'character').map((n) => n.name as string)
const BOUND_PROP_NAMES = DOC.content.nodes
  .filter((n) => n.type === 'prop' && BINDINGS.some((b) => b.bind.nodeId === n.id))
  .map((n) => n.name as string)
const CAMERA_NAMES = DOC.content.nodes.filter((n) => n.type === 'camera').map((n) => n.name as string)
const ZH_PHRASES = [
  ...Object.values(SIZE_PHRASE.zh), ...Object.values(MOVE_PHRASE.zh), ...Object.values(ANGLE_PHRASE.zh),
]

function assertNoBareNames(p: CompiledPrompt, lang: PromptLang, what: string) {
  const rest = outsideDialogue(p.text)
  assert.ok(CHARACTER_NAMES.length === 2, 'fixture has two characters')
  for (const name of [...CHARACTER_NAMES, ...BOUND_PROP_NAMES]) assert.ok(!rest.includes(name), `${what}: bare name ${name}`)
  for (const name of CAMERA_NAMES) {
    // zh: a camera named like a phrase-table word (跟拍, 全景) is the phrase, not the name; 掌柜特写 is caught above
    if (lang === 'zh' && ZH_PHRASES.some((w) => name === w || w.includes(name))) continue
    assert.ok(!rest.includes(name), `${what}: camera node name ${name}`)
  }
  assert.ok(!outsideDialogue(p.text).includes('undefined') && !p.text.includes('null'), `${what}: no undefined/null`)
}

describe('sequence prompt (bundle prompt.md, ranges, global <Picture N>)', () => {
  const EN = sequence('en')

  test('one entry per cut with the Phase 2 time range and shot wording', () => {
    assert.equal(EN.perShot.length, 4)
    assert.deepEqual(EN.perShot.map((s) => s.slice(0, s.indexOf(']') + 1)), [
      '[0:00-0:06]', '[0:06-0:11.5]', '[0:11.5-0:12.5]', '[0:12.5-0:15]',
    ])
    assert.ok(EN.perShot[0].startsWith('[0:00-0:06] Medium follow shot, eye level. '), EN.perShot[0])
    assert.ok(EN.perShot[1].startsWith('[0:06-0:11.5] Wide static shot, eye level. '), EN.perShot[1])
    assert.ok(EN.perShot[3].includes('The camera pushes in to an extreme close-up.'), EN.perShot[3])
    assert.ok(EN.text.startsWith('Setting: <Picture 1> (a dim wooden tavern interior).\n'), EN.text)
    assert.equal(EN.text, ['Setting: <Picture 1> (a dim wooden tavern interior).', ...EN_MAPPING, ...EN.perShot].join('\n'))
  })

  test('labels: description only at the first mention; names replaced in the intent', () => {
    assert.equal(count(EN.text, '<Picture 2> (a stocky bald man in a grey robe)'), 1)
    assert.equal(count(EN.text, '(a stocky bald man in a grey robe)'), 1)
    assert.equal(count(EN.text, '<Picture 3> (an old innkeeper with a thin grey beard)'), 1)
    // the colour mapping line is the first mention (D-09), so the description sits there
    assert.ok(EN.text.includes('In <Video 1>, <Picture 2> (a stocky bald man in a grey robe) is the blue figure.'), EN.text)
    assert.ok(EN.perShot[0].includes('Follow <Picture 2> from behind to the door.'), EN.perShot[0])
    assert.ok(EN.perShot[0].includes('<Picture 2> walks in the centre.'), EN.perShot[0])
    assert.ok(EN.perShot[2].includes("Over <Picture 2>'s right shoulder during the question."), EN.perShot[2])
    assert.ok(EN.perShot[2].includes('<Picture 2> stands in the foreground on the left.'), EN.perShot[2])
  })

  test('actions, dialogue with tone, voice-over', () => {
    assert.ok(EN.perShot[1].includes('<Picture 2> 推门进店.'), EN.perShot[1])
    assert.ok(EN.text.includes('<Picture 2> says in a 愤怒 tone: "掌柜的，酒呢？"'))
    assert.ok(EN.text.includes('"掌柜的，酒呢？"'))
    assert.ok(EN.text.includes('愤怒'))
    assert.ok(EN.text.includes('<Picture 3> (voice-over): "来了来了！"'))
    assert.ok(EN.text.includes('<Picture 3> says in a 平静 tone: "客官稍等，这就来。"'))
  })

  test('no bare names (characters, bound props, camera nodes)', () => {
    assertNoBareNames(EN, 'en', 'sequence en')
    assertNoBareNames(sequence('zh'), 'zh', 'sequence zh')
  })

  test('substitution runs before mixed-language detection', () => {
    // the intents name 铁头刘 / 掌柜 in English sentences: after substitution they hold no Han text, so they are not
    // reported; the Chinese action texts and tones are kept verbatim and reported
    const w = EN.warnings.filter((x) => x.code === 'PROMPT_MIXED_LANGUAGE')
    assert.equal(w.length, 1)
    const id = (short: string) => DOC.content.timeline.animation.scriptClips!.find((c) => c.id.endsWith(short))!.id
    assert.deepEqual(w[0].fields, [`${id('_enter')}.text`, `${id('_cross')}.text`, `${id('_ask')}.tone`, `${id('_answer')}.tone`])
    assert.ok(!w[0].fields!.some((f) => f.endsWith('.intent')))
  })

  test('an English intent naming a character is substituted and not flagged', () => {
    const shots = structuredClone(SHOTS)
    shots[0].shot.intent = 'follow 铁头刘 from behind to the door'
    shots[1].shot.intent = '掌柜 watches 铁头刘 enter'
    const p = sequence('en', shots)
    assert.ok(p.perShot[1].includes('<Picture 3> watches <Picture 2> enter.'), p.perShot[1])
    const fields = p.warnings.find((x) => x.code === 'PROMPT_MIXED_LANGUAGE')!.fields!
    assert.ok(!fields.some((f) => f.endsWith('.intent')), fields.join(','))
  })

  test('bound prop names are replaced, primitive names stay; longest name first', () => {
    const doc = load()
    doc.content.nodes.push({
      id: 'jar', type: 'prop', name: '酒坛',
      director: { reference: { id: 'ref_dddddddddddd', file: 'ref_dddddddddddd.png', description: 'a clay wine jar' } },
    } as unknown as DraftNode)
    doc.content.nodes.push({ id: 'liu2', type: 'character', name: '铁头刘二' } as unknown as DraftNode)
    const bindings = referenceBindings(doc)
    const refs = numberBundleReferences(bindings, SHOTS)
    const shots = structuredClone(SHOTS)
    shots[1].shot.intent = '铁头刘二 and 铁头刘 pass the 酒坛 by the 门 and the 柜台'
    const p = sequence('en', shots, refs, nodeNamesOf(doc))
    assert.ok(p.perShot[1].includes('A person and <Picture 2> pass the <Picture 4> (a clay wine jar) by the 门 and the 柜台.'), p.perShot[1])
    for (const name of ['铁头刘', '掌柜', '酒坛']) assert.ok(!outsideDialogue(p.text).includes(name), name)
  })

  test('zh phrase tables, voice-over 画外音, dialogue verbatim, no mixed-language warning', () => {
    const zh = sequence('zh')
    assert.ok(zh.perShot[0].startsWith('[0:00-0:06] 中景，跟拍，平视。'), zh.perShot[0])
    for (const word of ['中景', '跟', '画外音', '特写', '远景', '固定镜头']) assert.ok(zh.text.includes(word), word)
    assert.ok(zh.text.includes('镜头推至特写。'))
    assert.ok(zh.text.includes('<Picture 3>（画外音）：“来了来了！”'), zh.text)
    assert.ok(zh.text.includes('<Picture 2>愤怒地说：“掌柜的，酒呢？”'), zh.text)
    assert.ok(zh.text.includes('<Picture 2>推门进店。'))
    assert.ok(zh.text.includes('<Picture 2>（a stocky bald man in a grey robe）'))
    assert.ok(zh.text.startsWith('场景：<Picture 1>（a dim wooden tavern interior）。\n'))
    assert.equal(zh.warnings.filter((w) => w.code === 'PROMPT_MIXED_LANGUAGE').length, 0)
  })

  test('word count: whitespace tokens plus one per Han character', () => {
    assert.equal(countWords('a b  c'), 3)
    assert.equal(countWords('推门进店'), 4)
    assert.equal(countWords('<Picture 2> 推门进店.'), 6)
    assert.equal(countWords('“来了来了！”'), 4)
    assert.equal(hasHan('abc'), false)
    assert.equal(hasHan('a门'), true)
    assert.equal(EN.words, countWords(EN.text))
    assert.ok(EN.words > 50)
  })
})

describe('segment prompt, style ranges (segment-local time and pictures)', () => {
  test('segment 3 (c3 + c4, editStart 276): ranges restart at 0', () => {
    assert.equal(editStartOf(SEGMENTS[2]), 276)
    const p = segment(3, 'ranges')
    assert.equal(p.perShot.length, 2)
    assert.ok(p.perShot[0].startsWith('[0:00-0:01] '), p.perShot[0])
    assert.ok(p.perShot[1].startsWith('[0:01-0:03.5] '), p.perShot[1])
    assert.ok(p.perShot[0].includes("Over <Picture 2>'s right shoulder during the question."), p.perShot[0])
    assert.ok(p.text.includes('In <Video 1>, <Picture 2> (a stocky bald man in a grey robe) is the blue figure.'), p.text)
    // without identity colours (no mapping line) the first mention is the possessive in the intent; the description
    // goes on the next one
    const plain = compileSegmentPrompt(SEGMENTS[2], picturesOf(3, SEGMENTS[2], BINDINGS), BINDINGS, {
      lang: 'en', style: 'ranges', fps: 24, editStart: 276, nodes: COLOURLESS, maxWords: null,
    })
    assert.ok(!plain.text.includes('<Video 1>'), plain.text)
    assert.ok(plain.text.includes('<Picture 2> (a stocky bald man in a grey robe) stands in the foreground on the left.'), plain.text)
    assertNoBareNames(p, 'en', 'segment 3 ranges en')
    assertNoBareNames(segment(3, 'ranges', 'zh'), 'zh', 'segment 3 ranges zh')
  })

  test('segment pictures, not bundle numbers', () => {
    // the close-up alone: 掌柜 is <Picture 2> in the segment (bundle number 3)
    const close = [SEGMENTS[2][1]]
    const p = segment(3, 'ranges', 'en', { shots: close })
    assert.ok(p.perShot[0].startsWith('[0:00-0:02.5] '), p.perShot[0])
    assert.ok(p.text.includes('<Picture 2> (an old innkeeper with a thin grey beard)'), p.text)
    assert.ok(!p.text.includes('<Picture 3>'))
  })

  test('a bound character outside the segment pictures is described, never named', () => {
    const shots = structuredClone(SEGMENTS[0])
    shots[0].shot.intent = 'follow 铁头刘 while 掌柜 waits inside'
    const p = segment(1, 'ranges', 'en', { shots })
    assert.ok(p.text.includes('while an old innkeeper with a thin grey beard waits inside'), p.text)
    assertNoBareNames(p, 'en', 'segment 1 with 掌柜 in the intent')
  })

  test('an unbound visible character is "a person" / "一个人"', () => {
    const doc = load()
    delete (doc.content.nodes.find((n) => n.id === 'zhanggui') as { director?: Record<string, unknown> }).director!.reference
    const bindings = referenceBindings(doc)
    const en = segment(2, 'ranges', 'en', { bindings })
    assert.ok(en.text.includes('A person stands in the centre.'), en.text)
    assert.ok(en.text.includes('A person (voice-over): "来了来了！"'), en.text)
    assert.ok(en.text.includes('\nIn <Video 1>, the red figure is a person.\n'), en.text)
    const zh = segment(2, 'ranges', 'zh', { bindings })
    assert.ok(zh.text.includes('一个人（画外音）：“来了来了！”'), zh.text)
    assertNoBareNames(en, 'en', 'unbound en')
  })

  test('maxWords: over the limit warns PROMPT_TOO_LONG, text unchanged', () => {
    const free = segment(3, 'ranges', 'en', { maxWords: null })
    const capped = segment(3, 'ranges', 'en', { maxWords: 10 })
    assert.equal(capped.text, free.text)
    assert.equal(capped.words, free.words)
    const w = capped.warnings.find((x) => x.code === 'PROMPT_TOO_LONG')
    assert.deepEqual(w, { code: 'PROMPT_TOO_LONG', words: free.words, limit: 10 })
    assert.ok(!free.warnings.some((x) => x.code === 'PROMPT_TOO_LONG'))
    assert.ok(!segment(3, 'ranges', 'en', { maxWords: 500 }).warnings.some((x) => x.code === 'PROMPT_TOO_LONG'))
  })
})

describe('segment prompt, style h3-shots (official H3 grammar)', () => {
  const H3 = segment(3, 'h3-shots')

  test('sections, subject definitions, shot headers', () => {
    assert.ok(H3.text.startsWith('subject_definitions:\n'), H3.text)
    const lines = H3.text.split('\n')
    assert.deepEqual(lines.slice(0, 6), [
      'subject_definitions:',
      '<Picture 1> shows the setting: a dim wooden tavern interior.',
      '<Subject 1> is the person in <Picture 2>, a stocky bald man in a grey robe; in <Video 1> they are the blue figure.',
      '<Subject 2> is the person in <Picture 3>, an old innkeeper with a thin grey beard; in <Video 1> they are the red figure.',
      H3_GUARD,
      'detailed_description:',
    ])
    assert.deepEqual(lines.slice(6, 8), H3.perShot)
    assert.deepEqual(lines.slice(8), ['overall_soundscape: Quiet indoor room tone.', 'non_diegetic_music: N/A'])
    assert.ok(H3.perShot[0].startsWith('[Shot 1] A medium shot at eye level. The camera holds a static shot.'), H3.perShot[0])
    assert.ok(!H3.perShot[0].includes(' At '))
    assert.ok(H3.perShot[1].startsWith('[Shot 2] At 00:01.000, the shot cuts to a close-up at eye level. '), H3.perShot[1])
    assert.ok(H3.perShot[1].includes('The camera pushes in to an extreme close-up.'))
    assert.ok(H3.text.endsWith('non_diegetic_music: N/A'))
  })

  test('speakers (S1)/(S2) in first-speaking order, dialogue in <d>[Language] ...</d>', () => {
    assert.ok(H3.perShot[0].includes('<Subject 1> (S1) says in a 愤怒 tone: <d>[Chinese] 掌柜的，酒呢？</d>'), H3.perShot[0])
    assert.ok(H3.perShot[1].includes('<Subject 2> (S2) says in a 平静 tone: <d>[Chinese] 客官稍等，这就来。</d>'), H3.perShot[1])
    assert.ok(H3.perShot[0].includes('<Subject 1> stands in the foreground on the left.'))
    assert.ok(!H3.text.includes('(S3)'))
    assertNoBareNames(H3, 'en', 'h3 segment 3')
  })

  test('h3-shots ignores lang for structure and camera wording', () => {
    assert.equal(segment(3, 'h3-shots', 'zh').text, H3.text)
  })

  test('English dialogue is tagged [English]', () => {
    const shots = structuredClone(SEGMENTS[2])
    shots[0].script[0].text = 'Where is my wine?'
    const p = segment(3, 'h3-shots', 'en', { shots })
    assert.ok(p.text.includes('<d>[English] Where is my wine?</d>'), p.text)
  })

  test('segment 2 voice-over: off-screen phrase; lips clause only when the speaker is in the shot', () => {
    const p = segment(2, 'h3-shots')
    // 掌柜 is visible in the wide shot (c2) while he answers off-screen
    assert.ok(SEGMENTS[1][0].visible.some((v) => v.nodeId === 'zhanggui'))
    assert.ok(p.text.includes('<Subject 2> (S1) says in an off-screen voiceover: <d>[Chinese] 来了来了！</d> while their lips remain completely closed.'), p.text)
    const shots = structuredClone(SEGMENTS[1])
    shots[0].visible = shots[0].visible.filter((v) => v.nodeId !== 'zhanggui')
    const hidden = segment(2, 'h3-shots', 'en', { shots })
    assert.ok(hidden.text.includes('says in an off-screen voiceover: <d>[Chinese] 来了来了！</d>'), hidden.text)
    assert.ok(!hidden.text.includes('lips'), hidden.text)
  })

  test('a line crossing a cut: <scenetrans> inside the segment, <cutoff> at its end', () => {
    const shots = structuredClone(SEGMENTS[2])
    shots[0].script[0].continuesIntoNext = true
    const p = segment(3, 'h3-shots', 'en', { shots })
    assert.ok(p.perShot[0].includes('</d> <scenetrans> The line continues seamlessly across the cut.'), p.perShot[0])
    assert.ok(p.perShot[1].includes('<scenetrans> The line from the previous shot carries over.'), p.perShot[1])
    const last = structuredClone(SEGMENTS[2])
    last[1].script[0].continuesIntoNext = true
    assert.ok(segment(3, 'h3-shots', 'en', { shots: last }).perShot[1].includes('</d> <cutoff>'))
  })

  test('mixed language is reported for h3-shots (English body) whatever the lang', () => {
    const w = segment(3, 'h3-shots', 'zh').warnings.find((x) => x.code === 'PROMPT_MIXED_LANGUAGE')
    assert.ok(w && w.fields!.every((f) => f.endsWith('.tone')), JSON.stringify(w))
  })
})

describe('scene setting text (D-16)', () => {
  const TAVERN = 'a dim wooden village tavern at night, lit by oil lamps'

  test('ranges en: every segment prompt and prompt.md start with one setting line (text + scene picture merged)', () => {
    const SCENE_LINE = 'Setting: <Picture 1> (a dim wooden tavern interior).'
    const MERGED = `Setting: ${TAVERN}, as shown in <Picture 1> (a dim wooden tavern interior).`
    for (let i = 1; i <= 3; i++) {
      const p = segment(i, 'ranges', 'en', { setting: TAVERN })
      const plain = segment(i, 'ranges', 'en')
      assert.equal(p.text.split('\n')[0], MERGED, `segment ${i}`)
      assert.equal(count(p.text, TAVERN), 1, `segment ${i}`)
      assert.equal(count(p.text, 'Setting:'), 1, `segment ${i}: one setting line`)
      assert.equal(plain.text.split('\n')[0], SCENE_LINE)
      assert.equal(p.text.split('\n').slice(1).join('\n'), plain.text.split('\n').slice(1).join('\n'), `segment ${i}: rest unchanged`)
    }
    const bundle = sequence('en', SHOTS, REFS, NODES, TAVERN)
    assert.equal(bundle.text.split('\n')[0], MERGED)
    assert.equal(count(bundle.text, TAVERN), 1)
    assert.deepEqual(bundle.perShot, sequence('en').perShot, 'per-shot entries unchanged')
    // no scene reference: the plain setting line
    const bare = BINDINGS.filter((b) => b.bind.type !== 'scene')
    assert.equal(segment(1, 'ranges', 'en', { setting: TAVERN, bindings: bare }).text.split('\n')[0], `Setting: ${TAVERN}.`)
    assert.equal(segment(1, 'ranges', 'en', { setting: `${TAVERN}.`, bindings: bare }).text.split('\n')[0], `Setting: ${TAVERN}.`)
    assert.equal(segment(1, 'ranges', 'en', { setting: `${TAVERN}.` }).text.split('\n')[0], MERGED, 'no doubled full stop')
  })

  test('ranges zh: `场景：<text>。`; Latin setting text in a zh prompt is not mixed language', () => {
    const p = segment(1, 'ranges', 'zh', { setting: TAVERN })
    assert.equal(p.text.split('\n')[0], `场景：${TAVERN}，如<Picture 1>（a dim wooden tavern interior）所示。`)
    assert.ok(!p.warnings.some((w) => w.code === 'PROMPT_MIXED_LANGUAGE'), JSON.stringify(p.warnings))
    const bare = BINDINGS.filter((b) => b.bind.type !== 'scene')
    assert.equal(segment(1, 'ranges', 'zh', { setting: TAVERN, bindings: bare }).text.split('\n')[0], `场景：${TAVERN}。`)
    const bareRefs = numberBundleReferences(bare, SHOTS)
    assert.equal(sequence('zh', SHOTS, bareRefs, NODES, TAVERN).text.split('\n')[0], `场景：${TAVERN}。`)
  })

  test('en with a Chinese setting reports PROMPT_MIXED_LANGUAGE field setting.text', () => {
    const p = segment(1, 'ranges', 'en', { setting: '昏暗的木头酒馆' })
    const w = p.warnings.find((x) => x.code === 'PROMPT_MIXED_LANGUAGE')
    assert.ok(w?.fields?.includes('setting.text'), JSON.stringify(p.warnings))
    const h3 = segment(1, 'h3-shots', 'zh', { setting: '昏暗的木头酒馆' })
    assert.ok(h3.warnings.find((x) => x.code === 'PROMPT_MIXED_LANGUAGE')?.fields?.includes('setting.text'))
  })

  test('h3-shots: [Shot 1] begins `The scene takes place in <text>.`; later shots unchanged', () => {
    const p = segment(3, 'h3-shots', 'en', { setting: TAVERN })
    const plain = segment(3, 'h3-shots', 'en')
    assert.ok(p.perShot[0].startsWith(`[Shot 1] The scene takes place in ${TAVERN}. `), p.perShot[0])
    assert.equal(p.perShot[0], plain.perShot[0].replace('[Shot 1] ', `[Shot 1] The scene takes place in ${TAVERN}. `))
    assert.deepEqual(p.perShot.slice(1), plain.perShot.slice(1))
    assert.equal(count(p.text, TAVERN), 1)
    assert.ok(!p.text.includes('Setting:'), 'no ranges setting line in h3-shots')
  })

  test('a character name inside the setting text is substituted', () => {
    const p = segment(1, 'ranges', 'en', { setting: '铁头刘 favourite tavern' })
    const first = p.text.split('\n')[0]
    assert.ok(!first.includes('铁头刘'), first)
    assert.ok(!p.warnings.some((w) => w.fields?.includes('setting.text')), JSON.stringify(p.warnings))
  })

  test('no setting (absent, empty or blank): no line', () => {
    for (const setting of [undefined, '', '   ']) {
      assert.equal(segment(1, 'ranges', 'en', { setting }).text, segment(1, 'ranges', 'en').text)
      assert.equal(segment(1, 'h3-shots', 'en', { setting }).text, segment(1, 'h3-shots', 'en').text)
    }
  })
})

describe('environment plates (D-15, 04-17)', () => {
  // the set fixture (04-16) without its scene reference = the demo's pictures: plates first, then characters
  const SET = loadSet()
  const SET_SHOTS = shotsOf(SET)
  const SET_SEGMENTS = segmentsOf(SET_SHOTS)
  const SET_NODES = nodeNamesOf(SET)
  const WITH_SCENE = referenceBindings(SET)
  const BARE = WITH_SCENE.filter((b) => b.bind.type !== 'scene')
  const PLATES = planPlates(SET, null, SET_SHOTS, 'auto')
  const TAVERN = 'a dim wooden village tavern at night, lit by oil lamps'

  function plated(
    i: number,
    style: 'ranges' | 'h3-shots',
    lang: PromptLang = 'en',
    opts: { bindings?: ReferenceBinding[]; plates?: SegmentPlates; setting?: string | null } = {},
  ): CompiledPrompt {
    const shots = SET_SEGMENTS[i - 1]
    const bindings = opts.bindings ?? BARE
    const plates = opts.plates ?? PLATES
    const pics = segmentPictures(i, shots, bindings, H3_PROFILE, plates)
    if (!pics.ok) throw new Error(pics.message)
    return compileSegmentPrompt(shots, pics.pictures, bindings, {
      lang, style, fps: 24, editStart: editStartOf(shots), nodes: SET_NODES, maxWords: null,
      setting: opts.setting === undefined ? TAVERN : opts.setting, plates: plates.byCut,
    })
  }

  test('ranges en: the follow shot moves through its 3 plates, static shots match one; after the shot header', () => {
    const s1 = plated(1, 'ranges')
    assert.equal(s1.text.split('\n')[0], `Setting: ${TAVERN}.`)
    assert.ok(
      s1.perShot[0].startsWith('[0:00-0:06] Medium follow shot, eye level. The view moves from <Picture 1> through <Picture 2> to <Picture 3>. '),
      s1.perShot[0],
    )
    assert.ok(s1.text.includes('\nIn <Video 1>, <Picture 4> (a stocky bald man in a grey robe) is the blue figure.\n'), s1.text)
    const s2 = plated(2, 'ranges')
    assert.ok(s2.perShot[0].startsWith('[0:00-0:05.5] Wide static shot, eye level. The background matches <Picture 1>. '), s2.perShot[0])
    const s3 = plated(3, 'ranges')
    assert.ok(s3.perShot[0].includes('Medium static shot, eye level. The background matches <Picture 1>. Over <Picture 3>'), s3.perShot[0])
    assert.ok(s3.perShot[1].includes('The camera pushes in to an extreme close-up. The background matches <Picture 2>. Push in on <Picture 4>'), s3.perShot[1])
    assertNoBareNames(s3, 'en', 'segment 3 with plates')
  })

  test('ranges zh: 背景同<Picture N>。 / 画面从…经…移到…。', () => {
    assert.ok(plated(1, 'ranges', 'zh').perShot[0].includes('中景，跟拍，平视。画面从<Picture 1>经<Picture 2>移到<Picture 3>。'))
    const s3 = plated(3, 'ranges', 'zh')
    assert.ok(s3.perShot[0].includes('平视。背景同<Picture 1>。'), s3.perShot[0])
    assert.ok(s3.perShot[1].includes('镜头推至特写。背景同<Picture 2>。'), s3.perShot[1])
  })

  test('two plates: `The view moves from <Picture 1> to <Picture 2>.` / 画面从<Picture 1>移到<Picture 2>。', () => {
    const c1 = SET_SHOTS[0].cutId
    const two: SegmentPlates = {
      plates: PLATES.plates.filter((p) => p.cameraNodeId === 'cam_follow' && p.role !== 'middle'),
      byCut: { [c1]: ['plate_cam_follow_f0', 'plate_cam_follow_f143'] },
    }
    assert.ok(plated(1, 'ranges', 'en', { plates: two }).perShot[0].includes('The view moves from <Picture 1> to <Picture 2>. '))
    assert.ok(plated(1, 'ranges', 'zh', { plates: two }).perShot[0].includes('画面从<Picture 1>移到<Picture 2>。'))
  })

  test('a scene reference goes first; setting text and scene picture make one line', () => {
    const s1 = plated(1, 'ranges', 'en', { bindings: WITH_SCENE })
    assert.equal(s1.text.split('\n')[0], `Setting: ${TAVERN}, as shown in <Picture 1> (a dim wooden tavern interior).`)
    assert.ok(s1.perShot[0].includes('The view moves from <Picture 2> through <Picture 3> to <Picture 4>.'), s1.perShot[0])
    assert.equal(count(s1.text, 'Setting:'), 1)
  })

  test('ranges without setting text or scene reference: `Setting: the room shown in the reference pictures.`', () => {
    assert.equal(plated(2, 'ranges', 'en', { setting: null }).text.split('\n')[0], 'Setting: the room shown in the reference pictures.')
    assert.equal(plated(2, 'ranges', 'zh', { setting: null }).text.split('\n')[0], '场景：参考图中的房间。')
    // a scene reference names the setting already: no room line
    const scene = plated(2, 'ranges', 'en', { setting: null, bindings: WITH_SCENE })
    assert.equal(scene.text.split('\n')[0], 'Setting: <Picture 1> (a dim wooden tavern interior).')
    assert.ok(!scene.text.includes('the room shown'))
  })

  test('h3-shots: one subject_definitions line per plate with the setting; subjects count only characters', () => {
    const s3 = plated(3, 'h3-shots')
    assert.deepEqual(s3.text.split('\n').slice(0, 7), [
      'subject_definitions:',
      `<Picture 1> shows the setting from the shot 1 camera: ${TAVERN}.`,
      `<Picture 2> shows the setting from the shot 2 camera: ${TAVERN}.`,
      '<Subject 1> is the person in <Picture 3>, a stocky bald man in a grey robe; in <Video 1> they are the blue figure.',
      '<Subject 2> is the person in <Picture 4>, an old innkeeper with a thin grey beard; in <Video 1> they are the red figure.',
      H3_GUARD,
      'detailed_description:',
    ])
    assert.ok(s3.perShot[0].startsWith('[Shot 1] A medium shot at eye level. The camera holds a static shot. The background matches <Picture 1>. '), s3.perShot[0])
    assert.ok(s3.perShot[1].includes('The camera pushes in to an extreme close-up. The background matches <Picture 2>. '), s3.perShot[1])
    assert.ok(!s3.text.includes('The scene takes place in'), 'the setting moved into subject_definitions')
    const s1 = plated(1, 'h3-shots')
    assert.equal(count(s1.text, 'from the shot 1 camera'), 3)
    assert.ok(s1.perShot[0].includes('A tracking shot follows <Subject 1>. The view moves from <Picture 1> through <Picture 2> to <Picture 3>.'), s1.perShot[0])
    assert.ok(s1.text.includes('<Subject 1> is the person in <Picture 4>'))
    const bare = plated(2, 'h3-shots', 'en', { setting: null })
    assert.ok(bare.text.includes('\n<Picture 1> shows the setting from the shot 1 camera.\n'), bare.text)
    const scene = plated(3, 'h3-shots', 'en', { bindings: WITH_SCENE })
    assert.deepEqual(scene.text.split('\n').slice(1, 4), [
      '<Picture 1> shows the setting: a dim wooden tavern interior.',
      `<Picture 2> shows the setting from the shot 1 camera: ${TAVERN}.`,
      `<Picture 3> shows the setting from the shot 2 camera: ${TAVERN}.`,
    ])
  })
})

describe('no gendered pronoun outside quoted dialogue (both export fixtures)', () => {
  const PRONOUN = /\b(he|his|him|she|her)\b/i
  // 04-25: prompts exist only with a model profile (h3); the neutral generic default has none
  const BASE: ExportOptions[] = [{}, { promptStyle: 'h3-shots' }, { lang: 'zh' }, { lang: 'zh', promptStyle: 'h3-shots' }]
  const OPTIONS = BASE.map((o): ExportOptions => ({ profile: 'h3', ...o }))
  for (const [name, doc] of [['export', load()], ['set', loadSet()]] as const) {
    test(`${name} fixture: every compiled prompt, all styles, both languages, plates auto / first / none / anchor, scene`, () => {
      for (const opts of OPTIONS) {
        for (const plates of ['auto', 'first', 'none', 'anchor', 'scene'] as const) {
          // 'scene': the whole cut list in one segment with the anchor plate (D-19, D-20)
          const more: ExportOptions = plates === 'scene' ? { plates: 'anchor', group: 'scene', max: '362f' } : { plates }
          const p = buildExportPlan(doc, null, { ...opts, ...more })
          assert.ok(p.ok)
          const texts = [p.prompt!.text, ...p.shots.map((s) => s.prompt ?? ''), ...p.segments!.map((s) => s.prompt.text)]
          for (const text of texts) {
            const hit = outsideDialogue(text).match(PRONOUN)
            assert.equal(hit, null, `${JSON.stringify({ ...opts, ...more })}: "${hit?.[0]}" in ${text}`)
          }
        }
      }
    })
  }
})

describe('identity colour mapping (D-09): ranges and h3-shots', () => {
  const lines = (p: CompiledPrompt): string[] => p.text.split('\n')

  test('ranges en: mapping lines after the scene line, then the guard, then the first shot; one description each', () => {
    for (const p of [sequence('en'), segment(3, 'ranges')]) {
      assert.deepEqual(lines(p).slice(0, 4), ['Setting: <Picture 1> (a dim wooden tavern interior).', ...EN_MAPPING])
      assert.ok(lines(p)[4].startsWith('[0:00-'), lines(p)[4])
      assert.equal(count(p.text, '(a stocky bald man in a grey robe)'), 1)
      assert.equal(count(p.text, '(an old innkeeper with a thin grey beard)'), 1)
      assert.equal(count(p.text, EN_GUARD), 1)
    }
    // segment 1 shows only 铁头刘: one mapping line
    assert.deepEqual(lines(segment(1, 'ranges')).slice(1, 3), [EN_MAPPING[0], EN_GUARD])
  })

  test('ranges zh: 蓝色 / 红色 templates and the zh guard', () => {
    assert.deepEqual(lines(sequence('zh')).slice(0, 4), [
      '场景：<Picture 1>（a dim wooden tavern interior）。',
      '<Video 1>中，<Picture 2>（a stocky bald man in a grey robe）是蓝色人形。',
      '<Video 1>中，<Picture 3>（an old innkeeper with a thin grey beard）是红色人形。',
      ZH_GUARD,
    ])
    assert.equal(count(sequence('zh').text, '（a stocky bald man in a grey robe）'), 1)
    assert.ok(!segment(3, 'ranges', 'zh').warnings.some((w) => w.code === 'PROMPT_MIXED_LANGUAGE'))
  })

  test('an unbound character: colour only, no <Picture>, in both styles', () => {
    const doc = load()
    delete (doc.content.nodes.find((n) => n.id === 'zhanggui') as { director?: Record<string, unknown> }).director!.reference
    const bindings = referenceBindings(doc)
    const ranges = segment(3, 'ranges', 'en', { bindings })
    assert.deepEqual(lines(ranges).slice(1, 4), [EN_MAPPING[0], 'In <Video 1>, the red figure is a person.', EN_GUARD])
    assert.ok(!ranges.text.includes('<Picture 3>'), ranges.text)
    assert.ok(lines(segment(3, 'ranges', 'zh', { bindings })).includes('<Video 1>中，红色人形是一个人。'))
    const h3 = segment(3, 'h3-shots', 'en', { bindings })
    assert.deepEqual(lines(h3).slice(0, 5), [
      'subject_definitions:',
      '<Picture 1> shows the setting: a dim wooden tavern interior.',
      '<Subject 1> is the person in <Picture 2>, a stocky bald man in a grey robe; in <Video 1> they are the blue figure.',
      'In <Video 1>, the red figure is a person.',
      H3_GUARD,
    ])
    assert.equal(lines(h3)[5], 'detailed_description:')
  })

  test('a pinned colour changes only its words', () => {
    const doc = load()
    const zhang = doc.content.nodes.find((n) => n.id === 'zhanggui') as unknown as { director: Record<string, unknown> }
    zhang.director.color = { hex: '#1E9E46', name: 'green' }
    const p = sequence('en', SHOTS, REFS, nodeNamesOf(doc))
    assert.equal(p.text, sequence('en').text.replace('is the red figure.', 'is the green figure.'))
  })

  test('no mapping or guard text in a neutral (generic) plan; h3 plans carry it in every prompt', () => {
    const generic = buildExportPlan(load(), null, {})
    assert.ok(generic.ok)
    const text = JSON.stringify(generic)
    for (const word of ['<Video', ' figure.', EN_GUARD]) assert.ok(!text.includes(word), word)
    const h3 = buildExportPlan(load(), null, { profile: 'h3' })
    assert.ok(h3.ok)
    for (const t of [h3.prompt!.text, ...h3.segments!.map((s) => s.prompt.text)]) assert.equal(count(t, EN_GUARD), 1, t)
  })
})

describe('determinism', () => {
  test('compiling twice gives identical strings', () => {
    assert.deepEqual(sequence('en'), sequence('en'))
    assert.deepEqual(sequence('zh'), sequence('zh'))
    for (let i = 1; i <= 3; i++) {
      assert.deepEqual(segment(i, 'ranges'), segment(i, 'ranges'))
      assert.deepEqual(segment(i, 'h3-shots'), segment(i, 'h3-shots'))
    }
    const names: NodeNames = nodeNamesOf(load())
    assert.deepEqual([...names.entries()], [...NODES.entries()])
  })
})

describe('scene segment with the anchor plate (D-19, D-20)', () => {
  const TAVERN = 'a dim wooden village tavern at night, lit by oil lamps'
  const RANGES = ['[0:00-0:06] ', '[0:06-0:11.5] ', '[0:11.5-0:12.5] ', '[0:12.5-0:15] ']
  /** the set fixture without its scene reference (the demo's pictures: anchor plate, then characters) */
  function bare(setting = true): DirectorDocument {
    const doc = loadSet()
    const director = (doc.content as { director?: { references?: unknown[]; setting?: unknown } }).director!
    director.references = []
    if (!setting) delete director.setting
    return doc
  }
  function sceneText(opts: ExportOptions, doc: DirectorDocument = bare()): string {
    const p = buildExportPlan(doc, null, { profile: 'h3', group: 'scene', max: '362f', plates: 'anchor', ...opts })
    if (!p.ok) throw new Error(`${p.code}: ${p.message}`)
    assert.equal(p.segments!.length, 1)
    return p.segments![0].prompt.text
  }

  test('ranges en: one `Setting: <Picture 1>, ...` line, then one block per cut with segment-local ranges', () => {
    const lines = sceneText({}).split('\n')
    assert.equal(lines[0], `Setting: <Picture 1>, ${TAVERN}.`)
    assert.equal(lines.length, 8)
    assert.deepEqual(lines.slice(1, 4), [
      'In <Video 1>, <Picture 2> (a stocky bald man in a grey robe) is the blue figure.',
      'In <Video 1>, <Picture 3> (an old innkeeper with a thin grey beard) is the red figure.',
      EN_GUARD,
    ])
    lines.slice(4).forEach((line, i) => assert.ok(line.startsWith(RANGES[i]), line))
    const text = lines.join('\n')
    assert.equal(count(text, 'Setting:'), 1)
    assert.ok(!text.includes('The background matches') && !text.includes('The view moves'), text)
    assert.ok(text.includes('<Picture 2> (a stocky bald man in a grey robe)'), text)
  })

  test('ranges zh: `场景：<Picture 1>，{setting}。`; no plate line per shot', () => {
    const text = sceneText({ lang: 'zh' })
    assert.equal(text.split('\n')[0], `场景：<Picture 1>，${TAVERN}。`)
    assert.ok(!text.includes('背景同') && !text.includes('画面从'), text)
  })

  test('without setting text: `Setting: the room in <Picture 1>.` / `场景：<Picture 1>中的房间。`', () => {
    assert.equal(sceneText({}, bare(false)).split('\n')[0], 'Setting: the room in <Picture 1>.')
    assert.equal(sceneText({ lang: 'zh' }, bare(false)).split('\n')[0], '场景：<Picture 1>中的房间。')
  })

  test('a bound scene reference stays first: `Setting: <Picture 2>, {setting}, as shown in <Picture 1> (...)`', () => {
    assert.equal(
      sceneText({}, loadSet()).split('\n')[0],
      `Setting: <Picture 2>, ${TAVERN}, as shown in <Picture 1> (a dim wooden tavern interior).`,
    )
  })

  test('h3-shots: `<Picture 1> shows the setting: {setting}.`; hard cuts at 00:06.000, 00:11.500, 00:12.500', () => {
    const text = sceneText({ promptStyle: 'h3-shots' })
    assert.deepEqual(text.split('\n').slice(0, 6), [
      'subject_definitions:',
      `<Picture 1> shows the setting: ${TAVERN}.`,
      '<Subject 1> is the person in <Picture 2>, a stocky bald man in a grey robe; in <Video 1> they are the blue figure.',
      '<Subject 2> is the person in <Picture 3>, an old innkeeper with a thin grey beard; in <Video 1> they are the red figure.',
      H3_GUARD,
      'detailed_description:',
    ])
    for (const at of ['[Shot 2] At 00:06.000', '[Shot 3] At 00:11.500', '[Shot 4] At 00:12.500']) assert.ok(text.includes(at), at)
    assert.ok(!text.includes('from the shot') && !text.includes('The background matches'), text)
    assert.ok(!text.includes('The scene takes place in'), text)
    const plain = sceneText({ promptStyle: 'h3-shots' }, bare(false))
    assert.ok(plain.includes('\n<Picture 1> shows the setting.\n'), plain)
  })

  test('anchor with group cuts: every segment starts with the setting line on <Picture 1>', () => {
    const p = buildExportPlan(bare(), null, { profile: 'h3', plates: 'anchor' })
    assert.ok(p.ok)
    assert.equal(p.segments!.length, 3)
    for (const seg of p.segments!) {
      assert.equal(seg.prompt.text.split('\n')[0], `Setting: <Picture 1>, ${TAVERN}.`)
      assert.ok(!seg.prompt.text.includes('The background matches'), seg.prompt.text)
    }
  })
})
