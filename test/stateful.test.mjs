import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeSite } from '../src/site.mjs'
import { evaluate } from '../src/oracle.mjs'
import { analyzeImpact } from '../src/impact.mjs'

test('declarative --mocks supports stateful once sequences, body matching, and fail-closed fallback', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'mock-site-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'index.html'), '<h1>Demo</h1>')
  const mocksFile = join(dir, 'mocks.json')
  writeFileSync(mocksFile, JSON.stringify([
    { method: 'GET', path: '/api/items', once: true, status: 200, json: { items: [] } },
    { method: 'POST', path: '/api/items', match: { bodyIncludes: 'Mouse' }, status: 201, json: { id: 1 } },
    { method: 'POST', path: '/api/items', status: 422, json: { error: 'invalid' } },
    { method: 'GET', path: '/api/items', status: 200, json: { items: [{ id: 1, name: 'Mouse' }] } },
    { method: 'GET', path: '/api/items/*', status: 200, json: { detail: true } },
  ]))

  // --mocks must be rejected in live --origin mode.
  assert.throws(() => makeSite({ origin: 'https://test.invalid', entries: ['/'], mocks: mocksFile }), /only allowed with --dist/)

  const site = makeSite({ dist: dir, mocks: mocksFile })
  assert.ok(site.mocksHash && site.mocksHash.length === 64)

  const row = { started: true, startup: [], requests: [], errors: [] }
  let handler
  await site.attach({ routeWebSocket() {}, route(_, fn) { handler = fn } }, row)

  async function callApi(method, path, postData = '') {
    let reply
    await handler({
      request: () => ({
        method: () => method,
        resourceType: () => 'fetch',
        url: () => site.host + path,
        postData: () => postData,
      }),
      fulfill(r) { reply = r },
      abort() { reply = { aborted: true } },
    })
    return reply
  }

  // First GET hits `once: true` empty list
  assert.deepEqual(await callApi('GET', '/api/items'), { status: 200, headers: undefined, json: { items: [] } })
  // POST with matching body returns 201
  assert.deepEqual(await callApi('POST', '/api/items', '{"name":"Mouse"}'), { status: 201, headers: undefined, json: { id: 1 } })
  // POST with non-matching body falls through to 422 rule
  assert.deepEqual(await callApi('POST', '/api/items', '{"name":"Other"}'), { status: 422, headers: undefined, json: { error: 'invalid' } })
  // Second GET hits updated stateful list
  assert.deepEqual(await callApi('GET', '/api/items'), { status: 200, headers: undefined, json: { items: [{ id: 1, name: 'Mouse' }] } })
  // Wildcard path match works
  assert.deepEqual(await callApi('GET', '/api/items/42'), { status: 200, headers: undefined, json: { detail: true } })
  // Unmatched API path still fails closed to synthetic 401 Offline
  assert.deepEqual(await callApi('DELETE', '/api/secret'), { status: 401, json: { message: 'Offline' } })
  // All API calls were audited in row.requests
  assert.deepEqual(row.requests, [
    'GET /api/items',
    'POST /api/items',
    'POST /api/items',
    'GET /api/items',
    'GET /api/items/42',
    'DELETE /api/secret',
  ])

  // Opening a second session resets `once: true` rules cleanly (e.g. second viewport).
  const row2 = { started: true, startup: [], requests: [], errors: [] }
  await site.attach({ routeWebSocket() {}, route(_, fn) { handler = fn } }, row2)
  assert.deepEqual(await callApi('GET', '/api/items'), { status: 200, headers: undefined, json: { items: [] } })

  // Object-form mocks with `storage.session` registers context.addInitScript cleanly.
  const storageMocks = join(dir, 'storage-mocks.json')
  writeFileSync(storageMocks, JSON.stringify({
    storage: { session: { 'online-mall:merchant:current-shop': { actorId: 'a1', shopId: 's1' } } },
    routes: [{ method: 'POST', path: '/auth/token/refresh', status: 200, json: { token: 't1' } }],
  }))
  const site2 = makeSite({ dist: dir, mocks: storageMocks })
  let initArg = null
  await site2.attach({
    addInitScript(_fn, arg) { initArg = arg },
    routeWebSocket() {},
    route() {},
  }, { started: true, startup: [], requests: [], errors: [] })
  assert.deepEqual(initArg.session['online-mall:merchant:current-shop'], { actorId: 'a1', shopId: 's1' })
})

test('request oracle allows SPA follow-up refetches while still catching missing or duplicate submits', async () => {
  const check = { kind: 'request', target: '', expected: 'POST /api/platform/login' }
  const base = { before: '', after: '', path: '/platform/dashboard', fields: {}, intent: '' }
  // Expected POST sent once + follow-up GET dashboard refetch -> PASS
  assert.equal((await evaluate(check, { ...base, requests: ['POST /api/platform/login', 'GET /api/platform/me'] })).status, 'PASS')
  // Wrong endpoint -> FAIL
  assert.equal((await evaluate(check, { ...base, requests: ['POST /api/v1/legacy-login'] })).status, 'FAIL')
  // Double-submit bug (sent twice!) -> FAIL
  assert.equal((await evaluate(check, { ...base, requests: ['POST /api/platform/login', 'POST /api/platform/login'] })).status, 'FAIL')
  // Missing request -> FAIL
  assert.equal((await evaluate(check, { ...base, requests: [] })).status, 'FAIL')
})

test('impact analyzer reconciles citations, diff-affected plans, broken refs, and uncovered pages', t => {
  const dir = mkdtempSync(join(tmpdir(), 'impact-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const repoDir = join(dir, 'repo')
  const plansDir = join(dir, 'plans')
  cpSync(new URL('../evals/fixture-mall', import.meta.url), repoDir, { recursive: true })
  mkdirSync(plansDir)

  const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { stdio: 'ignore' })
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init')

  writeFileSync(join(plansDir, 'register.json'), JSON.stringify({
    version: 1,
    intent: 'register short phone',
    cases: [{
      citations: ['src/merchant/router.tsx:7', 'src/merchant/pages/RegisterPage.tsx:20'],
    }],
  }))
  writeFileSync(join(plansDir, 'stale.json'), JSON.stringify({
    version: 1,
    intent: 'deleted page',
    cases: [{
      citations: ['src/merchant/pages/DeletedPage.tsx:12', 'src/platform/pages/LoginPage.tsx:999'],
    }],
  }))

  const report = analyzeImpact({
    repoDir,
    plansDir,
    files: 'src/merchant/pages/RegisterPage.tsx',
  })

  assert.equal(report.totalPlans, 2)
  assert.deepEqual(report.affectedPlans, [{
    plan: 'register.json',
    touched: ['src/merchant/pages/RegisterPage.tsx'],
  }])
  assert.equal(report.brokenCitations.length, 2)
  assert.ok(report.brokenCitations.some(b => b.reason === 'file_missing'))
  assert.ok(report.brokenCitations.some(b => b.reason.startsWith('line_out_of_range')))
  // Uncovered pages should include ProductEditPage, ActivatePage, etc., and exclude RegisterPage
  assert.ok(report.uncoveredPages.includes('src/merchant/pages/ProductEditPage.tsx'))
  assert.ok(!report.uncoveredPages.includes('src/merchant/pages/RegisterPage.tsx'))
})
