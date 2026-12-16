import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { modelClient } from '../src/model.mjs'
import { repository } from '../src/source.mjs'
import { generate } from '../src/agent.mjs'
import { generateB0 } from './baseline-b0.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const { values: opts } = parseArgs({ options: Object.fromEntries(
  ['suite', 'repo', 'model', 'provider', 'endpoint', 'reasoning', 'out', 'save-plans', 'arm'].map(k => [k, { type: 'string' }])
) })

const suitePath = opts.suite || join(here, 'cases.json')
const cases = JSON.parse(readFileSync(suitePath, 'utf8'))

function withRepo(fn) {
  if (opts.repo) return fn(repository(opts.repo))
  const temp = mkdtempSync(join(tmpdir(), 'eval-mall-'))
  try {
    cpSync(join(here, 'fixture-mall'), temp, { recursive: true })
    const git = (...args) => execFileSync('git', ['-C', temp, ...args], { stdio: 'ignore' })
    git('init', '--quiet')
    git('add', '.')
    git('-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', 'commit', '-qm', 'fixture')
    return fn(repository(temp))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

function checkPlan(item, plan, calls) {
  const issues = []
  const c = plan.cases?.[0]
  if (!c) return ['No case generated']
  const { expect } = item
  if (expect.path && c.path !== expect.path) issues.push(`path=${c.path}, want ${expect.path}`)
  if (expect.maxSteps && c.steps.length > expect.maxSteps) issues.push(`steps=${c.steps.length} > ${expect.maxSteps}`)
  if (expect.stepOps) {
    const ops = c.steps.map(s => s.op)
    if (String(ops) !== String(expect.stepOps)) issues.push(`ops=${ops.join(',')}, want ${expect.stepOps.join(',')}`)
  }
  if (expect.checkKinds) {
    const kinds = new Set(c.checks.map(x => x.kind))
    for (const k of expect.checkKinds) {
      if (!kinds.has(k)) issues.push(`missing check kind=${k}`)
    }
  }
  for (const chk of c.checks) {
    if (!['value', 'checked'].includes(chk.kind) && chk.target) {
      issues.push(`non-empty target="${chk.target}" on ${chk.kind}`)
    }
  }
  if (expect.forbidTargets) {
    for (const s of c.steps) {
      if (expect.forbidTargets.includes(s.target)) issues.push(`forbidden target=${s.target}`)
    }
  }
  if (expect.maxCalls && calls > expect.maxCalls) issues.push(`calls=${calls} > ${expect.maxCalls}`)
  return issues
}

function buildScriptedContracts(suite) {
  if (suite.length < 8) return []
  return [
    {
      id: 'direct-bind-3-calls',
      intent: suite[0].intent,
      replies: [
        { tasks: [{ trigger: '我在商家注册页把手机号只填了 123 就点获取验证码', outcome: '页面提示我应该填 11 位的手机号，也别真的去请求后台' }], keywords: ['merchant', 'register'], blocked: '' },
        { network: { policy: 'none', quote: '别真的去请求后台' }, checks: [{ kind: 'meaning', target: '', expected: '提示应填写11位手机号' }], blocked: '' },
        { path: '/merchant/register', steps: [{ op: 'fill', target: '#reg-phone', value: '123' }, { op: 'click', target: '获取验证码', value: '' }], blocked: '' },
      ],
      verify: (plan, calls) => {
        if (calls !== 3) return `expected 3 LLM calls, got ${calls}`
        if (plan.cases[0].path !== '/merchant/register') return `wrong path ${plan.cases[0].path}`
        return null
      },
    },
    {
      id: 'mixed-quoted-and-meaning',
      intent: suite[2].intent,
      replies: [
        { tasks: [{ trigger: '在商家注册页把“手机号”填成 12345 后点“获取验证码”', outcome: '输入框“手机号”的值应保留为 12345，同时页面应给出手机号格式不对的提示' }], keywords: ['merchant', 'register'], blocked: '' },
        { network: { policy: 'unspecified', quote: '' }, checks: [
          { kind: 'value', target: '手机号', expected: '12345' },
          { kind: 'meaning', target: '', expected: '提示手机号格式不对' },
        ], blocked: '' },
        { path: '/merchant/register', steps: [{ op: 'fill', target: '#reg-phone', value: '12345' }, { op: 'click', target: '获取验证码', value: '' }], blocked: '' },
      ],
      verify: (plan, calls) => {
        const kinds = plan.cases[0].checks.map(c => c.kind).sort().join(',')
        if (kinds !== 'meaning,value') return `expected meaning,value got ${kinds}`
        if (calls > 3) return `calls=${calls} > 3`
        return null
      },
    },
    {
      id: 'reject-garbage-target-on-meaning',
      intent: suite[0].intent,
      replies: [
        { tasks: [{ trigger: '我在商家注册页把手机号只填了 123 就点获取验证码', outcome: '页面提示我应该填 11 位的手机号，也别真的去请求后台' }], keywords: ['merchant', 'register'], blocked: '' },
        { network: { policy: 'none', quote: '别真的去请求后台' }, checks: [{ kind: 'meaning', target: 'input', expected: '提示填写11位手机号' }], blocked: '' },
        { network: { policy: 'none', quote: '别真的去请求后台' }, checks: [{ kind: 'meaning', target: '', expected: '提示填写11位手机号' }], blocked: '' },
        { path: '/merchant/register', steps: [{ op: 'fill', target: '#reg-phone', value: '123' }, { op: 'click', target: '获取验证码', value: '' }], blocked: '' },
      ],
      verify: (plan) => plan.cases[0].checks[0].target === '' ? null : `garbage target survived: ${plan.cases[0].checks[0].target}`,
    },
    {
      id: 'reject-extra-input-in-multi-field-form',
      intent: suite[7].intent,
      expectError: /No valid agent decision|unspecified/i,
      replies: [
        { tasks: [{ trigger: '在商家商品编辑页只把“商品价格”填成 -10 就点“保存商品”', outcome: '页面应提示价格不能为负数，且不要向后台发送请求' }], keywords: ['merchant', 'product'], blocked: '' },
        { network: { policy: 'none', quote: '不要向后台发送请求' }, checks: [{ kind: 'meaning', target: '', expected: '提示价格不能为负数' }], blocked: '' },
        { path: '/merchant/products/edit', steps: [
          { op: 'fill', target: '#prod-name', value: '测试商品' },
          { op: 'fill', target: '#prod-price', value: '-10' },
          { op: 'click', target: '保存商品', value: '' },
        ], blocked: '' },
      ],
    },
  ]
}

async function runOffline(repo) {
  const scriptedContracts = buildScriptedContracts(cases)
  const retrieval = []
  for (const item of cases) {
    if (item.expect.status !== 'pass') continue
    const hits = repo.search([], item.intent)
    const top5 = hits.slice(0, 5)
    const rank = top5.findIndex(h => h.file === item.expect.file) + 1
    const surface = top5.flatMap(h => repo.bindings(h.file).map(b => b.text)).join('\n')
    const missing = (item.expect.requiredTokens || []).filter(tok => !surface.includes(tok))
    const ok = rank > 0 && missing.length === 0
    retrieval.push({ id: item.id, category: item.category, ok, rank, missing })
  }
  const rPass = retrieval.filter(r => r.ok).length
  console.log(`\n[Offline Retrieval & Grounding Eval] ${rPass}/${retrieval.length} passed`)
  for (const r of retrieval) {
    const detail = r.ok ? `rank=#${r.rank}` : `rank=#${r.rank || 'miss'} missing=[${r.missing.join(', ')}]`
    console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(36)} ${detail}`)
  }

  const contracts = []
  for (const probe of scriptedContracts) {
    const queue = [...probe.replies]
    let calls = 0
    const call = async () => { calls++; return JSON.stringify(queue.length > 1 ? queue.shift() : queue[0]) }
    let ok = false
    let detail = ''
    try {
      const plan = await generate({ intent: probe.intent, repo, call, record() {} })
      if (probe.expectError) {
        detail = 'expected rejection, got plan'
      } else {
        const err = probe.verify(plan, calls)
        ok = !err
        detail = err || `calls=${calls}`
      }
    } catch (e) {
      if (probe.expectError) {
        ok = probe.expectError.test(e.message)
        detail = ok ? `rejected (${calls} calls)` : `unexpected error: ${e.message}`
      } else {
        detail = `error (${calls} calls): ${e.message}`
      }
    }
    contracts.push({ id: probe.id, ok, calls, detail })
  }
  const cPass = contracts.filter(c => c.ok).length
  console.log(`\n[Offline Pipeline Contract & Budget Eval] ${cPass}/${contracts.length} passed`)
  for (const c of contracts) {
    console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.id.padEnd(36)} ${c.detail}`)
  }

  const summary = {
    mode: 'offline', suite: suitePath,
    retrieval: { passed: rPass, total: retrieval.length, results: retrieval },
    contracts: { passed: cPass, total: contracts.length, results: contracts },
  }
  if (opts.out) writeFileSync(opts.out, JSON.stringify(summary, null, 2) + '\n')
  if (rPass !== retrieval.length || cPass !== contracts.length) process.exitCode = 1
}

