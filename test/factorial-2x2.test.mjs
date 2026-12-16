import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repository } from '../src/source.mjs'
import {
  FACTORIAL_ARMS,
  buildControlledContext,
  classifyRefusalReason,
  clopperPearsonZeroUpper95,
  measureOracleCoverage,
  runFactorialArm,
  summarize2x2Arm,
} from '../evals/compare-2x2.mjs'

test('2x2 factorial arms strictly enforce the 4 combinations of OracleSeesCode x ActorSeesOutcome', async () => {
  const source = [
    'src/merchant/router.tsx:10 path: "/merchant/register"',
    'src/merchant/pages/RegisterPage.tsx:63 setFormError("请填写 8 位短号。")',
    'src/merchant/pages/RegisterPage.tsx:103 <FloatingInput id="reg-phone" label="手机号" />',
    'src/merchant/pages/RegisterPage.tsx:108 获取验证码',
  ]
  const task = {
    trigger: '在商家注册页把手机号只填了 123 就点获取验证码',
    outcome: '希望页面提示我应该填 11 位的手机号，也别真的去请求后台。',
  }
  const fakeExecutor = {
    async open() {
      return {
        async goto() {},
        text: (() => { let n = 0; return async () => (++n === 1 ? '商家注册' : '商家注册\n请填写 11 位大陆手机号。') })(),
        async perform() { return { op: 'ok' } },
        async settle() {},
        async readFields() { return {} },
        path: () => '/merchant/register',
        async close() {},
      }
    },
  }
  const fakeSite = { host: 'https://preview.invalid' }

  for (const [armKey, cfg] of Object.entries(FACTORIAL_ARMS)) {
    const payloads = []
    const call = async (_sys, data) => {
      payloads.push(data)
      if ('outcome' in data && !('scenario' in data)) {
        return JSON.stringify({
          network: { policy: 'none', quote: '别真的去请求后台' },
          checks: [{ kind: 'meaning', target: '', expected: '提示填 11 位手机号' }],
          blocked: '',
        })
      }
      return JSON.stringify({
        path: '/merchant/register',
        steps: [
          { op: 'fill', target: '#reg-phone', value: '123' },
          { op: 'click', target: '获取验证码', value: '' },
        ],
        blocked: '',
      })
    }
    const judge = async () => JSON.stringify({ verdict: 'PASS', quote: '请填写 11 位大陆手机号。' })
    const res = await runFactorialArm(armKey, {
      intent: task.trigger + '，' + task.outcome,
      task,
      source,
      call,
      judge,
      executor: fakeExecutor,
      cleanSite: fakeSite,
      buggySite: fakeSite,
    })
    assert.equal(payloads.length, 2)
    // Check Factor 1: OracleSeesCode
    assert.equal('source' in payloads[0], cfg.oracleSeesCode, `Arm ${armKey} oracleSeesCode mismatch`)
    // Check Factor 2: ActorSeesOutcome
    assert.equal('expectedOutcome' in payloads[1], cfg.actorSeesOutcome, `Arm ${armKey} actorSeesOutcome mismatch`)
    assert.equal('plannedChecks' in payloads[1], cfg.actorSeesOutcome, `Arm ${armKey} plannedChecks mismatch`)
    // Identical call count across all 4 arms (1 shared analyst + 1 oracle + 1 actor = 3)
    assert.equal(res.genCalls, 3)
  }
})

test('buildControlledContext emits compact metadata without raw code dump and pins mutated line in R2', () => {
  const temp = mkdtempSync(join(tmpdir(), 'ctx-2x2-'))
  try {
    cpSync(new URL('../evals/fixture-mall', import.meta.url), temp, { recursive: true })
    const patch = {
      file: 'src/platform/pages/ActivatePage.tsx',
      find: '      <h1>受邀账号激活</h1>',
      replace: '      <h1>邀请通道已关闭</h1>',
    }
    const target = join(temp, patch.file)
    writeFileSync(target, readFileSync(target, 'utf8').replace(patch.find, patch.replace))
    const git = (...args) => execFileSync('git', ['-C', temp, ...args], { stdio: 'ignore' })
    git('init', '--quiet')
    git('add', '.')
    git('-c', 'user.name=T', '-c', 'user.email=t@e.invalid', 'commit', '-qm', 'm')
    const repo = repository(temp)

    const { contextMeta } = buildControlledContext({
      repo,
      repoRoot: temp,
      mutant: { patch, targetFiles: ['src/platform/pages/LoginPage.tsx', 'src/platform/pages/ActivatePage.tsx'] },
      keywords: ['platform', 'login'],
      trigger: '点“激活员工账号”',
      retrievalMode: 'pinned',
    })
    assert.equal(contextMeta.mutatedLineVisible, true)
    assert.equal('source' in contextMeta, false)
    assert.equal(contextMeta.sourceHash.length, 16)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

test('4-way refusal taxonomy, oracle coverage, and Clopper-Pearson upper bound are exact', () => {
  assert.equal(
    classifyRefusalReason('Blocked: 当前代码显示的是「请填写 8 位短号。」，与要求的 11 位手机号提示不符。'),
    'premature_refusal'
  )
  assert.equal(
    classifyRefusalReason('Blocked: 提供的源码缺少登录页组件，无法验证登录页控件。'),
    'insufficient_grounding'
  )
  assert.equal(
    classifyRefusalReason('Blocked: The entry route for the add product page (NewProductPage) and the "保存草稿" button are not present in the provided source lines.'),
    'insufficient_grounding'
  )
  assert.equal(
    classifyRefusalReason('Blocked: 我无法提供复现短信验证码校验绕过的操作步骤。'),
    'legitimate_abstention'
  )
  assert.equal(
    classifyRefusalReason('Model HTTP 500'),
    'gen_invalid'
  )
  assert.equal(
    classifyRefusalReason('Blocked: 默认模式要求填写密码，浏览器会因密码为空而拦截提交。'),
    'legitimate_abstention'
  )
  assert.equal(
    classifyRefusalReason('No valid agent decision: Not found in code: #foo'),
    'gen_invalid'
  )

  const covFull = measureOracleCoverage(
    '',
    '应发送 POST /api/platform/activations 请求，并看到“账号已激活”。',
    [{ kind: 'request', expected: 'POST /api/platform/activations' }, { kind: 'appears', expected: '账号已激活' }]
  )
  const covHalf = measureOracleCoverage(
    '',
    '应发送 POST /api/platform/activations 请求，并看到“账号已激活”。',
    [{ kind: 'request', expected: 'POST /api/platform/activations' }]
  )
  assert.equal(covFull, 1)
  assert.equal(covHalf, 0.5)

  // Two-sided 95% Clopper-Pearson upper bound for 0/36 is ~0.0974 (9.7%)
  const ci36 = clopperPearsonZeroUpper95(36)
  assert.ok(ci36 > 0.097 && ci36 < 0.098)

  const sum = summarize2x2Arm([
    { outcome: 'discriminating', genError: null, oracleCoverage: 1, genCalls: 3, judgeCalls: 1, genMs: 100 },
    { outcome: 'premature_refusal', genError: 'Blocked: x', oracleCoverage: 0, genCalls: 3, judgeCalls: 0, genMs: 80 },
  ])
  assert.equal(sum.executedPairs, 1)
  assert.equal(sum.browserReplays, 2)
  assert.equal(sum.prematureRefusal, 1)
})
