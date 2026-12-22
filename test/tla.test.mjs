import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { evaluate } from '../src/oracle.ts'
import { draftOracle, explore } from '../src/tla.ts'

const read = file => readFileSync(new URL('../demos/tla/' + file, import.meta.url), 'utf8')
const source = read('oracle.tla.ts')
const controls = JSON.parse(read('controls.json'))

test('tla freezes both saturation edges and never asks a judge', async () => {
  let calls = 0
  const draft = await draftOracle(async (_, input) => {
    calls++
    assert.deepEqual(input.variables, ['count'])
    assert.equal(input.actions.includes('Increment'), false)
    return JSON.stringify({source})
  }, controls)
  const { states, traces, plan } = await explore(draft, controls)
  assert.equal(states, 3)
  assert.equal(traces, 6)
  const upper = plan.cases.find(c => c.scenario === 'increment → increment → increment')
  const lower = plan.cases.find(c => c.scenario === 'decrement')
  assert.equal(lower.checks[0].expected, 'Count: 0')
  assert.equal(upper.checks[0].expected, 'Count: 2')
  assert.equal(upper.steps.length, 3)
  for (const [after, status] of [['Count: 2','PASS'],['Count: 3','FAIL']]) {
    const result = await evaluate(upper.checks[0], {before:'Count: 0',after,fields:{}},assert.fail)
    assert.equal(result.status,status)
  }
  assert.equal(calls, 1)
})

test('tla reports a concrete counterexample instead of publishing a partial plan', async () => {
  await assert.rejects(explore(source.replace('<= 2','< 2'),controls),/invariant-violation bounded Init → increment → increment/)
})

test('tla refuses implicit missing boundary transitions', async () => {
  await assert.rejects(explore(source.replace('count = count > 0 ? count - 1 : count','if (count > 0) count--'),controls),/Incomplete action coverage/)
})
