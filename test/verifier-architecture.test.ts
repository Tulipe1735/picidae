import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { ModelCall, ModelImage } from '../src/model.ts'
import { evaluate } from '../src/oracle.ts'
import {
  assertMonotonicEvolution,
  assertOracleUnchanged,
  computeOracleHash,
  persistRepair,
  readPlan,
  savePlan,
  splitPlan,
} from '../src/plans.ts'
import { resourceLockKey, runParallel, SessionScheduler } from '../src/scheduler.ts'
import type { Observation, VerificationPlan, VerificationReport } from '../src/schemas.ts'
import { assertValidPlan } from '../src/schemas.ts'
import { triageRow } from '../src/triage.ts'
import { bootstrapVerifier, evolveVerifier, verifyCandidatesParallel } from '../src/verifier.ts'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
)

function samplePlan(): VerificationPlan {
  return {
    version: 1,
    intent: 'Clicking "Render Chart" should display the bar chart without overlapping labels or console errors.',
    cases: [
      {
        scenario: 'Chart layout fix',
        path: '/chart',
        steps: [{ op: 'click', target: 'Render Chart' }],
        checks: [
          {
            kind: 'noConsoleError',
            target: '',
            expected: '',
          },
        ],
      },
    ],
  }
}

test('multimodal visual and console oracle checks evaluate deterministically and via VLM judge', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-visual-'))
  try {
    const beforePng = join(dir, 'before.png')
    const afterPng = join(dir, 'after.png')
    writeFileSync(beforePng, TINY_PNG)
    writeFileSync(afterPng, TINY_PNG)

    const obs: Observation = {
      intent: 'Render chart cleanly',
      before: 'Empty',
      after: 'Chart rendered',
      path: '/chart',
      consoleErrors: ['TypeError: Cannot read properties of undefined'],
      screenshots: { before: beforePng, after: afterPng },
      fields: {},
    }

    const noErr = await evaluate({ kind: 'noConsoleError', target: '', expected: '' }, obs)
    assert.equal(noErr.status, 'FAIL')
    const hasErr = await evaluate({ kind: 'consoleContains', target: '', expected: 'TypeError' }, obs)
    assert.equal(hasErr.status, 'PASS')

    const visualCheck = {
      kind: 'visual' as const,
      target: '#chart-root',
      expected: 'Bar chart axis labels do not overlap.',
      visual: { compareBeforeAfter: true, region: 'chart canvas' },
    }
    const review = await evaluate(visualCheck, obs, null)
    assert.equal(review.status, 'REVIEW')

    let seenImages: ModelImage[] | undefined
    const mockJudge: ModelCall = async (_system, _data, _schema, images) => {
      seenImages = images
      return JSON.stringify({ verdict: 'PASS', evidence: 'All axis labels are clearly separated with no overlap.' })
    }
    const judged = await evaluate(visualCheck, obs, mockJudge)
    assert.equal(judged.status, 'PASS')
    assert.equal(seenImages?.length, 2)
    assert.deepEqual(
      seenImages?.map(i => i.label),
      ['before', 'after'],
    )
    assert.match(judged.quote ?? '', /clearly separated/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('monotonic RSI lineage survives binding repair, detects tampering, and rejects weakening', () => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-rsi-lineage-'))
  try {
    const gen1 = samplePlan()
    const hash1 = computeOracleHash(gen1)
    gen1.oracleEvolution = {
      issueId: 'ISSUE-42',
      patchBlind: true,
      monotonic: true,
      generation: 1,
      oracleHash: hash1,
      parentOracleHash: null,
      history: [
        {
          generation: 1,
          at: new Date().toISOString(),
          reason: 'initial_bootstrap',
          parentOracleHash: null,
          oracleHash: hash1,
          addedCheckCount: 1,
        },
      ],
    }
    assertValidPlan(gen1)
    savePlan(dir, gen1)

    // Action-only binding repair preserves oracleEvolution & oracleHash
    const { bindings } = splitPlan(gen1)
    bindings.cases[0].steps[0].target = 'Draw Chart'
    persistRepair(dir, bindings)
    const reloaded = readPlan(dir)
    assert.equal(assertOracleUnchanged(reloaded), hash1)

    // Monotonic addition succeeds
    const gen2 = structuredClone(reloaded)
    gen2.cases[0].checks.push({ kind: 'appears', target: '', expected: 'Total: 42' })
    const hash2 = computeOracleHash(gen2)
    gen2.oracleEvolution = {
      ...reloaded.oracleEvolution!,
      generation: 2,
      parentOracleHash: hash1,
      oracleHash: hash2,
      history: [
        ...reloaded.oracleEvolution!.history,
        {
          generation: 2,
          at: new Date().toISOString(),
          reason: 'pass_then_probe',
          parentOracleHash: hash1,
          oracleHash: hash2,
          addedCheckCount: 1,
        },
      ],
    }
    const mono = assertMonotonicEvolution(reloaded, gen2)
    assert.equal(mono.addedCheckCount, 1)
    assert.equal(mono.nextHash, hash2)

    // Dropping or weakening an existing check is strictly rejected
    const weakened = structuredClone(gen2)
    weakened.cases[0].checks = [{ kind: 'appears', target: '', expected: 'Total: 42' }]
    assert.throws(() => assertMonotonicEvolution(reloaded, weakened), /Monotonic RSI violation/)

    // Tampering with oracle.spec is caught by assertOracleUnchanged
    const specPath = join(dir, 'oracle.spec')
    const spec = JSON.parse(readFileSync(specPath, 'utf8'))
    spec.cases[0].oracle[0].expected = 'tampered'
    writeFileSync(specPath, JSON.stringify(spec, null, 2))
    assert.throws(() => assertOracleUnchanged(readPlan(dir)), /Oracle integrity violation/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SessionScheduler runs distinct desktop windows concurrently and serializes same-window locks', async () => {
  const scheduler = new SessionScheduler()
  const keyA = resourceLockKey({ target: 'desktop', window: 'VS Code' })
  const keyB = resourceLockKey({ target: 'desktop', window: 'Chrome' })
  assert.notEqual(keyA, keyB)

  let maxConcurrent = 0
  let current = 0
  await Promise.all([
    scheduler.withResource(keyA, async () => {
      current++
      maxConcurrent = Math.max(maxConcurrent, current)
      await delay(30)
      current--
    }),
    scheduler.withResource(keyB, async () => {
      current++
      maxConcurrent = Math.max(maxConcurrent, current)
      await delay(30)
      current--
    }),
  ])
  assert.equal(maxConcurrent, 2)

  const order: string[] = []
  await Promise.all([
    scheduler.withResource(keyA, async () => {
      order.push('first-start')
      await delay(25)
      order.push('first-end')
    }),
    scheduler.withResource(keyA, async () => {
      order.push('second-start')
      order.push('second-end')
    }),
  ])
  assert.deepEqual(order, ['first-start', 'first-end', 'second-start', 'second-end'])

  const mapped = await runParallel([3, 1, 2], 2, async n => {
    await delay(n * 10)
    return n * 10
  })
  assert.deepEqual(mapped, [30, 10, 20])
})

test('Differential Co-Evolution RSI distills discriminating checks when passing candidates diverge', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-rsi-diff-'))
  try {
    const planDir = join(dir, 'verifier')
    const gen1 = await bootstrapVerifier({
      plan: samplePlan(),
      outDir: planDir,
      issueId: 'SWE-201',
      replay: { local: 'http://127.0.0.1:3000' },
      replayFn: async (): Promise<VerificationReport> => ({
        results: [
          {
            id: '1-1440',
            status: 'FAIL',
            consoleErrors: ['ReferenceError: renderBar is not defined'],
            checks: [
              {
                kind: 'noConsoleError',
                target: '',
                expected: '',
                status: 'FAIL',
                actual: ['ReferenceError: renderBar is not defined'],
              },
            ],
          },
        ],
        verified: false,
      }),
    })
    assert.equal(gen1.generation, 1)

    // Both patch-shortcut and patch-faithful pass Gen-1 (noConsoleError),
    // but patch-shortcut renders "Total: 0" while patch-faithful renders "Total: 42".
    const refiner: ModelCall = async system => {
      if (system.includes('Differential Co-Evolution')) {
        return JSON.stringify({
          hasMeaningfulDivergence: true,
          rationale: 'patch-faithful renders the computed chart total 42 whereas patch-shortcut displays 0.',
          preferredCandidateId: 'patch-faithful',
          discriminatingChecks: [{ kind: 'appears', target: '', expected: 'Total: 42', region: '' }],
        })
      }
      return JSON.stringify({ residualViolation: false, rationale: 'No remaining issues.', proposedChecks: [] })
    }

    const summary = await verifyCandidatesParallel({
      planDir,
      outDir: join(dir, 'candidates'),
      concurrency: 2,
      replay: { webBackend: 'ego' },
      candidates: [
        { id: 'patch-shortcut', local: 'http://127.0.0.1:4001' },
        { id: 'patch-faithful', local: 'http://127.0.0.1:4002' },
      ],
      coEvolve: {
        refiner,
        enableDifferential: true,
        enablePassThenProbe: true,
        maxEvolutionRounds: 2,
      },
      replayFn: async opts => {
        const currentPlan = readPlan(opts.plan)
        const hasTotalCheck = currentPlan.cases[0].checks.some(c => c.kind === 'appears' && c.expected === 'Total: 42')
        const isFaithful = opts.local?.endsWith('4002')
        const afterText = isFaithful ? 'Chart rendered\nTotal: 42' : 'Chart rendered\nTotal: 0'
        const checks = [
          { kind: 'noConsoleError' as const, target: '', expected: '', status: 'PASS' as const, actual: [] },
          ...(hasTotalCheck
            ? [
                {
                  kind: 'appears' as const,
                  target: '',
                  expected: 'Total: 42',
                  status: (isFaithful ? 'PASS' : 'FAIL') as 'PASS' | 'FAIL',
                  actual: [afterText],
                },
              ]
            : []),
        ]
        const passed = checks.every(c => c.status === 'PASS')
        return {
          results: [
            {
              id: '1-1440',
              status: passed ? 'PASS' : 'FAIL',
              actions: [{ op: 'click', target: 'Render Chart' }],
              consoleErrors: [],
              observation: { intent: currentPlan.intent, before: 'Empty', after: afterText, fields: {} },
              checks,
            },
          ],
          verified: passed,
        }
      },
    })

    assert.equal(summary.evolved, true)
    assert.equal(summary.generation, 2)
    assert.equal(summary.parentOracleHash, gen1.oracleHash)
    assert.equal(summary.evolutionEvents[0].reason, 'differential_refinement')
    assert.equal(summary.bestCandidateId, 'patch-faithful')
    assert.equal(summary.passedCount, 1)
    assert.deepEqual(
      summary.candidates.map(c => c.id),
      ['patch-faithful', 'patch-shortcut'],
    )
    assert.equal(summary.candidates[1].verifierFeedback[0].oracleGeneration, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Pass-Then-Probe RSI discovers deeper residual bug after crash is fixed and evolves O_1 -> O_2', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-rsi-probe-'))
  try {
    const planDir = join(dir, 'verifier')
    await bootstrapVerifier({
      plan: samplePlan(),
      outDir: planDir,
      issueId: 'SWE-202',
      allowUnverified: true,
      replay: { local: 'http://127.0.0.1:3000' },
      replayFn: async (): Promise<VerificationReport> => ({
        results: [
          {
            id: '1-1440',
            status: 'FAIL',
            checks: [{ kind: 'noConsoleError', target: '', expected: '', status: 'FAIL', actual: ['crash'] }],
          },
        ],
        verified: false,
      }),
    })

    const refiner: ModelCall = async () =>
      JSON.stringify({
        residualViolation: true,
        rationale: 'Crash is fixed, but axis labels still overlap in the newly visible chart.',
        proposedChecks: [
          { kind: 'visual', target: '#chart-root', expected: 'Axis labels must not overlap.', region: 'x-axis' },
        ],
      })

    const summary = await verifyCandidatesParallel({
      planDir,
      outDir: join(dir, 'probe-out'),
      replay: { webBackend: 'ego' },
      candidates: [{ id: 'patch-v1', local: 'http://127.0.0.1:4010' }],
      coEvolve: {
        refiner,
        enableDifferential: false,
        enablePassThenProbe: true,
        maxEvolutionRounds: 1,
      },
      replayFn: async opts => {
        const currentPlan = readPlan(opts.plan)
        const hasVisual = currentPlan.cases[0].checks.some(c => c.kind === 'visual')
        return {
          results: [
            {
              id: '1-1440',
              status: hasVisual ? 'FAIL' : 'PASS',
              actions: [{ op: 'click', target: 'Render Chart' }],
              consoleErrors: [],
              observation: { intent: currentPlan.intent, before: 'Empty', after: 'Chart drawn', fields: {} },
              checks: [
                { kind: 'noConsoleError', target: '', expected: '', status: 'PASS', actual: [] },
                ...(hasVisual
                  ? [
                      {
                        kind: 'visual' as const,
                        target: '#chart-root',
                        expected: 'Axis labels must not overlap.',
                        status: 'FAIL' as const,
                        actual: { evidence: 'X-axis labels overlap' },
                        message: 'X-axis labels overlap',
                      },
                    ]
                  : []),
              ],
            },
          ],
          verified: !hasVisual,
        }
      },
    })

    assert.equal(summary.evolved, true)
    assert.equal(summary.generation, 2)
    assert.equal(summary.evolutionEvents[0].reason, 'pass_then_probe')
    assert.equal(summary.bestCandidateId, null)
    assert.equal(summary.passedCount, 0)
    assert.equal(summary.candidates[0].overall, 'APP_BUG')
    assert.equal(summary.candidates[0].failureStep, 1)

    // Verify manual evolveVerifier enforces Counterexample Gate
    await assert.rejects(
      () =>
        evolveVerifier({
          planDir,
          reason: 'sharpen_rubric',
          addedChecks: [{ kind: 'appears', target: '', expected: 'Legend' }],
          counterexampleTarget: { local: 'http://127.0.0.1:4010' },
          replayFn: async (): Promise<VerificationReport> => ({
            results: [
              {
                id: '1-1440',
                status: 'PASS',
                checks: [{ kind: 'appears', target: '', expected: 'Legend', status: 'PASS', actual: ['Legend'] }],
              },
            ],
            verified: true,
          }),
        }),
      /RSI_COUNTEREXAMPLE_GATE_FAILED/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('triageRow pinpoints failureStep and attaches RSI oracleGeneration + oracleHash', () => {
  const plan = samplePlan()
  const hash = computeOracleHash(plan)
  plan.oracleEvolution = {
    patchBlind: true,
    monotonic: true,
    generation: 3,
    oracleHash: hash,
    parentOracleHash: 'prevhash1234',
    history: [
      {
        generation: 3,
        at: new Date().toISOString(),
        reason: 'pass_then_probe',
        parentOracleHash: 'prevhash1234',
        oracleHash: hash,
        addedCheckCount: 1,
      },
    ],
  }
  const item = triageRow(
    {
      id: '1-1440',
      status: 'FAIL',
      actions: [
        { op: 'click', target: 'Step 1' },
        { op: 'click', target: 'Step 2' },
      ],
      checks: [{ kind: 'appears', target: '', expected: 'Saved', atStep: 1, status: 'FAIL', actual: [] }],
    },
    { plan },
  )
  assert.equal(item.category, 'APP_BUG')
  assert.equal(item.failureStep, 1)
  assert.equal(item.agentHandoff?.doNotModifyOracle, true)
  assert.equal(item.agentHandoff?.oracleHash, hash)
  assert.equal(item.agentHandoff?.oracleGeneration, 3)
})
