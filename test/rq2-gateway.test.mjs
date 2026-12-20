import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gatewayRetry } from '../evals/compare-deconfounded.mjs'
import { ask, object, str } from '../src/model.ts'

const counters = () => ({ requests: 0, retries: 0, failures: [] })

test('RQ2 resends the identical request on gateway failure without spending a decision attempt', async () => {
  const transport = counters()
  const sleeps = []
  const payloads = []
  const client = async (system, data, schema) => {
    payloads.push([system, data, schema])
    if (payloads.length === 1) throw Error('Model HTTP 502')
    if (payloads.length === 2) throw Error('Model HTTP 503')
    return payloads.length < 5 ? '{}' : '{"answer":"ok"}'
  }
  const call = gatewayRetry(client, transport, 'generation', 'E2', ms => sleeps.push(ms))
  const answer = await ask(call, 'Check', { input: 'hello' }, object({ answer: str }))
  assert.equal(answer.answer, 'ok')
  assert.deepEqual(sleeps, [2000, 4000])
  assert.equal(transport.requests, 3)
  assert.equal(transport.retries, 2)
  assert.deepEqual(payloads[0], payloads[1])
  assert.deepEqual(payloads[1], payloads[2])
  assert.ok(payloads[3][1].correction)
  assert.deepEqual(transport.failures.map(f => [f.request, f.stage, f.arm, f.attempt, f.error]), [
    [1, 'generation', 'E2', 1, 'Model HTTP 502'],
    [1, 'generation', 'E2', 2, 'Model HTTP 503'],
  ])
})

test('RQ2 gives up after two retries, logs the terminal error and does not retry unrelated errors', async () => {
  const transport = counters()
  const error = Error('Model HTTP 504')
  const judge = gatewayRetry(async () => { throw error }, transport, 'judge', 'E3', () => {})
  await assert.rejects(judge(), e => e === error)
  assert.deepEqual(transport.failures.map(f => f.delayMs), [2000, 4000, 0])
  for (const message of ['Model HTTP 429', 'Model HTTP 500', 'Malformed output']) {
    const call = gatewayRetry(async () => { throw Error(message) }, transport, 'analyst', null, assert.fail)
    await assert.rejects(call(), { message })
  }
  assert.equal(transport.requests, 4)
  assert.equal(transport.retries, 2)
  assert.equal(transport.failures.length, 3)
})
