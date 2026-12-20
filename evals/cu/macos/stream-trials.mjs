// 仅在独立 Terminal 主机内串行运行白名单试次。先预检，检测到通知或采集失败则结束批次。
import { spawnSync, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pauseForCapture } from './interference.mjs'
import { terraOptions } from './matrix.mjs'
import { findRustNativeBinary } from '../../../src/native.ts'

export const cases = {
  smoke: '--scenario m3 --routing vision --locator mock',
  restore: '--scenario m3 --fault restore',
  resize: '--scenario m3 --fault resize',
  semantic: '--scenario m3 --routing semantic',
  swiftui: '--framework swiftui --scenario m3 --routing vision',
  electron: '--framework electron --scenario m3 --routing vision',
  'swiftui-mid': '--framework swiftui --scenario m4 --phase mid --trigger focusB',
  'electron-mid': '--framework electron --scenario m4 --phase mid --trigger focusB',
  'swiftui-typing': '--framework swiftui --scenario m5 --routing vision --typing sustained',
  'electron-typing': '--framework electron --scenario m5 --routing vision --typing sustained',
  'swiftui-burst': '--framework swiftui --scenario m5 --routing vision --typing burst',
  'electron-burst': '--framework electron --scenario m5 --routing vision --typing burst',
}
async function main() {
  const [mode, path, ...names] = process.argv.slice(2)
  if (names.some(n => !Object.hasOwn(cases, n)) || names.length > 32) throw Error('Invalid stream cases')
  if (!path || mode !== '--run' || !names.length) throw Error('Usage: stream-trials.mjs --run NEW_DIRECTORY CASE ...')
  if (process.platform !== 'darwin' || process.env.TERM_PROGRAM !== 'Apple_Terminal' || !process.stdin.isTTY)
    throw Error('Start this experiment in a dedicated Apple Terminal')
  const root = resolve(path)
  mkdirSync(root, { mode: 0o700 })
  writeFileSync(join(root, 'cases.json'), JSON.stringify(names) + '\n', { flag: 'wx', mode: 0o600 })
  for (const [i, name] of names.entries()) {
    const caps = JSON.parse(execFileSync(findRustNativeBinary('macos'), ['capabilities']))
    if (!caps.accessibility || (!caps.vision && name !== 'semantic') || caps.captureBackend !== 'SCStream')
      throw Error('SCStream preflight failed')
    const args = cases[name] + (/^(swiftui|electron)/.test(name) ? ' ' + terraOptions : '')
    const out = join(root, String(i).padStart(2, '0') + '-' + name)
    const child = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../macos.mjs', import.meta.url)), ...args.split(' '), '--out', out],
      { stdio: 'inherit', timeout: 150000 },
    )
    if (child.signal || child.error || !existsSync(join(out, 'report.json')))
      throw Error('Stream trial failed to finish')
    const r = JSON.parse(readFileSync(join(out, 'report.json')))
    const status = { name, passed: r.passed, warning: r.interference?.recordingWarning, error: r.error ?? null }
    writeFileSync(join(out, 'terminal.json'), JSON.stringify(status) + '\n', { flag: 'wx', mode: 0o600 })
    if (!r.passed) process.exitCode = 1
    if (pauseForCapture(r) || status.warning !== 'unconfirmed' || !r.foreground?.verified || r.error) {
      process.exitCode = 1
      console.error('Batch stopped. Inspect ' + out)
      return
    }
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
