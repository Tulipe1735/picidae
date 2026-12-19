import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { repository } from '../src/source.ts'
import { generate } from '../src/agent.ts'
import { evaluate, addedLines } from '../src/oracle.ts'
import { makeSite } from '../src/site.ts'

function fixture(t, extra = {}, link = false) {
  const root = mkdtempSync(join(tmpdir(), 'intent-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-C', root, ...args])
  git('init', '--quiet')
  mkdirSync(join(root, 'wiki'))
  writeFileSync(join(root, 'wiki/notes.ts'), 'ignored')
  writeFileSync(join(root, 'notes.md'), 'ignored')
  writeFileSync(join(root, 'old.test.ts'), 'ignored')
  writeFileSync(join(root, 'page.tsx'), 'const path="/book";\n<button>Reserve</button>')
  for (const [rel, body] of Object.entries(extra)) {
    const full = join(root, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, body)
  }
  if (link) symlinkSync('notes.md', join(root, 'link.ts'))
  git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=local@example.invalid', 'commit', '-qm', 'fixture')
  return repository(root)
}

test('tracked symlinks are excluded', t => {
  try {
    assert.equal(fixture(t, {}, true).count, 1)
  } catch (e) {
    if (process.platform === 'win32' && e.syscall === 'symlink' && e.code === 'EPERM') return t.skip('Requires symlink privilege')
    throw e
  }
})

test('only tracked source is available, excluding tests, wiki and prose', t => {
  const repo = fixture(t)
  assert.equal(repo.count, 1)
  assert.deepEqual(repo.search(['ignored']), [])
  assert.throws(() => repo.read('../.env', 1))
  assert.equal(repo.search(['Reserve'])[0].file, 'page.tsx')
})

test('source indexing handles 2-char CJK labels, multi-line tags, lazy imports, and @/ alias routes', t => {
  const repo = fixture(t, {
    'src/app/routes.tsx': 'import { DemoPage } from "@/shop/DemoPage"\nconst r1 = [{ path: "/shop/demo", element: <DemoPage /> }]\nconst r2 = createRoute({ path: "/shop/lazy", component: lazy(() => import("@/shop/LazyPage")) })',
    'src/shop/DemoPage.tsx': '<label>\n  <input id="agree" type="checkbox" />\n  同意协议\n</label>\n<button>登录</button>',
    'src/shop/LazyPage.tsx': '<input id="lazy-title" /><button>保存</button>',
  })
  const hits = repo.search([], '点击“登录”并勾选同意协议')
  assert.equal(hits[0].file, 'src/shop/DemoPage.tsx')
  const surface = repo.bindings('src/shop/DemoPage.tsx').map(b => b.text).join('\n')
  assert.ok(surface.includes('/shop/demo'))
  assert.ok(surface.includes('同意协议'))
  assert.ok(surface.includes('登录'))
  const lazySurface = repo.bindings('src/shop/LazyPage.tsx').map(b => b.text).join('\n')
  assert.ok(lazySurface.includes('/shop/lazy'))
})

const outcome = { kind: 'appears', target: '', expected: 'Booked' }
const goals = { tasks: [{ trigger: 'clicking Reserve', outcome: 'see "Booked"' }], keywords: ['page', 'Reserve'], blocked: '' }
const oracle = { network: { policy: 'unspecified', quote: '' }, checks: [outcome], blocked: '' }
const bound = { path: '/book', steps: [{ op: 'click', target: 'Reserve', value: '' }], blocked: '' }
const intent = 'I want to see "Booked" after clicking Reserve'

test('intent is frozen before grounding, runs without redundant planner/explorer, and binder cannot rewrite checks', async t => {
  const replies = [goals, oracle, { ...bound, checks: [] }, bound]
  const calls = []
  const call = async (_, data) => { calls.push(data); return JSON.stringify(replies.shift()) }
  const plan = await generate({ intent, call, repo: fixture(t), record() {} })
  assert.deepEqual(calls[1], { outcome: 'see "Booked"', correction: undefined })
  assert.ok(!JSON.stringify(calls.slice(0, 2)).includes('page.tsx'))
  // Two-way barrier: actor must NOT receive the expected outcome (prevents preemptive bug-paralysis).
  assert.ok(!JSON.stringify(calls[2]).includes('Booked'))
  assert.ok(calls.at(-1).correction)
  assert.equal(calls.length, 4) // 2 oracle + 1 rejected bind + 1 valid bind
  assert.deepEqual(plan.cases[0].checks, [outcome])
  assert.equal(plan.cases[0].path, '/book')
  assert.deepEqual(plan.cases[0].citations, ['page.tsx:1', 'page.tsx:2'])
})

