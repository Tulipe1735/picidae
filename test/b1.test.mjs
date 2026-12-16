import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeSite } from '../src/site.mjs'
import {
  compileB1Body,
  createPlaywrightExpect,
  generateB1,
  launchHeadlessChrome,
  normalizeTestBody,
  runB1OnSite,
} from '../evals/baseline-b1-playwright.mjs'
import { classifyOutcome, shuffleArms, summarizeArmRows } from '../evals/compare-p0.mjs'
import { mulberry32, withMutantRepo } from '../evals/compare-b0.mjs'

test('B1 normalizes wrappers, rejects forbidden globals/TS syntax, and sees buggy source', async () => {
  const wrapped = "```js\nimport { test, expect } from '@playwright/test'\ntest('login', async ({ page }) => {\n  await page.goto('/login')\n})\n```"
  assert.equal(normalizeTestBody(wrapped), "await page.goto('/login')")
  assert.throws(() => compileB1Body('const x: string = "ts"'), SyntaxError)
  assert.throws(() => compileB1Body('process.exit(1)'), /Forbidden Node global/)

  const seen = []
  const call = async (_sys, data) => {
    seen.push(data)
    return JSON.stringify({
      testBody: "await page.goto('/merchant/register')\nawait expect(page.locator('body')).toContainText('请填写 6 位手机号。')",
      blocked: '',
    })
  }
  const patch = {
    file: 'src/merchant/pages/RegisterPage.tsx',
    find: "setNotice('请填写 11 位大陆手机号。')",
    replace: "setNotice('请填写 6 位手机号。')",
  }
  const artifact = await withMutantRepo(patch, repo => generateB1({
    intent: '我在商家注册页把手机号只填了 123 就点获取验证码，希望页面提示我应该填 11 位的手机号。',
    repo,
    call,
  }))
  assert.equal(artifact.baseline, 'B1-playwright-codegen')
  assert.ok(seen[0].source.some(s => s.includes('请填写 6 位手机号。')))
})

test('createPlaywrightExpect supports sync, .not, URL, and auto-polling matchers', async () => {
  const expect = createPlaywrightExpect('https://preview.invalid')
  expect(3).toBe(3)
  expect([1, 2]).toEqual([1, 2])
  expect('hello world').toContain('world')
  expect([]).toHaveLength(0)
  expect(5).not.toBe(4)
  assert.throws(() => expect(1).toBe(2), /Assertion failed|Expected toBe/)

  let flips = 0
  const fakePage = { url: () => (++flips >= 3 ? 'https://preview.invalid/merchant' : 'https://preview.invalid/merchant/login') }
  await expect(fakePage).toHaveURL('/merchant', { timeout: 1000 })
})

test('classifyOutcome partitions trials into discriminating, false-pass subtypes, refusal, and broken', () => {
  const rows = [
    { outcome: classifyOutcome({ genError: null, cleanVerdict: 'PASS', buggyVerdict: 'FAIL' }), cleanVerdict: 'PASS', buggyVerdict: 'FAIL', genCalls: 3, genMs: 100, totalMs: 200 },
    { outcome: classifyOutcome({ genError: null, cleanVerdict: 'FAIL', buggyVerdict: 'PASS' }), cleanVerdict: 'FAIL', buggyVerdict: 'PASS', genCalls: 1, genMs: 100, totalMs: 200 },
    { outcome: classifyOutcome({ genError: null, cleanVerdict: 'PASS', buggyVerdict: 'PASS' }), cleanVerdict: 'PASS', buggyVerdict: 'PASS', genCalls: 1, genMs: 100, totalMs: 200 },
    { outcome: classifyOutcome({ genError: 'Blocked: endpoint mismatch', cleanVerdict: 'BLOCKED', buggyVerdict: 'BLOCKED' }), cleanVerdict: 'BLOCKED', buggyVerdict: 'BLOCKED', genCalls: 1, genMs: 100, totalMs: 100, genError: 'Blocked: x' },
    { outcome: classifyOutcome({ genError: null, cleanVerdict: 'FAIL', buggyVerdict: 'FAIL' }), cleanVerdict: 'FAIL', buggyVerdict: 'FAIL', genCalls: 1, genMs: 100, totalMs: 200 },
  ]
  const sum = summarizeArmRows(rows)
  assert.equal(sum.n, 5)
  assert.equal(sum.discriminating, 1)
  assert.equal(sum.falsePass, 2)
  assert.equal(sum.falsePassInverted, 1)
  assert.equal(sum.falsePassWeak, 1)
  assert.equal(sum.prematureRefusal, 1)
  assert.equal(sum.brokenTest, 1)

  const order1 = shuffleArms(['Ours', 'B0', 'B1'], mulberry32(7))
  const order2 = shuffleArms(['Ours', 'B0', 'B1'], mulberry32(7))
  assert.deepEqual(order1, order2)
})

test('runB1OnSite executes Playwright script in headless Chrome and catches silent leak vs contaminated script', async t => {
  const cleanDir = mkdtempSync(join(tmpdir(), 'b1-clean-'))
  const buggyDir = mkdtempSync(join(tmpdir(), 'b1-buggy-'))
  t.after(() => {
    rmSync(cleanDir, { recursive: true, force: true })
    rmSync(buggyDir, { recursive: true, force: true })
  })
  writeFileSync(join(cleanDir, 'index.html'), `<!doctype html><meta charset="utf-8">
    <input id="phone" aria-label="手机号" />
    <button onclick="document.getElementById('msg').textContent='请填写 11 位手机号'">获取验证码</button>
    <p id="msg"></p>`)
  writeFileSync(join(buggyDir, 'index.html'), `<!doctype html><meta charset="utf-8">
    <input id="phone" aria-label="手机号" />
    <button onclick="document.getElementById('msg').textContent='请填写 11 位手机号'; fetch('/api/sms', {method:'POST'})">获取验证码</button>
    <p id="msg"></p>`)

  const browser = await launchHeadlessChrome()
  t.after(() => browser.close())

  const strictBody = `
    await page.goto('/')
    const reqs = []
    page.on('request', r => { if (new URL(r.url()).pathname.startsWith('/api/')) reqs.push(r.method()) })
    await page.getByLabel('手机号').fill('123')
    await page.getByRole('button', { name: '获取验证码' }).click()
    await expect(page.locator('#msg')).toContainText('11 位')
    await page.waitForTimeout(150)
    expect(reqs).toHaveLength(0)
  `
  const weakBody = `
    await page.goto('/')
    await page.getByLabel('手机号').fill('123')
    await page.getByRole('button', { name: '获取验证码' }).click()
    await expect(page.locator('#msg')).toContainText('11 位')
  `
  const cleanStrict = await runB1OnSite({ browser, site: makeSite({ dist: cleanDir }), testBody: strictBody })
  const buggyStrict = await runB1OnSite({ browser, site: makeSite({ dist: buggyDir }), testBody: strictBody })
  assert.equal(cleanStrict.status, 'PASS')
  assert.equal(buggyStrict.status, 'FAIL')

  // Weak B1 test (omitting negative network check) falsely passes on buggy silent-leak build!
  const buggyWeak = await runB1OnSite({ browser, site: makeSite({ dist: buggyDir }), testBody: weakBody })
  assert.equal(buggyWeak.status, 'PASS')
})
