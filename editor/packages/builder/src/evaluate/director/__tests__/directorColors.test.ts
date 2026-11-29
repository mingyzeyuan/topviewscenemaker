import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import type { DirectorDocument, DraftNode } from '../../../contract/types'
import {
  COLOR_CLOSE_DELTA_E,
  IDENTITY_PALETTE,
  characterColors,
  deltaE2000,
  deltaE2000Lab,
  nearestPaletteName,
  parseColorInput,
} from '../colors'

// Topview Director (D-09): character identity colours. Palette distinctness, CIEDE2000 against the Sharma et al.
// (2005) test data, nearest palette name, colour input parsing and the deterministic default assignment.

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(
  HERE, '..', '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'fixtures', 'director-export-scene.json',
)

function fixture(): DirectorDocument {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as DirectorDocument
}

type DirNode = DraftNode & { director?: Record<string, unknown> }

function addCharacter(doc: DirectorDocument, id: string): DirNode {
  const node = structuredClone(doc.content.nodes.find((n) => n.id === 'zhanggui')) as DirNode
  node.id = id
  node.name = id
  delete node.director
  doc.content.nodes.push(node)
  return node
}

test('palette: 10 entries in order, every pair at least ΔE2000 16.5 apart, all far from the set grey', () => {
  assert.deepEqual(
    IDENTITY_PALETTE.map((p) => `${p.id} ${p.hex}`),
    [
      'blue #1F5FE0', 'red #D92B2B', 'green #1E9E46', 'yellow #F2C200', 'pink #E0379B',
      'cyan #00A8C8', 'purple #8A3FD9', 'lime #86C41A', 'navy #1E2F8C', 'teal #0E8C7F',
    ],
  )
  // RESEARCH Q10 table: nearest-pair ΔE2000 and ΔE to the set grey #9A9A9A (red's nearest pair was not listed)
  const nearest: Record<string, number | null> = {
    blue: 17.0, red: null, green: 18.0, yellow: 24.8, pink: 21.6, cyan: 19.4, purple: 17.0, lime: 18.0, navy: 17.8, teal: 19.2,
  }
  const grey: Record<string, number> = {
    blue: 34, red: 32, green: 27, yellow: 32, pink: 29, cyan: 22, purple: 35, lime: 30, navy: 45, teal: 25,
  }
  for (const a of IDENTITY_PALETTE) {
    const others = IDENTITY_PALETTE.filter((b) => b.id !== a.id).map((b) => deltaE2000(a.hex, b.hex))
    const min = Math.min(...others)
    assert.ok(min >= 16.5, `${a.id}: nearest pair ${min}`)
    const want = nearest[a.id]
    if (want !== null) assert.ok(Math.abs(min - want) <= 0.5, `${a.id}: nearest pair ${min}, research ${want}`)
    const g = deltaE2000(a.hex, '#9A9A9A')
    assert.ok(g > 20, `${a.id}: grey ${g}`)
    assert.ok(Math.abs(g - grey[a.id]) <= 0.5, `${a.id}: grey ${g}, research ${grey[a.id]}`)
  }
  assert.equal(COLOR_CLOSE_DELTA_E, 15)
})

test('deltaE2000 matches the Sharma et al. 2005 test data within 1e-3', () => {
  const pairs: [[number, number, number], [number, number, number], number][] = [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
    [[50, 2.8361, -74.02], [50, 0, -82.7485], 3.4412],
    [[50, 0, 0], [50, -1, 2], 2.3669],
    [[50, 2.5, 0], [73, 25, -18], 27.1492],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
  ]
  for (const [a, b, want] of pairs) {
    const got = deltaE2000Lab({ L: a[0], a: a[1], b: a[2] }, { L: b[0], a: b[1], b: b[2] })
    assert.ok(Math.abs(got - want) < 1e-3, `${JSON.stringify(a)} vs ${JSON.stringify(b)}: ${got}, want ${want}`)
    const back = deltaE2000Lab({ L: b[0], a: b[1], b: b[2] }, { L: a[0], a: a[1], b: a[2] })
    assert.ok(Math.abs(back - want) < 1e-3, 'symmetric')
  }
  assert.equal(deltaE2000('#1F5FE0', '#1f5fe0'), 0)
})

