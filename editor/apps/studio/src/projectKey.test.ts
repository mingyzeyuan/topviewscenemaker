// Topview Director: node --test parity of the project id with the CLI (D-03). Twin: agent/topview_3d_cli/tests/test_wsl_wrapper.py PINNED_ID.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keyedProjectId, projectKey } from './projectKey.ts'

const PINNED_ID = 'cli-014f287dffc65550'

test('WSL /mnt and Windows spellings give the pinned CLI id', () => {
  for (const spelling of ['/mnt/c/Users/x/demo', 'C:\\Users\\x\\demo', '\\mnt\\c\\Users\\x\\demo', '/mnt/c/Users/x/demo/']) {
    assert.equal(keyedProjectId(spelling), PINNED_ID, spelling)
  }
  assert.equal(projectKey('/home/x/demo'), '/home/x/demo')
  assert.equal(projectKey('/mnt/c'), 'C:\\')
})
