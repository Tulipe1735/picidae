import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { readTrials, scenarios } from './design.mjs'

const archive = fileURLToPath(new URL('../../results/cu-perf', import.meta.url))
const rows = readTrials(join(archive, 'trials.jsonl'))

test('archive contains all 75 alternating pairs and 15 interference controls', () => {
  assert.equal(rows.length, 165)
  for (const scenario of scenarios) {
    for (let i = 1; i <= 15; i++) {
      const pair = rows.filter(r => r.scenario === scenario && r.runIndex === i)
      const expected = i % 2 ? ['rust', 'python'] : ['python', 'rust']
      if (scenario === 'tier1-semantic') expected.push('global-xdotool')
      assert.deepEqual(
        pair.map(r => r.backend),
        expected,
      )
    }
  }
})

test('raw traces support all non-interference and delivery claims', () => {
  for (const r of rows) {
    assert.equal(r.pass, true)
    if (r.backend === 'global-xdotool') {
      assert(r.typed < 48 && r.focusChanges > 0 && !r.focusPreserved)
      continue
    }
    assert(r.peakRssKb > 0)
    assert.equal(r.hasA11y, !['tier2-canvas-restore', 'takeover-preempt'].includes(r.scenario))
    if (r.scenario === 'cold-start-read') {
      assert.deepEqual(r.commands, ['read'])
      assert(r.coldStartMs > 0)
    } else if (r.scenario === 'takeover-preempt') {
      assert.equal(r.abortReason, 'User takeover')
      assert.deepEqual(r.commands, ['read', 'prepare'])
      assert.equal(r.misdispatches, 0)
      assert.equal(r.preemptMs, Number(BigInt(r.abortNs) - BigInt(r.activationNs)) / 1e6)
      assert(r.preemptMs >= 0)
    } else {
      assert(r.exactText && r.typed === 48 && r.focusPreserved && r.focusChanges === 0)
      assert.deepEqual(
        r.verdicts.map(v => v.status),
        ['PASS', 'PASS'],
      )
      const steps = r.trace.filter(e => e.decision === 'dispatched')
      assert.deepEqual(
        steps.map(e => e.op),
        ['fill', 'click'],
      )
      const stale = r.trace.filter(e => e.decision === 'stale')
      if (r.scenario === 'tier2-canvas-restore') {
        assert.equal(stale.length, 1)
        assert.equal(stale[0].revision, 3)
        assert.equal(stale[0].attempt, 1)
        assert.equal(steps[0].attempt, 2)
        assert(steps.every(e => e.track === 'x11_pixel' && e.pointerUnchanged && e.delivery === 'confirmed_visual'))
      } else {
        assert.equal(stale.length, 0)
        assert(steps.every(e => e.track === 'atspi'))
        if (r.scenario === 'tier1-semantic') assert(steps.every(e => e.tier === 1 && e.observed === 0))
        else assert(r.maxNoiseMad > 0 && steps.every(e => e.tier === 2 && e.observed > 1))
      }
    }
  }
})

test('offline analysis reproduces both files even with shuffled pairs and rejects incomplete or duplicate inputs', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rq3-stats-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const analyze = input => {
    writeFileSync(join(dir, 'trials.jsonl'), input.map(r => JSON.stringify(r)).join('\n') + '\n')
    return spawnSync(process.execPath, [fileURLToPath(new URL('./analyze.mjs', import.meta.url)), dir], {
      encoding: 'utf8',
    })
  }
  const result = analyze(rows.toReversed())
  assert.equal(result.status, 0, result.stderr)
  for (const file of ['summary.json', 'README.md']) {
    assert(readFileSync(join(dir, file)).equals(readFileSync(join(archive, file))), file)
  }
  assert.match(analyze(rows.slice(1)).stderr, /Missing cold-start-read/)
  assert.match(analyze([...rows, rows[0]]).stderr, /Duplicate trial/)
})
