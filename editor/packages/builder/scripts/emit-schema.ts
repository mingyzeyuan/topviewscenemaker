// Modified in Topview Director (fork of Topview 3D Builder), 2026.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zodToJsonSchema } from 'zod-to-json-schema'
import { directorDocumentSchema, fcurvesCompactV1Schema } from '../src/contract/validate'

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'schema')
// The CLI's pinned copy is generated too; schemaDrift.test.ts and test_schema_parity.py catch drift.
const agentDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', '..', 'agent', 'topview_3d_cli', 'contracts', 'director-v1', 'schema',
)

const documentSchema = zodToJsonSchema(directorDocumentSchema, {
  name: 'DirectorDocument',
  $refStrategy: 'none',
})
const fcurvesSchema = zodToJsonSchema(fcurvesCompactV1Schema, {
  name: 'FCurvesCompactV1',
  $refStrategy: 'none',
})

for (const dir of [outDir, agentDir]) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'director-document.schema.json'),
    `${JSON.stringify(documentSchema, null, 2)}\n`,
  )
  writeFileSync(
    join(dir, 'fcurves-compact-v1.schema.json'),
    `${JSON.stringify(fcurvesSchema, null, 2)}\n`,
  )
  console.log(`wrote ${dir}`)
}
