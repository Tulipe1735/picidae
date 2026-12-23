import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { evaluate } from '../src/oracle.ts'
import { assemble, splitPlan } from '../src/plans.ts'
import { arb, checkProperties, compilePropertyPlan } from '../src/property.ts'
import { assertValidPlan } from '../src/schemas.ts'
import { explore, probeOracleSanity, summarizeTlaSpec } from '../src/tla.ts'
import { triageRow } from '../src/triage.ts'

const readDemo = file => readFileSync(new URL('../demos/tla/' + file, import.meta.url), 'utf8')
const tlaSource = readDemo('oracle.tla.ts')
const tlaControls = JSON.parse(readDemo('controls.json'))

test('L2 declarative invariants: boundary, roundTrip, idempotence, and consistency', async () => {
  // 1. Boundary pass & fail with clear diagnostic message
  const boundaryCheck = {
    kind: 'invariant',
    target: '',
    expected: '>= 0',
    invariant: { pattern: 'boundary', name: 'cartTotal', extract: 'Total:\\s*\\$?(-?[0-9]+(?:\\.[0-9]+)?)', min: 0 },
  }
  const passBoundary = await evaluate(boundaryCheck, {
    intent: 'Cart total never negative',
    before: 'Total: $10',
    after: 'Total: $0',
    fields: {},
  })
  assert.equal(passBoundary.status, 'PASS')
  assert.equal(passBoundary.actual, 0)

  const failBoundary = await evaluate(boundaryCheck, {
    intent: 'Cart total never negative',
    before: 'Total: $10',
    after: 'Total: $-5',
    fields: {},
  })
  assert.equal(failBoundary.status, 'FAIL')
  assert.match(failBoundary.message, /cartTotal.*>= 0.*-5/)

  // Triage surfaces invariant diagnostic message directly
  const triaged = triageRow({ id: '1-1440', scenario: 'coupon', status: 'FAIL', checks: [failBoundary] })
  assert.equal(triaged.category, 'APP_BUG')
  assert.match(triaged.headline, /cartTotal.*>= 0.*-5/)

  // 2. Round-trip persistence check
  const roundTripCheck = {
    kind: 'invariant',
    target: 'Display Name',
    expected: 'Ada Lovelace',
    atPath: '/profile',
    invariant: { pattern: 'roundTrip', name: 'profileName' },
  }
  const passRt = await evaluate(roundTripCheck, {
    intent: 'Profile name persists',
    before: '',
    after: 'Profile saved',
    fields: { 'Display Name': 'Ada Lovelace' },
  })
  assert.equal(passRt.status, 'PASS')

  // 3. Idempotence check (duplicate request caught)
  const idemCheck = {
    kind: 'invariant',
    target: '',
    expected: 'at most 1 charge',
    invariant: { pattern: 'idempotence', name: 'chargeOnce', requestPattern: '^POST /api/charge$', maxRequests: 1 },
  }
  const failIdem = await evaluate(idemCheck, {
    intent: 'Double submit does not double charge',
    before: '',
    after: 'Paid',
    requests: ['POST /api/charge', 'POST /api/charge'],
    fields: {},
  })
  assert.equal(failIdem.status, 'FAIL')
  assert.match(failIdem.message, /at most 1 request.*got 2/)

  // 4. Consistency check (total === price * qty)
  const consistencyCheck = {
    kind: 'invariant',
    target: '',
    expected: 'total = price * qty',
    invariant: {
      pattern: 'consistency',
      name: 'orderMath',
      left: { extract: 'Total:\\s*\\$?([0-9.]+)' },
      combine: {
        op: 'mul',
        a: { extract: 'Price:\\s*\\$?([0-9.]+)' },
        b: { extract: 'Qty:\\s*([0-9]+)' },
      },
      relation: 'eq',
      tolerance: 0.01,
    },
  }
  const passCons = await evaluate(consistencyCheck, {
    intent: 'Total equals price times quantity',
    before: '',
    after: 'Price: $19.50\nQty: 2\nTotal: $39.00',
    fields: {},
  })
  assert.equal(passCons.status, 'PASS')

  const failCons = await evaluate(consistencyCheck, {
    intent: 'Total equals price times quantity',
    before: '',
    after: 'Price: $19.50\nQty: 2\nTotal: $45.00',
    fields: {},
  })
  assert.equal(failCons.status, 'FAIL')
  assert.match(failCons.message, /45 eq 39/)
})

test('L2 atStep and atPath metadata survive plan validation and oracle/binding split', () => {
  const plan = {
    version: 1,
    intent: 'Checkout total is consistent on confirmation and order history',
    cases: [
      {
        scenario: 'checkout multi-point',
        path: '/checkout',
        steps: [
          { op: 'fill', target: 'Coupon', value: 'SAVE10' },
          { op: 'click', target: 'Pay' },
        ],
        checks: [
          { kind: 'value', target: 'Coupon', expected: 'SAVE10', atStep: 1 },
          {
            kind: 'invariant',
            target: '',
            expected: '>= 0',
            invariant: { pattern: 'boundary', name: 'confirmTotal', extract: 'Total:\\s*\\$(-?[0-9.]+)', min: 0 },
          },
          { kind: 'appears', target: '', expected: 'Order #1001', atPath: '/orders' },
        ],
      },
    ],
  }
  assertValidPlan(plan)
  const { spec, bindings } = splitPlan(plan)
  assert.equal(spec.cases[0].oracle[0].atStep, 1)
  assert.equal(spec.cases[0].oracle[2].atPath, '/orders')
  assert.equal('oracle' in bindings.cases[0], false)
  const reassembled = assemble(spec, bindings)
  assertValidPlan(reassembled)
  assert.equal(reassembled.cases[0].checks[2].atPath, '/orders')
})

