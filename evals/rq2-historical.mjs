import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileSensitivity } from './compare-deconfounded.mjs'
import { sha } from '../src/source.ts'

const manifest = readFileSync(new URL('./mall-mutants-24.json', import.meta.url))
const mutants = JSON.parse(manifest)
const arms = ['E1', 'E2', 'E3', 'E4']
const contrast = { E4: 1, E3: -1, E2: -1, E1: 1 }
const pairs = { D: ['PASS', 'FAIL'], F: ['FAIL', 'FAIL'], B: ['BLOCKED', 'BLOCKED'] }

function extract(file) {
  const raw = readFileSync(file)
  const run = JSON.parse(raw)
  assert.equal(run.experiment, 'deconfounded-actor-2x2-and-prompt-only')
  assert.equal(run.designHash, undefined, 'Keep revised runs separate')
  assert.equal(run.retrievalMode, 'pinned')
  assert.equal(run.completedBlocks, mutants.length)
  assert.deepEqual(run.blocks.map(b => b.mutant), mutants.map(m => m.id))
  const rows = {}
  for (const b of run.blocks) {
    assert.equal(b.contextMeta.mutatedLineVisible, true)
    rows[b.mutant] = arms.map((arm, i) => {
      const r = b.results[arm]
      assert.equal(r.arm, arm)
      assert.equal(r.actorSeesOutcome, i % 2 === 0)
      assert.equal(r.refusalPolicy, i < 2 ? 'strict' : 'permissive')
      const code = Object.keys(pairs).find(k => pairs[k][0] === r.cleanVerdict && pairs[k][1] === r.buggyVerdict)
      assert.ok(code, 'Unexpected pair in ' + b.mutant)
      assert.equal(r.outcome === 'discriminating', code === 'D')
      return code
    }).join('')
  }
  for (const [i, arm] of arms.entries()) {
    assert.equal(Object.values(rows).filter(row => row[i] === 'D').length, run.summary[arm].discriminating)
  }
  const { model, judgeModel, updatedAt, browser, width, seed } = run
  return { model, judgeModel, updatedAt, browser, width, seed, logSha256: sha(raw), rows }
}

const [mode, dir] = process.argv.slice(2)
if (mode === '--extract' && dir) {
  const runs = ['gpt62sol', 'gemini4', 'qwen3vl8b'].map(id => extract(join(dir, 'exp-deconfounded-' + id + '-r2.json')))
  console.log(JSON.stringify({ manifestSha256: sha(manifest), arms, pairs, runs }, null, 2))
} else {
  assert.equal(mode, undefined, 'Usage: node evals/rq2-historical.mjs [--extract runs]')
  const data = JSON.parse(readFileSync(new URL('../results/rq2-historical.json', import.meta.url)))
  assert.equal(data.manifestSha256, sha(manifest))
  assert.deepEqual(data.arms, arms)
  assert.deepEqual(data.pairs, pairs)
  assert.equal(new Set(data.runs.map(r => r.model)).size, 3)
  for (const { model, rows } of data.runs) {
    assert.deepEqual(Object.keys(rows).sort(), mutants.map(m => m.id).sort())
    const blocks = mutants.map(m => {
      const codes = rows[m.id]
      assert.match(codes, /^[DFB]{4}$/)
      const results = Object.fromEntries(arms.map((arm, i) =>
        [arm, { outcome: codes[i] === 'D' ? 'discriminating' : 'other' }]))
      return { file: m.patch.file, results }
    })
    const detected = arms.map((_, i) => Object.values(rows).filter(row => row[i] === 'D').length)
    console.log(JSON.stringify({ model, detected, ...fileSensitivity(blocks, contrast) }))
  }
}