test('nearestPaletteName picks the closest palette colour', () => {
  assert.equal(nearestPaletteName('#2060E0'), 'blue')
  assert.equal(nearestPaletteName('#D02020'), 'red')
  for (const p of IDENTITY_PALETTE) assert.equal(nearestPaletteName(p.hex), p.id)
})

test('parseColorInput: palette id (any case) or #RRGGBB; anything else refused', () => {
  assert.deepEqual(parseColorInput('Blue'), { ok: true, color: { hex: '#1F5FE0', name: 'blue' } })
  assert.deepEqual(parseColorInput('#1f5fe0'), { ok: true, color: { hex: '#1F5FE0', name: 'blue' } })
  assert.deepEqual(parseColorInput('#2060e0'), { ok: true, color: { hex: '#2060E0', name: 'blue' } })
  for (const bad of ['#12345', 'orange', '', '1F5FE0', '#GGGGGG', 12, null, undefined, { hex: '#1F5FE0' }]) {
    const r = parseColorInput(bad)
    assert.equal(r.ok, false, JSON.stringify(bad))
    if (!r.ok) assert.ok(r.message.length > 0)
  }
})

test('characterColors: defaults in node order, explicit colours pinned, non-characters ignored', () => {
  const doc = fixture()
  const plain = characterColors(doc)
  assert.deepEqual([...plain.keys()], ['tietou_liu', 'zhanggui'])
  assert.deepEqual(plain.get('tietou_liu'), { nodeId: 'tietou_liu', hex: '#1F5FE0', name: 'blue', source: 'default' })
  assert.deepEqual(plain.get('zhanggui'), { nodeId: 'zhanggui', hex: '#D92B2B', name: 'red', source: 'default' })

  const zhang = doc.content.nodes.find((n) => n.id === 'zhanggui') as DirNode
  zhang.director = { ...zhang.director, color: { hex: '#1F5FE0', name: 'blue', scriptId: 's', written: 'x' } }
  const pinned = characterColors(doc)
  assert.deepEqual([...pinned.keys()], ['tietou_liu', 'zhanggui'], 'map stays in node order')
  assert.deepEqual(pinned.get('zhanggui'), { nodeId: 'zhanggui', hex: '#1F5FE0', name: 'blue', source: 'set' })
  assert.deepEqual(pinned.get('tietou_liu'), { nodeId: 'tietou_liu', hex: '#D92B2B', name: 'red', source: 'default' })

  // a custom hex counts by its stored name; a lowercase hex is normalised
  zhang.director.color = { hex: '#2060e0', name: 'blue' }
  assert.deepEqual(characterColors(doc).get('zhanggui'), { nodeId: 'zhanggui', hex: '#2060E0', name: 'blue', source: 'set' })
  // an unreadable stored colour falls back to a default
  zhang.director.color = { hex: 'nope', name: 'blue' }
  assert.equal(characterColors(doc).get('zhanggui')?.source, 'default')
})

test('characterColors: past 10 characters the palette cycles in order; same input, same output', () => {
  const doc = fixture()
  for (let k = 3; k <= 11; k++) addCharacter(doc, `extra_${k}`)
  const colors = [...characterColors(doc).values()]
  assert.equal(colors.length, 11)
  assert.deepEqual(colors.slice(0, 10).map((c) => c.name), IDENTITY_PALETTE.map((p) => p.id))
  assert.equal(colors[10].name, 'blue')
  assert.equal(colors[10].nodeId, 'extra_11')
  assert.deepEqual([...characterColors(doc).values()], colors)
})
