import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

test('the same UI message with an unexpected request fails and a clean replay recovers', t => {
  if (!process.env.CHROME && spawnSync('which', ['google-chrome']).status !== 0) return t.skip('No Chrome')
  const dir = mkdtempSync(join(tmpdir(), 'browser-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const plan = join(dir, 'case.json')
  writeFileSync(plan, JSON.stringify({
    version: 1, intent: 'Preview locally without sending data',
    cases: [{
      path: '/', steps: [{ op: 'click', target: 'Preview', value: '' }],
      checks: [{ kind: 'appears', expected: 'Ready' }, { kind: 'noRequest', expected: '' }],
    }],
  }))
  const cli = fileURLToPath(new URL('../src/replay.ts', import.meta.url))
  const args = [cli, '--web-backend', 'playwright', '--dist', dir, '--plan', plan, '--widths', '480']
  const render = code => writeFileSync(join(dir, 'index.html'),
    '<button onclick="document.body.innerText=\'Ready\';' + code + '">Preview</button>')
  const red = join(dir, 'red')
  const green = join(dir, 'green')
  render("fetch('/save', { method: 'POST' })")
  const result = spawnSync(process.execPath, [...args, '--out', red])
  assert.equal(result.status, 1)
  const read = folder => JSON.parse(readFileSync(join(folder, 'report.json')))
  assert.deepEqual(read(red).results[0].checks.map(c => c.status), ['PASS', 'FAIL'])
  render('')
  execFileSync(process.execPath, [...args, '--out', green, '--recheck', join(red, 'report.json')])
  assert.equal(read(green).verified, true)
  assert.deepEqual(read(green).recovered, ['1-480'])
})
