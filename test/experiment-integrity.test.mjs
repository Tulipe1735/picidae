import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sha } from '../src/source.ts'
import { validateIndependentCorpus } from '../evals/independent-corpus.mjs'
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

test('semantic Playwright uses observed browser evidence and blocks missing checkpoints', async () => {
  const { runSemanticPlaywright } = await import('../evals/semantic-playwright.mjs')
  const site = { host: 'http://fixture.test' }
  let text
  let closes = 0
  let calls = 0
  const executor = {
    async open() {
      text = 'Save'
      return {
        page: {
          url: () => site.host,
          click: async () => { text += '\nChanges stored' },
        },
        text: async () => text,
        path: () => '/',
        settle: async () => {},
        readFields: async () => ({}),
        close: async () => { closes++ },
      }
    },
  }
  const plan = {
    intent: 'Save changes',
    checks: [{ kind: 'meaning', target: '', expected: 'Changes were saved' }],
    testBody: "await checkpoint(); await page.click('button')",
  }
  const judge = async (_, input) => {
    calls++
    assert.deepEqual(input.lines, ['Changes stored'])
    assert.equal(input.source, undefined)
    return JSON.stringify({ verdict: 'PASS', quote: 'Changes stored' })
  }

  assert.equal((await runSemanticPlaywright({ executor, site, plan, judge })).status, 'PASS')
  for (const testBody of ["await page.click('button')", 'await checkpoint(); await checkpoint()']) {
    const result = await runSemanticPlaywright({ executor, site, plan: { ...plan, testBody }, judge })
    assert.equal(result.status, 'BLOCKED')
  }
  assert.equal(closes, 3)
  assert.equal(calls, 1)
})


test('independent corpus requires distinct reviewers and immutable witness artifacts', t => {
  const dir = mkdtempSync(join(tmpdir(), 'independent-corpus-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const save = (file, content) => {
    writeFileSync(join(dir, file), content)
    return { file, sha256: sha(content) }
  }
  const item = {
    id: 'save',
    repo: 'notes',
    stratum: 'productivity',
    intent: 'Save a note and see it after reload',
    parent: 'a'.repeat(40),
    fixed: 'b'.repeat(40),
  }
  item.provenance = {
    source: {
      kind: 'issue', url: 'https://example.test/issues/1', publishedAt: '2022-01-01T00:00:00Z',
      snapshot: save('report.txt', item.intent),
    },
    intentAuthor: 'author',
    pairCurator: 'curator',
    fixBlind: true,
    intentSha256: sha(item.intent),
    intentFrozenAt: '2022-02-01T00:00:00Z',
    witness: {
      reviewer: 'reviewer', observedAt: '2022-03-01T00:00:00Z',
      buggy: { revision: item.parent, verdict: 'FAIL', ...save('buggy.txt', 'note missing') },
      fixed: { revision: item.fixed, verdict: 'PASS', ...save('fixed.txt', 'note visible') },
    },
  }
  validateIndependentCorpus([item], dir)
  const repeatedReviewer = structuredClone(item)
  repeatedReviewer.provenance.witness.reviewer = item.provenance.intentAuthor
  assert.throws(() => validateIndependentCorpus([repeatedReviewer], dir), /Incomplete independent provenance/)
  writeFileSync(join(dir, 'buggy.txt'), 'modified witness')
  assert.throws(() => validateIndependentCorpus([item], dir), /changed evidence/)
})