async function runLive(repo) {
  const baseCall = modelClient(opts)
  const saveDir = opts['save-plans']
  if (saveDir) mkdirSync(saveDir, { recursive: true })
  const results = []
  for (const item of cases) {
    let calls = 0
    let reads = 0
    const t0 = Date.now()
    const call = async (...args) => { calls++; return baseCall(...args) }
    const record = (event) => { if (event === 'read') reads++ }
    let ok = false
    let issues = []
    let plan = null
    let error = null
    try {
      const fn = opts.arm === 'b0' ? generateB0 : generate
      plan = await fn({ intent: item.intent, repo, call, record })
      if (saveDir) writeFileSync(join(saveDir, `${item.id}.json`), JSON.stringify(plan, null, 2) + '\n')
      if (item.expect.status === 'blocked') {
        issues.push('expected blocked, got plan')
      } else {
        issues = checkPlan(item, plan, calls)
        ok = issues.length === 0
      }
    } catch (e) {
      error = e.message
      if (item.expect.status === 'blocked') {
        const pat = new RegExp(item.expect.reasonPattern || '.', 'i')
        ok = pat.test(e.message)
        if (!ok) issues.push(`blocked reason "${e.message}" !~ /${item.expect.reasonPattern}/`)
      } else {
        issues.push(e.message)
      }
    }
    const ms = Date.now() - t0
    results.push({ id: item.id, category: item.category, ok, calls, reads, ms, issues, error })
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${item.id.padEnd(36)} calls=${calls} reads=${reads} ${ms}ms ${issues.join('; ')}`)
  }
  const passed = results.filter(r => r.ok).length
  const avgCalls = +(results.reduce((n, r) => n + r.calls, 0) / results.length).toFixed(2)
  const avgReads = +(results.reduce((n, r) => n + r.reads, 0) / results.length).toFixed(2)
  console.log(`\n[Live Model Eval] ${passed}/${results.length} passed | avg calls=${avgCalls} | avg reads=${avgReads}`)
  const summary = { mode: 'live', model: opts.model, suite: suitePath, total: results.length, passed, avgCalls, avgReads, results }
  if (opts.out) writeFileSync(opts.out, JSON.stringify(summary, null, 2) + '\n')
  if (passed !== results.length) process.exitCode = 1
}

await withRepo(repo => opts.model ? runLive(repo) : runOffline(repo))
