// Topview Director: scriptClips + waypointPathClips are optional, structural-only parts of the document schema.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { zodToJsonSchema } from 'zod-to-json-schema'
// The contract layer rule bans `../*` to stop contract importing other layers; this test lives inside
// contract/ and imports contract modules itself, so the match is a false positive.
// eslint-disable-next-line no-restricted-imports
import { makeEmptyDraft } from '../emptyDraft'
// eslint-disable-next-line no-restricted-imports
import { directorDocumentSchema } from '../validate'

type Animation = Record<string, unknown>

function docWith(animation: Animation): unknown {
  const doc = makeEmptyDraft('clips', 24, 240) as unknown as {
    content: { timeline: { animation: Animation } }
  }
  Object.assign(doc.content.timeline.animation, animation)
  return doc
}

function animationOf(parsed: unknown): Animation {
  return (parsed as { content: { timeline: { animation: Animation } } }).content.timeline.animation
}

const target = { type: 'character', nodeId: 'c1' }

function script(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 's1',
    target,
    kind: 'dialogue',
    text: '',
    frameStart: 0,
    frameEnd: 23,
    tone: '愤怒',
    addressee: 'c2',
    ...overrides,
  }
}

function path(waypoints: unknown[]): Record<string, unknown> {
  return { id: 'p1', target, frameStart: 0, frameEnd: 48, waypoints }
}

test('old documents without scriptClips / waypointPathClips still parse', () => {
  const doc = makeEmptyDraft('old', 24, 240)
  const animation = doc.content.timeline.animation as unknown as Animation
  assert.equal('scriptClips' in animation, false)
  assert.equal('waypointPathClips' in animation, false)
  directorDocumentSchema.parse(doc)
})

test('accepts a dialogue segment with empty text, tone and addressee', () => {
  const parsed = directorDocumentSchema.parse(docWith({ scriptClips: [script()] }))
  assert.deepStrictEqual(animationOf(parsed).scriptClips, [script()])
})

test('accepts a waypoint path with zero waypoints', () => {
  const parsed = directorDocumentSchema.parse(docWith({ waypointPathClips: [path([])] }))
  assert.deepStrictEqual(animationOf(parsed).waypointPathClips, [path([])])
})

test('accepts node and angle facing, rejects an unknown facing kind', () => {
  const waypoints = [
    { id: 'w1', x: 1, z: 2, frame: 24, wait: 12, facing: { kind: 'node', nodeId: 'c2' } },
    { id: 'w2', x: 3, z: 4, frame: 48, facing: { kind: 'angle', yaw: -90 } },
  ]
  directorDocumentSchema.parse(docWith({ waypointPathClips: [path(waypoints)] }))
  const bad = [{ id: 'w1', x: 1, z: 2, frame: 24, facing: { kind: 'toward' } }]
  assert.throws(() => directorDocumentSchema.parse(docWith({ waypointPathClips: [path(bad)] })))
})

test('rejects an unknown script kind, fractional or negative frames and missing text', () => {
  const bad: Record<string, unknown>[] = [
    script({ kind: 'monologue' }),
    script({ frameStart: 1.5 }),
    script({ frameStart: -1 }),
  ]
  const noText = script()
  delete noText.text
  bad.push(noText)
  for (const clip of bad) {
    assert.throws(() => directorDocumentSchema.parse(docWith({ scriptClips: [clip] })), JSON.stringify(clip))
  }
})

test('generated JSON schema lists both arrays as optional animation properties', () => {
  const schema = zodToJsonSchema(directorDocumentSchema, { name: 'DirectorDocument', $refStrategy: 'none' }) as {
    definitions: {
      DirectorDocument: {
        properties: {
          content: {
            properties: {
              timeline: { properties: { animation: { properties: Record<string, unknown>; required?: string[] } } }
            }
          }
        }
      }
    }
  }
  const animation = schema.definitions.DirectorDocument.properties.content.properties.timeline.properties.animation
  assert.ok(animation.properties.scriptClips, 'scriptClips missing')
  assert.ok(animation.properties.waypointPathClips, 'waypointPathClips missing')
  const required = animation.required ?? []
  assert.equal(required.includes('scriptClips'), false)
  assert.equal(required.includes('waypointPathClips'), false)
})
