// Topview Director: the string the project id hashes, shared spelling with the CLI's local_studio.project_key (D-03).
// Pure (node:crypto only) so node --test can load it without Next.
import { createHash } from 'node:crypto'

const WSL_MOUNT = /^\/mnt\/([A-Za-z])(?:\/(.*))?$/

/** /mnt/<d>/... is spelled <D>:\... so WSL and Windows agree; every other path is returned as is (case kept). */
export function projectKey(root: string): string {
  const m = WSL_MOUNT.exec(root.replace(/\\/g, '/'))
  if (!m) return root
  return `${m[1].toUpperCase()}:\\${(m[2] ?? '').replace(/\/+$/, '').replace(/\//g, '\\')}`
}

/** Same id the CLI puts in the Studio URL: cli- + sha256(projectKey(root)), first 16 hex chars. */
export function keyedProjectId(root: string): string {
  return `cli-${createHash('sha256').update(projectKey(root)).digest('hex').slice(0, 16)}`
}
