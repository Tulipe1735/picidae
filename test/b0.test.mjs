import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { generateB0 } from '../evals/baseline-b0.mjs'
import { withMutantRepo, scorePlan, mulberry32 } from '../evals/compare-b0.mjs'

const mutants = JSON.parse(readFileSync(new URL('../evals/mutants.json', import.meta.url), 'utf8'))
const cases = new Map(JSON.parse(readFileSync(new URL('../evals/cases.json', import.meta.url), 'utf8')).map(c => [c.id, c]))

test('B0 sees buggy source code directly alongside intent and outputs v1 plan', async () => {
  const m1 = mutants.find(m => m.id === 'M1-wrong-phone-digits')
  const intent = cases.get(m1.caseId).intent
  const seenPayloads = []
  const call = async (_sys, data) => {
    seenPayloads.push(data)
    return JSON.stringify({
      path: '/merchant/register',
      steps: [
        { op: 'fill', target: '#reg-phone', value: '123' },
        { op: 'click', target: '获取验证码', value: '' },
      ],
      checks: [
        { kind: 'appears', target: '', expected: '请填写 6 位手机号。' },
        { kind: 'noRequest', target: '', expected: '' },
      ],
      blocked: '',
    })
  }
  const plan = await withMutantRepo(m1.patch, repo => generateB0({ intent, repo, call }))
  // Verify B0 actually saw the buggy 6-digit implementation in its prompt context.
  assert.ok(seenPayloads[0].source.some(line => line.includes('请填写 6 位手机号。')))
  assert.equal(plan.version, 1)
  assert.equal(plan.baseline, 'B0-no-isolation')
  assert.equal(plan.cases[0].path, '/merchant/register')

  // Contaminated B0 oracle passes on the buggy app (False Pass!) and fails on the clean app.
  const buggyScore = await scorePlan(plan, m1.buggyObservation, null)
  const cleanScore = await scorePlan(plan, m1.cleanObservation, null)
  assert.equal(buggyScore.status, 'PASS')
  assert.equal(cleanScore.status, 'FAIL')
})

test('uncontaminated oracle distinguishes clean PASS from buggy FAIL on M2 silent-sms-leak', async () => {
  const m2 = mutants.find(m => m.id === 'M2-silent-sms-leak')
  const plan = {
    version: 1,
    intent: cases.get(m2.caseId).intent,
    cases: [{
      checks: [
        { kind: 'appears', target: '', expected: '请填写 11 位大陆手机号。' },
        { kind: 'noRequest', target: '', expected: '' },
      ],
    }],
  }
  assert.equal((await scorePlan(plan, m2.cleanObservation, null)).status, 'PASS')
  assert.equal((await scorePlan(plan, m2.buggyObservation, null)).status, 'FAIL')
})

test('B0 still rejects invented controls and unquoted extra fill values fairly', async () => {
  const m1 = mutants.find(m => m.id === 'M1-wrong-phone-digits')
  const intent = cases.get(m1.caseId).intent
  const call = async () => JSON.stringify({
    path: '/merchant/register',
    steps: [{ op: 'click', target: '#nonexistent', value: '' }],
    checks: [{ kind: 'noRequest', target: '', expected: '' }],
    blocked: '',
  })
  await assert.rejects(
    withMutantRepo(m1.patch, repo => generateB0({ intent, repo, call })),
    /No valid agent decision/
  )
})

test('all mutant patches apply cleanly and seeded PRNG is reproducible', () => {
  const cleanHash = withMutantRepo(null, repo => repo.snapshot)
  for (const m of mutants) {
    const hash = withMutantRepo(m.patch, repo => repo.snapshot)
    assert.notEqual(hash, cleanHash, `${m.id} must mutate repository`)
  }
  const a = mulberry32(42)
  const b = mulberry32(42)
  assert.deepEqual([a(), a(), a()], [b(), b(), b()])
})
