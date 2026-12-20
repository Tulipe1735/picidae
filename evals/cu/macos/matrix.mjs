// 同一桌面串行运行。出现系统通知或权限中止时，不再启动下一个试次。
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { pauseForCapture } from './interference.mjs'

export const batches = JSON.parse(readFileSync(new URL('./matrix.json', import.meta.url)))
export const terraOptions =
  '--locator terra --model codex/gpt-6.1-terra --endpoint http://127.0.0.1:3425/v1 --protocol responses'
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [batch, dest] = process.argv.slice(2)
  if (!Object.hasOwn(batches, batch) || !dest)
    throw Error('Usage: matrix.mjs series|recheck|minimize|lab|terra|terra2|terra3 NEW_DIRECTORY')
  const dir = resolve(dest)
  mkdirSync(dir, { mode: 0o700 })
  const plan = batches[batch]
  writeFileSync(join(dir, 'batch.json'), JSON.stringify({ batch, plan }, null, 2))
  for (const [id, args] of plan) {
    const options = batch.startsWith('terra') ? args + ' ' + terraOptions : args
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../macos.mjs', import.meta.url)), ...options.split(' '), '--out', join(dir, id)],
      { stdio: 'inherit' },
    )
    if (result.status !== 0) process.exitCode = 1
    if (result.signal || result.error) throw result.error ?? Error(result.signal)
    if (pauseForCapture(JSON.parse(readFileSync(join(dir, id, 'report.json'), 'utf8'))))
      throw Error('Batch stopped after a system notification or capture interruption')
  }
}
