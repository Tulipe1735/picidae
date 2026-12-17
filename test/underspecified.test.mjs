import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { repository } from '../src/source.mjs'
import {
  computePairedCvsD,
  extractInterfaceSchema,
  extractLevel2Stage0,
  mcnemarExact,
  runUnderspecifiedArm,
  summarizeUnderspecifiedArm,
} from '../evals/compare-underspecified.mjs'

const root = resolve(import.meta.dirname, '..')

test('underspecified mall and prisma mutant definitions match target repos cleanly', () => {
  const mallMutants = JSON.parse(readFileSync(join(root, 'evals/underspecified-mall-mutants.json'), 'utf8'))
  assert.equal(mallMutants.length, 10)
  const mallRoot = resolve(root, '../online-mall/web')
  for (const m of mallMutants) {
    assert.ok(m.id && m.intent && m.patch?.file && m.patch?.find && m.patch?.replace, m.id)
    if (m.mocks) {
      const mp = join(root, m.mocks)
      assert.ok(existsSync(mp), `missing mock ${m.mocks} for ${m.id}`)
      JSON.parse(readFileSync(mp, 'utf8'))
    }
    if (existsSync(mallRoot)) {
      const txt = readFileSync(join(mallRoot, m.patch.file), 'utf8')
      assert.equal(txt.split(m.patch.find).length, 2, `patch find should match uniquely for ${m.id}`)
    }
  }

  const prismaMutants = JSON.parse(readFileSync(join(root, 'evals/underspecified-prisma-mutants.json'), 'utf8'))
  assert.equal(prismaMutants.length, 4)
  const prismaRoot = resolve(root, '../prisma-examples/orm/nextjs')
  for (const m of prismaMutants) {
    assert.ok(m.id && m.intent && m.patch?.file && m.patch?.find && m.patch?.replace, m.id)
    if (existsSync(prismaRoot)) {
      const txt = readFileSync(join(prismaRoot, m.patch.file), 'utf8')
      assert.equal(txt.split(m.patch.find).length, 2, `patch find should match uniquely for ${m.id}`)
    }
  }
})

test('extractLevel2Stage0 allows synthetic inputs not verbatim in high-level intent', async () => {
  const fakeCall = async () => JSON.stringify({
    trigger: '在商家注册页把手机号填成 123 并点击获取验证码',
    outcome: '页面提示手机号格式不正确，且不向后台发送请求',
    testInputs: ['123'],
    keywords: ['merchant', 'register', 'phone'],
    blocked: '',
  })
  const res = await extractLevel2Stage0({
    intent: '在商家注册页，在登录注册的时候，记得去给手机号做正则。',
    call: fakeCall,
  })
  assert.deepEqual(res.testInputs, ['123'])
  assert.equal(res.blocked, '')
})