test('L3 property-based oracle shrinks cart+coupon bug to minimal counterexample and warns on single boundary', async () => {
  const cartArb = arb.record({
    items: arb.array(arb.int(1, 50), { minLength: 0, maxLength: 5 }),
    coupon: arb.int(0, 100),
  })

  // Buggy pricing: forgets to clamp total at 0
  const buggyTotal = ({ items, coupon }) => items.reduce((s, p) => s + p, 0) - coupon

  const report = await checkProperties(
    cartArb,
    [
      {
        name: 'total-non-negative',
        pattern: 'boundary',
        check: input => {
          const total = buggyTotal(input)
          return { ok: total >= 0, message: `Expected total >= 0, got ${total}` }
        },
      },
    ],
    { seed: 42, numRuns: 30 },
  )

  assert.equal(report.ok, false)
  assert.equal(report.warnings.length, 1)
  assert.match(report.warnings[0], /Single boundary property/)
  assert.deepEqual(report.failure.minimalInput, { items: [], coupon: 1 })

  // Deterministic across runs with the same seed
  const repeat = await checkProperties(
    cartArb,
    [
      {
        name: 'total-non-negative',
        pattern: 'boundary',
        check: input => buggyTotal(input) >= 0,
      },
    ],
    { seed: 42, numRuns: 30 },
  )
  assert.deepEqual(repeat.failure.minimalInput, report.failure.minimalInput)

  // Paired properties (boundary + consistency) catch trivial always-zero implementation with zero warnings
  const trivialTotal = () => 0
  const paired = await checkProperties(
    cartArb,
    [
      { name: 'total-non-negative', pattern: 'boundary', check: input => trivialTotal(input) >= 0 },
      {
        name: 'no-coupon-equals-sum',
        pattern: 'consistency',
        check: input => input.coupon > 0 || trivialTotal(input) === input.items.reduce((s, p) => s + p, 0),
      },
    ],
    { seed: 7, numRuns: 30 },
  )
  assert.equal(paired.warnings.length, 0)
  assert.equal(paired.ok, false)
  assert.equal(paired.failure.property, 'no-coupon-equals-sum')
  assert.deepEqual(paired.failure.minimalInput, { items: [1], coupon: 0 })
})

test('L3 compilePropertyPlan produces frozen valid VerificationPlan with boundaries + seeded samples', () => {
  const compiled = compilePropertyPlan({
    intent: 'Order discount boundary and non-negative total',
    path: '/checkout',
    seed: 123,
    numRuns: 4,
    params: {
      subtotal: { type: 'int', min: 0, max: 200 },
      coupon: { type: 'int', min: 0, max: 50 },
    },
    steps: [
      { op: 'fill', target: 'Subtotal', value: '{subtotal}' },
      { op: 'fill', target: 'Coupon', value: '{coupon}' },
      { op: 'click', target: 'Calculate' },
    ],
    checks: [
      {
        kind: 'invariant',
        target: '',
        expected: '>= 0',
        invariant: { pattern: 'boundary', name: 'totalNonNeg', extract: 'Total:\\s*(-?[0-9.]+)', min: 0 },
      },
    ],
  })
  assertValidPlan(compiled.plan)
  assert.equal(compiled.seed, 123)
  assert.equal(compiled.randomCases, 4)
  assert.equal(compiled.totalCases, compiled.boundaryCases + compiled.randomCases)
  assert.equal(compiled.warnings.length, 1)
  assert.ok(compiled.plan.cases[0].scenario.startsWith('property[boundary#1]'))
})

test('L4 tla-ts hardening: intermediate atStep checks, natural-language summary, and mutation sanity probe', async () => {
  // 1. Intermediate checks on multi-step trace
  const { plan } = await explore(tlaSource, tlaControls, { checkIntermediate: true })
  const upper = plan.cases.find(c => c.scenario === 'increment → increment → increment')
  assert.equal(upper.steps.length, 3)
  assert.equal(upper.checks.length, 3)
  assert.equal(upper.checks[0].atStep, 1)
  assert.equal(upper.checks[0].expected, 'Count: 1')
  assert.equal(upper.checks[1].atStep, 2)
  assert.equal(upper.checks[1].expected, 'Count: 2')
  assert.equal(upper.checks[2].atStep, undefined)
  assert.equal(upper.checks[2].expected, 'Count: 2')

  // 2. Natural-language audit summary
  const summary = summarizeTlaSpec(tlaSource)
  assert.equal(summary.variables.length, 1)
  assert.equal(summary.actions.length, 2)
  assert.equal(summary.invariants.length, 1)
  assert.ok(summary.summaryLines.some(l => l.includes('State "count" starts at 0')))
  assert.ok(summary.summaryLines.some(l => l.includes('Invariant "bounded"')))

  // 3. Mutation sanity probe kills guard mutants on good spec
  const sanity = await probeOracleSanity(tlaSource, tlaControls)
  assert.equal(sanity.ok, true)
  assert.ok(sanity.killed >= 2)

  // 4. Vacuous invariant fails sanity probe
  const vacuousSpec = tlaSource.replace('count >= 0 && count <= 2', 'true')
  const badSanity = await probeOracleSanity(vacuousSpec, tlaControls)
  assert.equal(badSanity.ok, false)
  assert.equal(badSanity.killed, 0)
})
