import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DECONFOUNDED_ARMS as arms, buildActorPrompt, validateResume, fileSensitivity, exactMcNemar } from '../evals/compare-deconfounded.mjs'

test('within each refusal policy only the payload varies', () => {
  const prompt = a => buildActorPrompt(arms[a])
  assert.equal(prompt('E1'), prompt('E2'))
  assert.equal(prompt('E3'), prompt('E4'))
  assert.notEqual(prompt('E1'), prompt('E3'))
})

test('resume requires matching design, complete ordered blocks and consistent outcomes', () => {
  const mutants = [{ id: 'm', patch: { file: 'f' } }]
  const row = { arm: 'E1', cleanVerdict: 'PASS', buggyVerdict: 'FAIL', outcome: 'discriminating' }
  const block = { mutant: 'm', file: 'f', order: ['E1'], results: { E1: row } }
  const checkpoint = { designHash: 'h', completedBlocks: 1, blocks: [block] }
  const resume = () => validateResume(checkpoint, 'h', mutants, ['E1'], 42)
  assert.deepEqual(resume(), [block])
  assert.throws(() => validateResume(checkpoint, 'other', mutants, ['E1'], 42))
  for (const change of [{ order: [] }, { results: {} }, { mutant: 'other' }, { results: { E1: { ...row, buggyVerdict: 'PASS' } } }]) {
    checkpoint.blocks = [{ ...block, ...change }]
    assert.throws(resume)
  }
  assert.throws(() => exactMcNemar([row], []))
})

test('mutants in one file flip together', () => {
  const blocks = ['a', 'a', 'b'].map(file => ({ file, results: { E1: { outcome: 'discriminating' }, E2: { outcome: 'broken_test' } } }))
  assert.deepEqual(fileSensitivity(blocks, { E1: 1, E2: -1 }), { n: 3, byFile: { a: 2, b: 1 }, delta: 1, p: 0.5 })
})

test('historical summary rejects missing pairs instead of shrinking the denominator', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hist-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.throws(() => execFileSync(process.execPath, ['evals/run-real-historical-bugs-v2.mjs', 'summary', '--logs', dir, '--cache', dir], { stdio: 'pipe' }), /mall-permission.frozen.json/)
})