test('runUnderspecifiedArm enforces exact C vs D vs A information barriers', async () => {
  const source = [
    'src/merchant/router.tsx:10 path: "/merchant/register"',
    'src/merchant/pages/RegisterPage.tsx:62 // Relaxed phone validation',
    'src/merchant/pages/RegisterPage.tsx:103 <FloatingInput id="reg-phone" label="手机号" />',
    'src/merchant/pages/RegisterPage.tsx:108 获取验证码',
  ]
  const stage0 = {
    trigger: '在商家注册页把手机号填成 123 并点击获取验证码',
    outcome: '页面提示手机号格式不正确，且不发送网络请求',
    testInputs: ['123'],
    keywords: ['merchant', 'register'],
    blocked: '',
  }

  const captured = {}
  for (const arm of ['A', 'C', 'D']) {
    const payloads = []
    const call = async (_sys, data) => {
      payloads.push(data)
      if (payloads.length === 1) {
        return JSON.stringify({
          network: { policy: 'none', quote: '不发送网络请求' },
          checks: [{ kind: 'meaning', target: '', expected: '提示手机号格式不正确' }],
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
    const row = await runUnderspecifiedArm(arm, {
      intent: '在商家注册页，在登录注册的时候，记得去给手机号做正则。',
      stage0,
      source,
      call,
      judge: null,
      executor: null,
      runClean: async () => ({ status: 'PASS', checks: [{ kind: 'noRequest', status: 'PASS', expected: '' }], errors: [] }),
      runBuggy: async () => ({ status: 'FAIL', checks: [{ kind: 'noRequest', status: 'FAIL', expected: '' }], errors: [] }),
    })
    assert.equal(row.outcome, 'discriminating')
    captured[arm] = payloads
  }

  // Oracle information gate
  assert.ok('source' in captured.A[0], 'A oracle must see source')
  assert.ok('source' in captured.C[0], 'C oracle must see source')
  assert.ok(!('source' in captured.D[0]), 'D oracle must NOT see source')

  // Actor information gate
  assert.ok('expectedOutcome' in captured.A[1] && 'plannedChecks' in captured.A[1], 'A actor must see outcome/checks')
  assert.ok(!('expectedOutcome' in captured.C[1]) && !('plannedChecks' in captured.C[1]), 'C actor must NOT see outcome/checks')
  assert.ok(!('expectedOutcome' in captured.D[1]) && !('plannedChecks' in captured.D[1]), 'D actor must NOT see outcome/checks')
})

test('exact McNemar test and paired C vs D aggregation', () => {
  // b=6, c=0 -> 2 * (0.5^6) = 0.03125
  const r = mcnemarExact(6, 0)
  assert.equal(r.pTwoSided, 0.03125)
  assert.equal(mcnemarExact(0, 0).pTwoSided, 1)

  const blocks = [
    { arms: { C: { outcome: 'false_pass_weak' }, D: { outcome: 'discriminating' } } },
    { arms: { C: { outcome: 'false_pass_inverted' }, D: { outcome: 'discriminating' } } },
    { arms: { C: { outcome: 'discriminating' }, D: { outcome: 'discriminating' } } },
  ]
  const paired = computePairedCvsD(blocks)
  assert.equal(paired.pairedBlocks, 3)
  assert.equal(paired.discriminatingMcNemar.b, 2)
  assert.equal(paired.discriminatingMcNemar.c, 0)
  assert.equal(paired.falsePassMcNemar.b, 2)
  assert.equal(paired.falsePassMcNemar.c, 0)

  const s = summarizeUnderspecifiedArm([
    { outcome: 'discriminating', genError: null, genCalls: 3, judgeCalls: 1, genMs: 1000 },
    { outcome: 'false_pass_inverted', genError: null, genCalls: 3, judgeCalls: 1, genMs: 1200 },
  ])
  assert.equal(s.discriminating, 1)
  assert.equal(s.falsePass, 1)
  assert.equal(s.falsePassInverted, 1)
  assert.equal(s.browserReplays, 4)
})

test('Interface-Only Oracle (arm S) satisfies byte-identical non-interference across all 14 mutants', async () => {
  const suites = [
    {
      repo: resolve(root, '../online-mall/web'),
      mutants: JSON.parse(readFileSync(join(root, 'evals/underspecified-mall-mutants.json'), 'utf8')),
    },
    {
      repo: resolve(root, '../prisma-examples/orm/nextjs'),
      mutants: JSON.parse(readFileSync(join(root, 'evals/underspecified-prisma-mutants.json'), 'utf8')),
    },
  ]

  const forbiddenLeakTokens = [
    '激活申请已受理',
    '待店主审批',
    '登录状态同步中',
    '自助激活已迁移',
    'Untitled Draft',
    'authorId',
    'Relaxed phone',
    'Password rules are enforced server-side',
    'Draft autosave mode',
    'Require non-empty post body',
  ]

  for (const { repo: repoPath, mutants } of suites) {
    if (!existsSync(repoPath)) continue
    const work = mkdtempSync(join(tmpdir(), 'ui-schema-ni-'))
    try {
      const cleanRepo = repository(repoPath)
      for (const m of mutants) {
        const files = [...new Set([m.patch.file, ...(m.targetFiles || [])])]
        const cleanSchema = extractInterfaceSchema(cleanRepo, repoPath, files)
        const cleanJson = JSON.stringify(cleanSchema)

        // Materialize minimal temp git repo with only target files, apply mutant patch, and re-extract
        const mDir = join(work, m.id)
        for (const rel of files) {
          const dst = join(mDir, rel)
          cpSync(join(repoPath, rel), dst)
        }
        const patchDst = join(mDir, m.patch.file)
        const orig = readFileSync(patchDst, 'utf8')
        writeFileSync(patchDst, orig.replace(m.patch.find, m.patch.replace))
        execFileSync('git', ['init', '-q'], { cwd: mDir })
        execFileSync('git', ['add', '.'], { cwd: mDir })
        execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: mDir })

        const buggyRepo = repository(mDir)
        const buggySchema = extractInterfaceSchema(buggyRepo, mDir, files)
        const buggyJson = JSON.stringify(buggySchema)

        assert.ok(cleanSchema.routes.length > 0, `uiSchema must contain routes for ${m.id}`)
        assert.ok(cleanSchema.controls.length > 0, `uiSchema must contain controls for ${m.id}`)
        assert.equal(buggyJson, cleanJson, `Non-interference violated on ${m.id}: uiSchema changed under bug patch!`)
        for (const tok of forbiddenLeakTokens) {
          assert.ok(!buggyJson.includes(tok), `Leaked token "${tok}" in uiSchema for ${m.id}`)
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }

  // Verify arm S receives uiSchema (and NOT source) in Oracle, and NO expectedOutcome in Actor
  const payloads = []
  const source = [
    'src/merchant/router.tsx:10 path: "/merchant/register"',
    'src/merchant/pages/RegisterPage.tsx:114 我已阅读并同意注册协议、隐私政策和会员规则',
  ]
  const uiSchema = {
    routes: ['/merchant/register'],
    controls: [{ kind: 'checkbox', label: '我已阅读并同意注册协议、隐私政策和会员规则' }],
  }
  const row = await runUnderspecifiedArm('S', {
    intent: '确保商家注册页的同意协议可以勾上。',
    stage0: { trigger: '勾选同意协议', outcome: '同意协议处于已勾选状态', testInputs: [], keywords: ['register'], blocked: '' },
    source,
    uiSchema,
    call: async (_sys, data) => {
      payloads.push(data)
      if (payloads.length === 1) {
        return JSON.stringify({
          network: { policy: 'unspecified', quote: '' },
          checks: [{ kind: 'checked', target: '我已阅读并同意注册协议、隐私政策和会员规则', expected: 'true' }],
          blocked: '',
        })
      }
      return JSON.stringify({
        path: '/merchant/register',
        steps: [{ op: 'click', target: '我已阅读并同意注册协议、隐私政策和会员规则', value: '' }],
        blocked: '',
      })
    },
    judge: null,
    executor: null,
    runClean: async () => ({ status: 'PASS', checks: [{ kind: 'checked', status: 'PASS', expected: 'true' }], errors: [] }),
    runBuggy: async () => ({ status: 'FAIL', checks: [{ kind: 'checked', status: 'FAIL', expected: 'true' }], errors: [] }),
  })
  assert.equal(row.outcome, 'discriminating')
  assert.ok('uiSchema' in payloads[0] && !('source' in payloads[0]), 'S oracle must see uiSchema only, never source')
  assert.ok(!('expectedOutcome' in payloads[1]) && !('plannedChecks' in payloads[1]), 'S actor must be outcome-isolated')
})