test('mixed quoted and semantic outcomes are allowed and garbage target on meaning is rejected', async t => {
  const mixedIntent = 'Fill "Phone" with 123 then clicking Reserve, "Phone" keeps 123 and shows an error hint'
  const repo = fixture(t, { 'page.tsx': 'const path="/book";\n<label>Phone</label><input id="p" /><button>Reserve</button>' })
  const replies = [
    { tasks: [{ trigger: 'Fill "Phone" with 123 then clicking Reserve', outcome: '"Phone" keeps 123 and shows an error hint' }], keywords: ['page', 'Phone'], blocked: '' },
    { network: { policy: 'unspecified', quote: '' }, checks: [
      { kind: 'value', target: 'Phone', expected: '123' },
      { kind: 'meaning', target: 'input', expected: 'shows an error hint' },
    ], blocked: '' },
    { network: { policy: 'unspecified', quote: '' }, checks: [
      { kind: 'value', target: 'Phone', expected: '123' },
      { kind: 'meaning', target: '', expected: 'shows an error hint' },
    ], blocked: '' },
    { path: '/book', steps: [{ op: 'fill', target: '#p', value: '123' }, { op: 'click', target: 'Reserve', value: '' }], blocked: '' },
  ]
  const call = async () => JSON.stringify(replies.shift())
  const plan = await generate({ intent: mixedIntent, call, repo, record() {} })
  assert.deepEqual(plan.cases[0].checks.map(c => c.kind), ['value', 'meaning'])
  assert.equal(plan.cases[0].checks[1].target, '')
})

test('demand-driven fallback read recovers when initial bindings miss non-control lines', async t => {
  const repo = fixture(t, {
    'page.tsx': '// header\nconst routePath = "/special"\nfunction ReserveBox() { return <div data-action="Reserve">Reserve</div> }',
  })
  const replies = [
    goals,
    oracle,
    { path: '', steps: [], blocked: 'cannot see route path in bindings' },
    { tool: 'read', file: 'page.tsx', line: 2, terms: [] },
    { path: '/special', steps: [{ op: 'click', target: 'Reserve', value: '' }], blocked: '' },
  ]
  const events = []
  const call = async () => JSON.stringify(replies.shift())
  const plan = await generate({ intent, call, repo, record: e => events.push(e) })
  assert.ok(events.includes('read'))
  assert.equal(plan.cases[0].path, '/special')
})

test('an agent cannot invent a control, skip grounding, or type extra values', async t => {
  for (const invalid of [
    { ...bound, citations: ['missing.tsx:8'] },
    { ...bound, steps: [{ op: 'click', target: '#invented', value: '' }] },
    { ...bound, steps: [{ op: 'fill', target: 'Reserve', value: 'unspecified' }] },
  ]) {
    const replies = [goals, oracle]
    const call = async () => JSON.stringify(replies.shift() ?? invalid)
    await assert.rejects(generate({ intent, call, repo: fixture(t), record() {} }), /No valid agent decision/)
  }
})

test('an ambiguous intent cannot produce an empty passing plan', async t => {
  const call = async () => JSON.stringify({ tasks: [], keywords: [], blocked: 'missing user goal' })
  await assert.rejects(generate({ intent, call, repo: fixture(t), record() {} }), /Needs clarification/)
})

test('exact #id citation rejects partial substring match against another id', async t => {
  const repo = fixture(t, {
    'page.tsx': 'const path="/book";\n<input id="pact-email" /><button>Reserve</button>',
  })
  const replies = [
    goals,
    oracle,
    { path: '/book', steps: [{ op: 'click', target: '#email', value: '' }], blocked: '' },
  ]
  const call = async () => JSON.stringify(replies.length > 1 ? replies.shift() : replies[0])
  await assert.rejects(generate({ intent, call, repo, record() {} }), /No valid agent decision/)
})

test('an existing label is insufficient and unexpected requests fail independently', async () => {
  assert.deepEqual(addedLines('Booked\nHere', 'Here\nBooked'), [])
  const state = { before: 'Booked', after: 'Booked', requests: ['POST /reserve'] }
  assert.equal((await evaluate(outcome, state)).status, 'FAIL')
  assert.equal((await evaluate({ kind: 'noRequest' }, state)).status, 'FAIL')
  assert.equal((await evaluate(outcome, { ...state, after: 'Booked\nBooked' })).status, 'PASS')
  await assert.rejects(evaluate({ kind: 'anything' }, state))
})

