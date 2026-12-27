import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

export function repoPath(root, name) {
  // Older setups may have treeless clones that fetch on every checkout.
  const dir = join(root, name)
  const result = spawnSync('git', ['config', '--bool', 'remote.origin.promisor'], {cwd:dir,encoding:'utf8'})
  return result.stdout?.trim() === 'true' ? join(root, 'full-'+name) : dir
}
