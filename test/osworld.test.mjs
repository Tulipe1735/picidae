import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const visual = (...names) => ({
  probes: [],
  conditions: names.map(expected => ({ requirement: expected, expected, kind: 'visual', source: '' })),
})

import { guestSession } from '../src/desktop-replay.ts'
import { verifyTaskResult } from '../src/verification-loop.ts'

test('task delivery isolates intent, reports each condition and does not infer missing evidence', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const session = {
    async perform(op) {
      assert.equal(op, 'inspect')
    },
    async settle() {},
    async screenshot(path) {
      writeFileSync(path, 'fake screenshot')
    },
    async text() {
      return '{"windows":[],"files":[]}'
    },
  }
  for (const [status, expected] of [
    ['FAIL', 'FAIL'],
    ['UNSURE', 'UNKNOWN'],
    ['PASS', 'PASS'],
  ]) {
    let calls = 0
    const result = await verifyTaskResult(
      'save and display',
      session,
      async (_, data) => {
        if (!calls++) {
          assert.deepEqual(data, { intent: 'save and display', correction: undefined })
          return JSON.stringify(visual('saved', 'displayed'))
        }
        return JSON.stringify({ verdict: calls === 2 ? 'PASS' : status, evidence: 'visible window' })
      },
      dir,
    )
    assert.equal(result.verdict, expected)
    assert.equal(result.checks.length, 2)
    assert.deepEqual(result.unmet, status === 'FAIL' ? ['displayed'] : [])
    assert.deepEqual(result.unknown, status === 'UNSURE' ? ['displayed'] : [])
  }
  for (const judge of [
    async () => '{bad',
    async () => '{"conditions":[]}',
    async () => {
      throw Error('quota')
    },
  ]) {
    assert.equal((await verifyTaskResult('intent', session, judge, dir)).verdict, 'ERROR')
  }
  const broken = {
    ...session,
    async perform() {
      throw Error('No guest')
    },
  }
  assert.equal(
    (await verifyTaskResult('intent', broken, async () => JSON.stringify(visual('saved')), dir)).verdict,
    'ERROR',
  )
})

test('guest is loopback-only and has no host fallback', async t => {
  assert.throws(() => guestSession(0))
  assert.throws(() => guestSession('https://example.com'))
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:15000/execute')
    assert.equal(init.redirect, 'error')
    assert.equal(JSON.parse(init.body).shell, false)
    throw Error('guest down')
  })
  await assert.rejects(guestSession(15000).perform('inspect'), /guest down/)
  await assert.rejects(guestSession(15000).perform('click'), /Unsupported/)
})

test('MCP session binding and blind archive keep the grader and trajectory private', async t => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const { createServer } = await import('node:http')
  const { resolve } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'archived-'))
  writeFileSync(join(dir, 'partial.txt'), 'promo.gif 1920x1080')
  writeFileSync(join(dir, 'result.json'), 'PRIVATE_GRADER')
  writeFileSync(join(dir, 'traj.jsonl'), 'PRIVATE_SOLVER')
  const requests = []
  const server = createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    requests.push(data)
    const answer =
      requests.length === 1
        ? {
            probes: [],
            conditions: [
              {
                kind: 'meaning',
                source: '/archive',
                requirement: 'correct dimensions',
                expected: 'correct dimensions',
              },
            ],
          }
        : { verdict: 'PASS', quote: 'promo.gif 1920x1080' }
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  const client = new Client({ name: 'test', version: '1' })
  t.after(async () => {
    await client.close()
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      cwd: dir,
      args: [
        resolve('src/mcp.ts'),
        '--vm-session',
        'bound',
        '--vm-snapshot',
        '.',
        '--verifier-provider',
        'openai',
        '--verifier-model',
        'stub',
        '--verifier-endpoint',
        'http://127.0.0.1:' + server.address().port + '/v1',
      ],
    }),
  )
  const invoke = args =>
    client.callTool({
      name: 'picidae_verify_task_result',
      arguments: { session: 'bound', intent: 'make GIF', ...args },
    })
  assert.equal((await invoke({ session: 'invalid' })).structuredContent.verdict, 'ERROR')
  const rejected = await invoke({ history: 'private' })
  assert.ok(rejected.isError || !requests.some(s => s.includes('private')))
  assert.equal(requests.length, 0)
  const { structuredContent: result } = await invoke({})
  assert.equal(result.verdict, 'UNKNOWN', JSON.stringify(result))
  assert.equal(result.checks[0].status, 'PASS')
  assert.equal(requests.length, 2)
  assert.doesNotMatch(requests.join(''), /PRIVATE_SOLVER|PRIVATE_GRADER/)
})

