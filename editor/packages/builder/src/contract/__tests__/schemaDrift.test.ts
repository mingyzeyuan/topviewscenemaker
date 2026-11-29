// Topview Director: the committed JSON schemas (builder copy and the CLI's pinned copy) equal the zod output.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'vitest'
import { zodToJsonSchema } from 'zod-to-json-schema'
// The contract layer rule bans `../*` to stop contract importing other layers; this test lives inside
// contract/ and imports contract/validate itself, so the match is a false positive.
// eslint-disable-next-line no-restricted-imports
import { directorDocumentSchema, fcurvesCompactV1Schema } from '../validate'

const here = dirname(fileURLToPath(import.meta.url))
const builderDir = join(here, '..', '..', '..', 'schema')
const agentDir = join(
  here, '..', '..', '..', '..', '..', '..',
  'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'schema',
)

const generated: Record<string, unknown> = {
  'director-document.schema.json': zodToJsonSchema(directorDocumentSchema, {
    name: 'DirectorDocument',
    $refStrategy: 'none',
  }),
  'fcurves-compact-v1.schema.json': zodToJsonSchema(fcurvesCompactV1Schema, {
    name: 'FCurvesCompactV1',
    $refStrategy: 'none',
  }),
}

function readCopy(dir: string, file: string): unknown {
  const path = join(dir, file)
  assert.ok(existsSync(path), `schema copy missing: ${path}`)
  return JSON.parse(readFileSync(path, 'utf-8'))
}

for (const [file, schema] of Object.entries(generated)) {
  // Regenerate with `pnpm -C editor --filter @topview/3d-builder emit-schema` (writes both copies).
  test(`builder copy of ${file} equals zod output`, () => {
    assert.deepStrictEqual(readCopy(builderDir, file), JSON.parse(JSON.stringify(schema)))
  })
  test(`agent copy of ${file} equals zod output`, () => {
    assert.deepStrictEqual(readCopy(agentDir, file), JSON.parse(JSON.stringify(schema)))
  })
}

test('agent document schema declares content.editorial', () => {
  const schema = readCopy(agentDir, 'director-document.schema.json') as {
    definitions: { DirectorDocument: { properties: { content: { properties: Record<string, unknown> } } } }
  }
  assert.ok('editorial' in schema.definitions.DirectorDocument.properties.content.properties)
})
