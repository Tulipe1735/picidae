import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SessionScheduler } from '../src/scheduler.ts'
import type { VerificationPlan, VerificationReport } from '../src/schemas.ts'
import { startVerification } from '../src/verification-loop.ts'

const plan: VerificationPlan = {
  version: 1,
  intent: 'Show ready after click',
  cases: [
    {
      scenario: 'ready',
      path: '/',
      steps: [{ op: 'click', target: 'Run' }],
      checks: [{ kind: 'appears', target: '', expected: 'Ready' }],
    },
  ],
}
function options() {
  return {
    out: mkdtempSync(join(tmpdir(), 'picidae-rounds-')),
    baseline: { dist: 'bug' },
    width: 1440,
    maxRounds: 2,
    plan,
    replay: {},
  }
}
const failure: VerificationReport = {
  results: [{ status: 'FAIL', checks: [{ ...plan.cases[0].checks[0], status: 'FAIL', actual: 'Idle' }] }],
}
const pass: VerificationReport = {
  results: [{ status: 'PASS', checks: [{ ...plan.cases[0].checks[0], status: 'PASS', actual: 'Ready' }] }],
}

test('no session when the original bug is not reproduced', async () => {
  await assert.rejects(
    startVerification(options(), async () => pass),
    /GATE_FAILED/,
  )
})
test('verification loop enforces round limit and closes after stop', async () => {
  const widths: string[] = []
  const loop = await startVerification(options(), async opts => {
    widths.push(opts.widths!)
    return failure
  })
  const first = await loop.verify({ dist: 'partial' })
  assert.equal(first.action, 'repair')
  assert.equal(first.viewport, 1440)
  assert.equal(first.feedback.length, 1)
  assert.equal((await loop.verify({ dist: 'bad' })).action, 'stop')
  await assert.rejects(loop.verify({ dist: 'more' }), /closed/)
  assert.deepEqual(widths, ['1440', '1440', '1440'])
})
test('static sessions distinguish execution failures and detect modified bindings', async () => {
  const opts = options()
  const loop = await startVerification(opts, async args =>
    args.dist === 'bug' ? failure : { results: [{ status: 'BLOCKED', errorCode: 'ENV_BLOCKED', errors: ['offline'] }] },
  )
  assert.equal((await loop.verify({ dist: 'offline' })).action, 'review')
  writeFileSync(join(opts.out, 'bindings.json'), JSON.stringify({ cases: [{ steps: [] }] }))
  await assert.rejects(loop.verify({ dist: 'edited' }), /plan changed/)
})
test('overlapping plans serialize and release all windows on failure', async () => {
  const scheduler = new SessionScheduler()
  const events: string[] = []
  const first = scheduler.withResources(['b', 'a', 'b'], async () => {
    events.push('first')
    await new Promise(resolve => setTimeout(resolve, 10))
    events.push('end')
    throw Error('failed')
  })
  const second = scheduler.withResources(['a', 'b'], async () => events.push('second'))
  await assert.rejects(first, /failed/)
  await second
  assert.deepEqual(events, ['first', 'end', 'second'])
  assert.deepEqual(scheduler.heldResources(), [])
})