test('semantic checks cannot pass without new evidence or with fabricated quotes', async () => {
  const state = { before: 'Pick a time', after: 'Pick a time\nBooking confirmed', intent }
  const check = { kind: 'meaning', expected: 'Success' }
  assert.equal((await evaluate(check, state)).status, 'REVIEW')
  const judge = async () => JSON.stringify({ verdict: 'PASS', quote: 'missing' })
  await assert.rejects(evaluate(check, state, judge), /verbatim/)
  assert.equal((await evaluate(check, { ...state, after: state.before }, judge)).status, 'FAIL')
})

test('live pages require explicit entries; API requests never reach the network', async () => {
  const origin = 'https://test.invalid'
  assert.throws(() => makeSite({ origin }))
  const site = makeSite({ origin, entries: ['/book'] })
  const row = { started: true, errors: [], requests: [] }
  let handler
  await site.attach({ routeWebSocket() {}, route(_, fn) { handler = fn } }, row)
  let status
  await handler({ request: () => ({ method: () => 'POST', resourceType: () => 'fetch', url: () => origin + '/api/private?token=x' }),
    fulfill(r) { status = r.status } })
  assert.equal(status, 401)
  assert.deepEqual(row.requests, ['POST /api/private'])
  await handler({ request: () => ({ method: () => 'GET', resourceType: () => 'document', url: () => origin + '/other' }), abort() {} })
  assert.match(row.errors[0], /Blocked/)
})

test('the network prohibition needs evidence from the original outcome', async t => {
  const replies = [goals]
  const call = async () => JSON.stringify(replies.shift() ?? {
    ...oracle, network: { policy: 'none', quote: 'never request anything' },
  })
  await assert.rejects(generate({ intent, call, repo: fixture(t), record() {} }), /网络禁令/)
})

test('an unsupported model answer is blocked instead of using a fallback plan', async t => {
  const call = async () => 'not JSON'
  await assert.rejects(generate({ intent, call, repo: fixture(t), record() {} }), /No valid agent decision/)
})

test('oracle designer rejects contradictory request+noRequest, outer quotes on target, and dropped quoted literals', async t => {
  const repo = fixture(t)
  // 1) Contradictory request + network.policy=none without negation is rejected
  const g1 = { tasks: [{ trigger: 'clicking Reserve', outcome: 'send POST /api/book and see "Booked"' }], keywords: ['Reserve'], blocked: '' }
  const bad1 = {
    network: { policy: 'none', quote: 'send POST /api/book' },
    checks: [{ kind: 'request', target: '', expected: 'POST /api/book' }, { kind: 'appears', target: '', expected: 'Booked' }],
    blocked: '',
  }
  const seq1 = [g1, bad1, bad1, bad1]
  await assert.rejects(
    generate({ intent: 'clicking Reserve send POST /api/book and see "Booked"', call: async () => JSON.stringify(seq1.shift()), repo, record() {} }),
    /否定词|同时出现/
  )

  // 2) Dropping a quoted literal from outcome (downgrading "Booked" to vague meaning) is rejected
  const bad2 = {
    network: { policy: 'unspecified', quote: '' },
    checks: [{ kind: 'meaning', target: '', expected: 'Reservation succeeded' }],
    blocked: '',
  }
  const seq2 = [goals, bad2, bad2, bad2]
  await assert.rejects(
    generate({ intent: 'clicking Reserve see "Booked"', call: async () => JSON.stringify(seq2.shift()), repo, record() {} }),
    /精确覆盖/
  )

  // 3) Outer quotes on value/checked target are rejected
  const g3 = { tasks: [{ trigger: 'clicking Reserve', outcome: '“协议”保持勾选' }], keywords: ['Reserve'], blocked: '' }
  const bad3 = {
    network: { policy: 'unspecified', quote: '' },
    checks: [{ kind: 'checked', target: '“协议”', expected: 'true' }],
    blocked: '',
  }
  const seq3 = [g3, bad3, bad3, bad3]
  await assert.rejects(
    generate({ intent: 'clicking Reserve “协议”保持勾选', call: async () => JSON.stringify(seq3.shift()), repo, record() {} }),
    /外层引号/
  )
})