test('active probe rejects unobserved windows, VM control ports and write actions before dispatch', async () => {
  const { activeProbes } = await import('../src/active-probes.ts')
  const state = JSON.stringify({ windows: ['_NET_WM_NAME(UTF8_STRING) = "Result"'], files: [] })
  for (const [backend, resource, target] of [
    ['rust-atspi', 'Result', 'Delete'],
    ['rust-atspi', 'Unknown', 'Details'],
    ['ego', 'http://localhost:5000/', ''],
    ['ego', 'http://localhost:4001/', ''],
  ]) {
    let dispatched = false
    await assert.rejects(
      activeProbes(
        'Open http://localhost:5000/ and http://localhost:4000/',
        state,
        [{ backend, resource, target }],
        '.',
        async () => {
          dispatched = true
        },
        async () => {},
      ),
      /Unsupported desktop probe|Unknown Web app/,
    )
    assert.equal(dispatched, false)
  }
})

test('a failed active probe cannot be rescued by a positive visual verdict', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'failed-probe-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let calls = 0
  const result = await verifyTaskResult(
    'show details',
    {
      async perform() {},
      async settle() {},
      async screenshot(file) {
        writeFileSync(file, 'snapshot')
      },
      async text() {
        return '{"files":[],"windows":[]}'
      },
      async interact() {
        throw Error('Guest AT-SPI disconnected')
      },
    },
    async () => (++calls === 1 ? JSON.stringify(visual('show details')) : '{"verdict":"PASS","evidence":"screen"}'),
    dir,
  )
  assert.equal(result.verdict, 'ERROR')
  assert.equal(calls, 1)
})

test('R0 reuses numeric and field predicates with no judge and evolves on development errors only', async t => {
  const { taskProgram, reviseProgram, runConditions, digest } = await import('../src/task-program.ts')
  const dir = mkdtempSync(join(tmpdir(), 'program-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'R0.json')
  const intent = 'Make a 1920px GIF under 1 MiB'
  const logic = kind =>
    JSON.stringify({
      probes: [],
      conditions: [
        { requirement: 'size', kind, source: '/files/promo.gif/bytes', expected: '1048576' },
        { requirement: 'width', kind: 'value', source: '/files/promo.gif/size/0', expected: '1920' },
      ],
    })
  const r0 = await taskProgram(intent, async () => logic('lte'), file)
  const reloaded = await taskProgram(
    intent,
    async () => {
      throw Error('Unexpected recompile')
    },
    file,
  )
  assert.deepEqual(reloaded, r0)
  await assert.rejects(
    taskProgram('different', async () => logic('lt'), file),
    /mismatch/,
  )
  const example = (bytes, label) => ({
    split: 'dev',
    facts: { files: { 'promo.gif': { bytes, size: [1920, 1080] } } },
    ground_truth: { size: label, width: 'PASS' },
  })
  const examples = [example(1048576, 'FAIL'), example(1048575, 'PASS')]
  const { candidate, before, after } = await reviseProgram(r0, examples, async () => logic('lt'))
  const whole = examples.map(e => ({ ...e, ground_truth: e.ground_truth.size }))
  assert.deepEqual((await reviseProgram(r0, whole, async () => logic('lt'))).before, ['0'])
  await assert.rejects(reviseProgram(r0, [{ ...whole[0], ground_truth: undefined }], async () => logic('lt')))
  assert.deepEqual(before, ['0:size'])
  assert.deepEqual(after, [])
  assert.equal(candidate.parent, digest(r0))
  assert.equal(candidate.revision, 1)
  await assert.rejects(reviseProgram(r0, [{ ...examples[0], split: 'holdout' }], async () => logic('lt')))
  await assert.rejects(
    reviseProgram(r0, examples, async () => logic('gte')),
    /regression/,
  )
  assert.deepEqual(
    (await runConditions(candidate, {}, {})).map(c => c.status),
    ['REVIEW', 'REVIEW'],
  )
  const session = {
    async perform() {},
    async settle() {},
    async text() {
      return JSON.stringify({ files: [{ path: 'Desktop/promo.gif', bytes: 1048577, size: [1920, 1080] }], windows: [] })
    },
    async screenshot(path) {
      writeFileSync(path, 'unused')
    },
  }
  const result = await verifyTaskResult(
    intent,
    session,
    async () => {
      throw Error('Unexpected inference')
    },
    dir,
    file,
  )
  assert.equal(result.verdict, 'FAIL')
  assert.deepEqual(result.unmet, ['size'])
  assert.equal(result.programHash, digest(r0))
})

test('guest session checks cannot fall back to a fresh browser or an ambiguous session', async () => {
  const { probeGuestTab } = await import('../src/guest-tab.ts')
  const { activeProbes } = await import('../src/active-probes.ts')
  await assert.rejects(probeGuestTab({ target: '', resource: 'current' }, undefined, '.'), /No snapshot/)
  await assert.rejects(
    probeGuestTab({ target: 'localStorage:token', resource: 'current' }, 12000, '.'),
    /Unsupported storage/,
  )
  await assert.rejects(
    activeProbes(
      'check sessionStorage http://localhost:4000/',
      '{"windows":[],"files":[]}',
      [{ backend: 'ego', resource: 'http://localhost:4000/', target: '' }],
      '.',
    ),
    /original tab/,
  )
})
