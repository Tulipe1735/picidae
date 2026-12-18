import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scenarios, readTrials, key } from './design.mjs'

process.chdir(fileURLToPath(new URL('../..', import.meta.url)))
const selected = process.argv.slice(2)
for (const name of selected) {
  if (!scenarios.includes(name)) throw Error('Unknown scenario ' + name)
}
const count = Number(process.env.CU_PERF_N ?? 15)
if (!Number.isInteger(count) || count < 1 || count > 15) throw Error('CU_PERF_N must be 1 to 15')
const out = process.env.CU_PERF_OUT ?? 'results/cu-perf'
mkdirSync(out, { recursive: true })
const path = join(out, 'trials.jsonl')
const previous = existsSync(path) ? readTrials(path) : []
const completed = new Set(previous.map(key))
if (completed.size !== previous.length) throw Error('Duplicate trial in ' + path)
const legacy = mkdtempSync(join(tmpdir(), 'cu-legacy-'))
try {
  execFileSync('/usr/bin/python3', [
    '-c',
    'import gi,PIL,Xlib; gi.require_version("Atspi","2.0"); from gi.repository import Atspi',
  ])
  for (const module of ['change_gate', 'native_x11', 'pixel_x11']) {
    const file = module + '.py'
    writeFileSync(join(legacy, file), execFileSync('git', ['show', '9cd5d9e:src/' + file]))
  }
  for (const scenario of scenarios) {
    if (selected.length && !selected.includes(scenario)) continue
    for (let runIndex = 1; runIndex <= count; runIndex++) {
      const order = runIndex % 2 ? ['rust', 'python'] : ['python', 'rust']
      if (scenario === 'tier1-semantic') order.push('global-xdotool')
      for (const backend of order) {
        const id = key({ scenario, backend, runIndex })
        if (completed.has(id)) continue
        const home = mkdtempSync(join(tmpdir(), 'cu-perf-'))
        console.log(id)
        try {
          execFileSync('bash', ['evals/cu-perf/session.sh', home, scenario, backend, String(runIndex), legacy], {
            timeout: 30000,
            stdio: ['ignore', 'pipe', 'pipe'],
          })
          const row = JSON.parse(readFileSync(join(home, 'result.json')))
          if (key(row) !== id) throw Error('Unexpected trial identity')
          appendFileSync(path, JSON.stringify(row) + '\n', { flush: true })
          if (!row.pass) throw Error(JSON.stringify(row))
        } catch (error) {
          // xvfb-run merges the inner session's stderr into stdout.
          if (error.stdout) process.stderr.write(error.stdout)
          throw error
        } finally {
          rmSync(home, { recursive: true, force: true })
        }
      }
    }
  }
} finally {
  rmSync(legacy, { recursive: true, force: true })
}
