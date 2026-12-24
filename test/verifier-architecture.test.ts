import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { ModelCall, ModelImage } from '../src/model.ts'
import { evaluate } from '../src/oracle.ts'
import {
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
import { bootstrapVerifier } from '../src/verifier.ts'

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

test('sealed oracleHash survives binding repair and detects tampering', () => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-oracle-hash-'))
  try {
    const plan = samplePlan()
    const hash = computeOracleHash(plan)
    plan.oracleHash = hash
    assertValidPlan(plan)
    savePlan(dir, plan)

    // Action-only binding repair preserves oracleHash
    const { bindings } = splitPlan(plan)
    bindings.cases[0].steps[0].target = 'Draw Bar Chart'
    persistRepair(dir, bindings)
    const reloaded = readPlan(dir)
    assert.equal(reloaded.cases[0].steps[0].target, 'Draw Bar Chart')
    assert.equal(assertOracleUnchanged(reloaded), hash)

    // Direct tampering with oracle.spec is caught immediately
    const tampered = structuredClone(reloaded)
    tampered.cases[0].checks = [{ kind: 'appears', target: '', expected: 'Anything' }]
    assert.throws(() => assertOracleUnchanged(tampered), /Oracle integrity violation/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('bootstrapVerifier enforces the Discriminative Gate and seals oracleHash', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-bootstrap-'))
  try {
    const plan = samplePlan()
    const passReport: VerificationReport = {
      results: [{ id: '1-1440', status: 'PASS', checks: [{ ...plan.cases[0].checks[0], status: 'PASS', actual: [] }] }],
    }
    await assert.rejects(
      bootstrapVerifier({
        plan,
        outDir: join(dir, 'reject'),
        replay: { dist: 'bug' },
        replayFn: async () => passReport,
      }),
      /DISCRIMINATIVE_GATE_FAILED/,
    )

    const failReport: VerificationReport = {
      results: [
        { id: '1-1440', status: 'FAIL', checks: [{ ...plan.cases[0].checks[0], status: 'FAIL', actual: ['Boom'] }] },
      ],
    }
    const outDir = join(dir, 'sealed')
    const booted = await bootstrapVerifier({
      plan,
      outDir,
      issueId: 'ISSUE-42',
      replay: { dist: 'bug' },
      replayFn: async () => failReport,
    })
    assert.equal(booted.discriminativeGatePassed, true)
    assert.equal(booted.failedCheckCount, 1)
    assert.equal(booted.oracleHash, computeOracleHash(plan))
    const spec = JSON.parse(readFileSync(join(outDir, 'oracle.spec'), 'utf8'))
    assert.equal(spec.oracleHash, booted.oracleHash)
    assert.equal(spec.intentId, 'ISSUE-42')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SessionScheduler runs distinct desktop windows concurrently and serializes same-window locks', async () => {
  const scheduler = new SessionScheduler()
  const events: string[] = []
  let active = 0
  let maxConcurrent = 0

  const keyA = resourceLockKey({ target: 'desktop', window: 'Window A' })
  const keyB = resourceLockKey({ target: 'desktop', window: 'Window B' })
  assert.notEqual(keyA, keyB)

  await Promise.all([
    scheduler.withResource(keyA, async () => {
      active++
      maxConcurrent = Math.max(maxConcurrent, active)
      events.push('A1-start')
      await delay(30)
      events.push('A1-end')
      active--
    }),
    scheduler.withResource(keyB, async () => {
      active++
      maxConcurrent = Math.max(maxConcurrent, active)
      events.push('B1-start')
      await delay(30)
      events.push('B1-end')
      active--
    }),
    scheduler.withResource(keyA, async () => {
      events.push('A2-start')
      await delay(10)
      events.push('A2-end')
    }),
  ])

  assert.equal(maxConcurrent, 2)
  assert.ok(events.indexOf('A1-end') < events.indexOf('A2-start'))
  assert.deepEqual(scheduler.heldResources(), [])

  const results = await runParallel([1, 2, 3, 4], 2, async n => {
    await delay(5)
    return n * 10
  })
  assert.deepEqual(results, [10, 20, 30, 40])
})

test('triageRow pinpoints failureStep and attaches sealed oracleHash', () => {
  const plan = samplePlan()
  const hash = computeOracleHash(plan)
  plan.oracleHash = hash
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
})
