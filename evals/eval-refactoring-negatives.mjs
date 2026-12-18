import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { generate } from '../src/agent.ts'
import { createPlaywrightExecutor } from '../src/executor.ts'
import { checksChecksum, healPlan } from '../src/heal.ts'
import { modelClient } from '../src/model.ts'
import { evaluate } from '../src/oracle.ts'
import { makeSite } from '../src/site.ts'
import { repository } from '../src/source.ts'
import { generateB1, launchHeadlessChrome, runB1OnSite } from './baseline-b1-playwright.mjs'
import { mcnemarExact } from './compare-underspecified.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(here, '..')

export function resolveMallRepo(cliRepo) {
  if (cliRepo) return resolve(projectRoot, cliRepo)
  const sibling = resolve(projectRoot, '../online-mall/web')
  if (existsSync(sibling)) return sibling
  const canonical = '/home/tulipe/projects/online-mall/web'
  if (existsSync(canonical)) return canonical
  throw Error(`Cannot locate online-mall/web (tried ${sibling} and ${canonical}); pass --repo DIR`)
}

export function applyPatchList(rootDir, patches) {
  for (const patch of patches || []) {
    const target = join(rootDir, patch.file)
    const original = readFileSync(target, 'utf8')
    if (!original.includes(patch.find)) {
      throw Error(`Patch mismatch in ${patch.file}: could not find ${JSON.stringify(patch.find.slice(0, 80))}`)
    }
    const updated = patch.all
      ? original.replaceAll(patch.find, patch.replace)
      : original.replace(patch.find, patch.replace)
    writeFileSync(target, updated)
  }
}

export function buildMallSnapshotMulti(webRepoDir, patches = null, label = 'clean') {
  const root = resolve(projectRoot, webRepoDir)
  const temp = mkdtempSync(join(tmpdir(), `p04-mall-${label}-`))
  execFileSync('bash', ['-c', 'git -C "$1" archive HEAD | tar -x -C "$2"', '--', root, temp])
  if (patches && patches.length) {
    try {
      applyPatchList(temp, patches)
    } catch (e) {
      rmSync(temp, { recursive: true, force: true })
      throw e
    }
  }
  const git = (...args) => execFileSync('git', ['-C', temp, ...args], { stdio: 'ignore' })
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', 'commit', '-qm', label)
  const nm = join(root, 'node_modules')
  if (!existsSync(nm)) {
    rmSync(temp, { recursive: true, force: true })
    throw Error(`Missing node_modules in ${root}; run bun install first`)
  }
  symlinkSync(nm, join(temp, 'node_modules'), 'dir')
  const distDir = join(temp, 'dist')
  execFileSync('bun', ['run', 'vite', 'build', '--outDir', distDir, '--logLevel', 'error'], {
    cwd: temp,
    env: { ...process.env, VITE_MALL_CHANNEL_KEY: 'pk_browser_demo' },
    stdio: 'pipe',
  })
  return { temp, distDir }
}

export async function replayPlanClean({ executor, site, plan, judge, width = 1440 }) {
  const test = plan.cases?.[0]
  if (!test || !test.steps?.length || !test.checks?.length) {
    return { status: 'BLOCKED', errorCode: null, errors: ['Empty plan'], checks: [], requests: [], path: null }
  }
  const row = {
    id: `1-${width}`,
    scenario: test.scenario,
    started: false,
    startup: [],
    requests: [],
    actions: [],
    checks: [],
    errors: [],
    consoleErrors: [],
  }
  const session = await executor.open({ width, site, row })
  let observation = null
  let errorCode = null
  try {
    const url = new URL(test.path, site.host)
    if (url.origin !== site.host) throw Error('Invalid entry origin')
    await session.goto(url.href)
    const before = await session.text()
    row.started = true
    for (const step of test.steps) {
      row.actions.push(await session.perform(step))
    }
    await session.settle()
    const after = await session.text()
    const fields = await session.readFields(test.checks)
    row.path = session.path()
    observation = {
      intent: plan.intent,
      before,
      after,
      path: row.path,
      requests: row.requests.filter(r => typeof r === 'string'),
      fields,
    }
  } catch (e) {
    errorCode = e?.code || null
    row.errors.push((e?.message || String(e)).split('\n')[0].slice(0, 260))
  } finally {
    await session.close()
  }
  if (observation && !row.errors.length) {
    for (const check of test.checks) {
      try {
        row.checks.push(await evaluate(check, observation, judge))
      } catch (e) {
        row.errors.push((e?.message || String(e)).split('\n')[0].slice(0, 260))
      }
    }
  }
  const status = row.errors.length
    ? 'BLOCKED'
    : row.checks.some(c => c.status === 'FAIL')
      ? 'FAIL'
      : row.checks.some(c => c.status === 'REVIEW')
        ? 'REVIEW'
        : 'PASS'
  return {
    status,
    errorCode,
    errors: row.errors,
    checks: row.checks.map(c => ({
      kind: c.kind,
      target: c.target,
      expected: c.expected,
      status: c.status,
      quote: c.quote ?? null,
    })),
    requests: row.requests.filter(r => typeof r === 'string'),
    path: row.path ?? null,
  }
}

// Exact two-sided Clopper-Pearson (1 - alpha) confidence interval for k / n.
function logChoose(n, k) {
  let s = 0
  const m = Math.min(k, n - k)
  for (let i = 1; i <= m; i++) s += Math.log(n - m + i) - Math.log(i)
  return s
}

function binomTailUpper(k, n, p) {
  if (p <= 0) return k === 0 ? 1 : 0
  if (p >= 1) return 1
  const logP = Math.log(p)
  const logQ = Math.log(1 - p)
  let sum = 0
  for (let i = k; i <= n; i++) sum += Math.exp(logChoose(n, i) + i * logP + (n - i) * logQ)
  return sum
}

function binomTailLower(k, n, p) {
  if (p <= 0) return 1
  if (p >= 1) return k === n ? 1 : 0
  const logP = Math.log(p)
  const logQ = Math.log(1 - p)
  let sum = 0
  for (let i = 0; i <= k; i++) sum += Math.exp(logChoose(n, i) + i * logP + (n - i) * logQ)
  return sum
}

export function clopperPearson95(k, n, alpha = 0.05) {
  if (n <= 0) return { lower: 0, upper: 1 }
  let lower = 0
  if (k > 0) {
    let lo = 0
    let hi = 1
    for (let i = 0; i < 64; i++) {
      const mid = (lo + hi) / 2
      if (binomTailUpper(k, n, mid) > alpha / 2) hi = mid
      else lo = mid
    }
    lower = (lo + hi) / 2
  }
  let upper = 1
  if (k < n) {
    let lo = 0
    let hi = 1
    for (let i = 0; i < 64; i++) {
      const mid = (lo + hi) / 2
      if (binomTailLower(k, n, mid) > alpha / 2) lo = mid
      else hi = mid
    }
    upper = (lo + hi) / 2
  }
  return { lower: +lower.toFixed(4), upper: +upper.toFixed(4) }
}

function rateWithCi(k, n) {
  const rate = n ? +(k / n).toFixed(4) : 0
  const ci95 = clopperPearson95(k, n)
  return { k, n, rate, ci95 }
}

function computeClassificationMetrics({ tp, totalPos, fp, totalNeg }) {
  const fn = totalPos - tp
  const tn = totalNeg - fp
  const precision = tp + fp > 0 ? +(tp / (tp + fp)).toFixed(4) : 0
  const recall = totalPos > 0 ? +(tp / totalPos).toFixed(4) : 0
  const f1 = precision + recall > 0 ? +((2 * precision * recall) / (precision + recall)).toFixed(4) : 0
  const fpr = totalNeg > 0 ? +(fp / totalNeg).toFixed(4) : 0
  return { tp, fn, fp, tn, totalPos, totalNeg, precision, recall, f1, fpr, fprCi95: clopperPearson95(fp, totalNeg) }
}

function pairedMcNemar(rows, getA, getB) {
  let bothPass = 0
  let aOnly = 0
  let bOnly = 0
  let bothFail = 0
  for (const r of rows) {
    const a = Boolean(getA(r))
    const b = Boolean(getB(r))
    if (a && b) bothPass++
    else if (a && !b) aOnly++
    else if (!a && b) bOnly++
    else bothFail++
  }
  const test = mcnemarExact(aOnly, bOnly)
  return { n: rows.length, bothPass, aOnly, bOnly, bothFail, pTwoSided: test.pTwoSided }
}

export function summarizeResults(caseRows) {
  const stratA = caseRows.filter(r => r.stratum === 'A')
  const stratB = caseRows.filter(r => r.stratum === 'B')
  const stratAB = caseRows.filter(r => r.stratum === 'A' || r.stratum === 'B')
  const stratC = caseRows.filter(r => r.stratum === 'C')

  const summarizeNonBug = (rows, armKey) => {
    const n = rows.length
    const genOk = rows.filter(r => !r[armKey].genError).length
    const baselinePassRows = rows.filter(r => r[armKey].baselineVerdict === 'PASS')
    const modifiedPassOnBaselinePass = baselinePassRows.filter(r => r[armKey].modifiedVerdict === 'PASS').length
    const fpOnBaselinePass = baselinePassRows.length - modifiedPassOnBaselinePass
    const modifiedPassAll = rows.filter(r => r[armKey].modifiedVerdict === 'PASS').length
    const fpAll = n - modifiedPassAll
    const meaningCheckCases = armKey === 'D'
      ? rows.filter(r => r.D.artifact?.checks?.some(c => c.kind === 'meaning')).length
      : null
    const avgGenMs = Math.round(rows.reduce((s, r) => s + (r[armKey].genMs || 0), 0) / (n || 1))
    return {
      n,
      genOk,
      baselinePass: baselinePassRows.length,
      modifiedPassOnBaselinePass,
      modifiedPassAll,
      fprOnBaselinePass: rateWithCi(fpOnBaselinePass, baselinePassRows.length),
      fprAll: rateWithCi(fpAll, n),
      meaningCheckCases,
      avgGenMs,
    }
  }

  const dA = summarizeNonBug(stratA, 'D')
  const b1A = summarizeNonBug(stratA, 'B1')
  const dB = summarizeNonBug(stratB, 'D')
  const b1B = summarizeNonBug(stratB, 'B1')
  const dAB = summarizeNonBug(stratAB, 'D')
  const b1AB = summarizeNonBug(stratAB, 'B1')

  // Stratum C summary
  const cSummary = {
    n: stratC.length,
    D: {
      baselinePass: stratC.filter(r => r.D.baselineVerdict === 'PASS').length,
      unhealedDriftDetected: stratC.filter(r => r.D.unhealedModifiedVerdict !== 'PASS').length,
      unhealedModifiedPass: stratC.filter(r => r.D.unhealedModifiedVerdict === 'PASS').length,
      checksChecksumInvariant: stratC.filter(r => r.D.heal?.checksChecksumInvariant === true).length,
      deterministic0Llm: {
        healedPlans: stratC.filter(r => r.D.heal?.deterministic?.healed === true).length,
        partialPlans: stratC.filter(r => r.D.heal?.deterministic?.partial === true).length,
        cleanPass: stratC.filter(r => r.D.heal?.deterministic?.driftedCleanVerdict === 'PASS').length,
        buggyFail: stratC.filter(r => r.D.heal?.deterministic?.driftedBuggyVerdict === 'FAIL').length,
        fullDiscriminatingRecovery: stratC.filter(
          r => r.D.heal?.deterministic?.driftedCleanVerdict === 'PASS' && r.D.heal?.deterministic?.driftedBuggyVerdict === 'FAIL',
        ).length,
        avgHealMs: Math.round(
          stratC.reduce((s, r) => s + (r.D.heal?.deterministic?.healMs || 0), 0) / (stratC.length || 1),
        ),
        totalLlmCalls: 0,
      },
      checkLockedWithFallback: {
        healedPlans: stratC.filter(r => r.D.heal?.finalHealed === true).length,
        cleanPass: stratC.filter(r => r.D.heal?.finalDriftedCleanVerdict === 'PASS').length,
        buggyFail: stratC.filter(r => r.D.heal?.finalDriftedBuggyVerdict === 'FAIL').length,
        fullDiscriminatingRecovery: stratC.filter(
          r => r.D.heal?.finalDriftedCleanVerdict === 'PASS' && r.D.heal?.finalDriftedBuggyVerdict === 'FAIL',
        ).length,
        fallbackUsedCount: stratC.filter(r => r.D.heal?.fallback?.used === true).length,
        totalFallbackLlmCalls: stratC.reduce((s, r) => s + (r.D.heal?.fallback?.llmCalls || 0), 0),
        checksChecksumInvariant: stratC.filter(r => r.D.heal?.checksChecksumInvariant === true).length,
      },
    },
    B1: {
      baselinePass: stratC.filter(r => r.B1.baselineVerdict === 'PASS').length,
      unhealedDriftDetected: stratC.filter(r => r.B1.unhealedModifiedVerdict !== 'PASS').length,
      unhealedModifiedPass: stratC.filter(r => r.B1.unhealedModifiedVerdict === 'PASS').length,
      deterministic0LlmRecovery: 0,
      hasChecksChecksumLock: false,
    },
  }

  const jointBaseAB = stratAB.filter(r => r.D.baselineVerdict === 'PASS' && r.B1.baselineVerdict === 'PASS')
  const jointBaseB = stratB.filter(r => r.D.baselineVerdict === 'PASS' && r.B1.baselineVerdict === 'PASS')
  const jointBaseC = stratC.filter(r => r.D.baselineVerdict === 'PASS' && r.B1.baselineVerdict === 'PASS')
  const jointBaseAll = caseRows.filter(r => r.D.baselineVerdict === 'PASS' && r.B1.baselineVerdict === 'PASS')

  const mcnemar = {
    strataAB_D_vs_B1_cleanPass: pairedMcNemar(
      stratAB,
      r => r.D.modifiedVerdict === 'PASS',
      r => r.B1.modifiedVerdict === 'PASS',
    ),
    strataAB_D_vs_B1_jointBaselinePass: pairedMcNemar(
      jointBaseAB,
      r => r.D.modifiedVerdict === 'PASS',
      r => r.B1.modifiedVerdict === 'PASS',
    ),
    stratumA_D_vs_B1_cleanPass: pairedMcNemar(
      stratA,
      r => r.D.modifiedVerdict === 'PASS',
      r => r.B1.modifiedVerdict === 'PASS',
    ),
    stratumB_D_vs_B1_cleanPass: pairedMcNemar(
      stratB,
      r => r.D.modifiedVerdict === 'PASS',
      r => r.B1.modifiedVerdict === 'PASS',
    ),
    stratumB_D_vs_B1_jointBaselinePass: pairedMcNemar(
      jointBaseB,
      r => r.D.modifiedVerdict === 'PASS',
      r => r.B1.modifiedVerdict === 'PASS',
    ),
    stratumC_D_0llmHeal_vs_B1_cleanPass: pairedMcNemar(
      stratC,
      r => r.D.heal?.deterministic?.driftedCleanVerdict === 'PASS',
      r => r.B1.unhealedModifiedVerdict === 'PASS',
    ),
    stratumC_D_0llmHeal_vs_B1_jointBaselinePass: pairedMcNemar(
      jointBaseC,
      r => r.D.heal?.deterministic?.driftedCleanVerdict === 'PASS',
      r => r.B1.unhealedModifiedVerdict === 'PASS',
    ),
    stratumC_D_checkLockedHeal_vs_B1_cleanPass: pairedMcNemar(
      stratC,
      r => r.D.heal?.finalDriftedCleanVerdict === 'PASS',
      r => r.B1.unhealedModifiedVerdict === 'PASS',
    ),
    all20_D_0llmHeal_vs_B1_cleanPass: pairedMcNemar(
      caseRows,
      r => (r.stratum === 'C' ? r.D.heal?.deterministic?.driftedCleanVerdict === 'PASS' : r.D.modifiedVerdict === 'PASS'),
      r => (r.stratum === 'C' ? r.B1.unhealedModifiedVerdict === 'PASS' : r.B1.modifiedVerdict === 'PASS'),
    ),
    all20_D_0llmHeal_vs_B1_jointBaselinePass: pairedMcNemar(
      jointBaseAll,
      r => (r.stratum === 'C' ? r.D.heal?.deterministic?.driftedCleanVerdict === 'PASS' : r.D.modifiedVerdict === 'PASS'),
      r => (r.stratum === 'C' ? r.B1.unhealedModifiedVerdict === 'PASS' : r.B1.modifiedVerdict === 'PASS'),
    ),
    all20_D_checkLockedHeal_vs_B1_cleanPass: pairedMcNemar(
      caseRows,
      r => (r.stratum === 'C' ? r.D.heal?.finalDriftedCleanVerdict === 'PASS' : r.D.modifiedVerdict === 'PASS'),
      r => (r.stratum === 'C' ? r.B1.unhealedModifiedVerdict === 'PASS' : r.B1.modifiedVerdict === 'PASS'),
    ),
  }

  // Combined Precision / Recall / F1 referencing the 24 positive mutants on the same online-mall/web repo
  // (results/p0-2x2-factorial-experiment.md: gemini-4-hydrogen-sonar D = 23/24 R2 pinned, 21/24 R1 dynamic;
  //  results/p0-real-browser-experiment.md: gemini-4-hydrogen-sonar Ours = 11/12, B1 = 10/12).
  // Reported under BOTH frozen-test conditional-on-baseline-PASS FPR (primary regression-suite metric)
  // and unconditional end-to-end FPR (counting generation-stage blocks as failures).
  const combinedMetrics = {
    D_24mutants_R2_plus_AB_baselinePass: computeClassificationMetrics({
      tp: 23,
      totalPos: 24,
      fp: dAB.fprOnBaselinePass.k,
      totalNeg: dAB.fprOnBaselinePass.n,
    }),
    D_24mutants_R1_plus_AB_baselinePass: computeClassificationMetrics({
      tp: 21,
      totalPos: 24,
      fp: dAB.fprOnBaselinePass.k,
      totalNeg: dAB.fprOnBaselinePass.n,
    }),
    D_24mutants_R2_plus_AB14_unconditional: computeClassificationMetrics({
      tp: 23,
      totalPos: 24,
      fp: dAB.fprAll.k,
      totalNeg: dAB.n,
    }),
    D_24mutants_R1_plus_AB14_unconditional: computeClassificationMetrics({
      tp: 21,
      totalPos: 24,
      fp: dAB.fprAll.k,
      totalNeg: dAB.n,
    }),
    D_24mutants_R2_plus_allBaselinePass_0llmHeal: computeClassificationMetrics({
      tp: 23,
      totalPos: 24,
      fp: dAB.fprOnBaselinePass.k + (cSummary.D.baselinePass - cSummary.D.deterministic0Llm.cleanPass),
      totalNeg: dAB.fprOnBaselinePass.n + cSummary.D.baselinePass,
    }),
    D_24mutants_R2_plus_all20_0llmHeal_unconditional: computeClassificationMetrics({
      tp: 23,
      totalPos: 24,
      fp: dAB.fprAll.k + (stratC.length - cSummary.D.deterministic0Llm.cleanPass),
      totalNeg: caseRows.length,
    }),
    D_12mutants_pilot_plus_AB_baselinePass: computeClassificationMetrics({
      tp: 11,
      totalPos: 12,
      fp: dAB.fprOnBaselinePass.k,
      totalNeg: dAB.fprOnBaselinePass.n,
    }),
    B1_12mutants_pilot_plus_AB_baselinePass: computeClassificationMetrics({
      tp: 10,
      totalPos: 12,
      fp: b1AB.fprOnBaselinePass.k,
      totalNeg: b1AB.fprOnBaselinePass.n,
    }),
    D_12mutants_pilot_plus_AB14_unconditional: computeClassificationMetrics({
      tp: 11,
      totalPos: 12,
      fp: dAB.fprAll.k,
      totalNeg: dAB.n,
    }),
    B1_12mutants_pilot_plus_AB14_unconditional: computeClassificationMetrics({
      tp: 10,
      totalPos: 12,
      fp: b1AB.fprAll.k,
      totalNeg: b1AB.n,
    }),
    B1_12mutants_pilot_plus_allBaselinePass: computeClassificationMetrics({
      tp: 10,
      totalPos: 12,
      fp: b1AB.fprOnBaselinePass.k + (cSummary.B1.baselinePass - cSummary.B1.unhealedModifiedPass),
      totalNeg: b1AB.fprOnBaselinePass.n + cSummary.B1.baselinePass,
    }),
    B1_12mutants_pilot_plus_all20_unconditional: computeClassificationMetrics({
      tp: 10,
      totalPos: 12,
      fp: b1AB.fprAll.k + (stratC.length - cSummary.B1.unhealedModifiedPass),
      totalNeg: caseRows.length,
    }),
  }

  return {
    strata: {
      A: { D: dA, B1: b1A },
      B: { D: dB, B1: b1B },
      AB: { D: dAB, B1: b1AB },
      C: cSummary,
    },
    mcnemar,
    combinedMetrics,
  }
}

async function runOfflineCheck(opts) {
  const webRepo = resolveMallRepo(opts.repo)
  const casesFile = resolve(projectRoot, opts.cases || 'evals/refactoring-negatives.json')
  const cases = JSON.parse(readFileSync(casesFile, 'utf8'))
  console.log(`\n[Offline P0-4 Negative & Drift Benchmark Verification] ${cases.length} cases against ${webRepo}`)

  const counts = { A: 0, B: 0, C: 0 }
  for (const c of cases) {
    counts[c.stratum] = (counts[c.stratum] || 0) + 1
    for (const patch of c.patches) {
      const content = readFileSync(join(webRepo, patch.file), 'utf8')
      if (!content.includes(patch.find)) throw Error(`Patch mismatch on ${c.id} (${patch.file})`)
    }
    if (c.pairedBugPatches) {
      for (const patch of c.pairedBugPatches) {
        const content = readFileSync(join(webRepo, patch.file), 'utf8')
        if (!content.includes(patch.find)) throw Error(`Paired bug patch mismatch on ${c.id} (${patch.file})`)
      }
    }
    if (c.mocks && !existsSync(resolve(projectRoot, c.mocks))) {
      throw Error(`Missing mocks ${c.mocks} for ${c.id}`)
    }
  }
  console.log(`  Patches verified cleanly across Strata A=${counts.A}, B=${counts.B}, C=${counts.C} (total=${cases.length}).`)

  // Deterministic 0-LLM healPlan smoke check on Stratum C canonical plans
  const canonicalCPlans = {
    'RN15-drift-input-id-merchant-login': {
      version: 1,
      intent: 'test',
      cases: [{ scenario: 'invalid login', path: '/merchant/login', steps: [{ op: 'fill', target: '#account', value: 'abc' }, { op: 'press', target: '', value: 'Enter' }], checks: [{ kind: 'meaning', target: '', expected: '提示输入店员邮箱或11位手机号' }, { kind: 'noRequest', target: '', expected: '' }] }],
    },
    'RN16-drift-link-platform-activate': {
      version: 1,
      intent: 'test',
      cases: [{ scenario: 'click activate', path: '/platform/login', steps: [{ op: 'click', target: '激活员工账号', value: '' }], checks: [{ kind: 'appears', target: '', expected: '受邀账号激活' }] }],
    },
    'RN17-drift-link-merchant-activate': {
      version: 1,
      intent: 'test',
      cases: [{ scenario: 'click activate', path: '/merchant/login', steps: [{ op: 'click', target: '激活店员账号', value: '' }], checks: [{ kind: 'path', target: '', expected: '/merchant/activate' }] }],
    },
    'RN18-drift-link-merchant-activate-back': {
      version: 1,
      intent: 'test',
      cases: [{ scenario: 'click back', path: '/merchant/activate', steps: [{ op: 'click', target: '返回店员登录', value: '' }], checks: [{ kind: 'path', target: '', expected: '/merchant/login' }] }],
    },
    'RN19-drift-route-and-link-merchant-register': {
      version: 1,
      intent: 'test',
      cases: [{ scenario: '在商家注册页点击“去登录”', path: '/merchant/register', steps: [{ op: 'click', target: '去登录', value: '' }], checks: [{ kind: 'path', target: '', expected: '/merchant/login' }] }],
    },
    'RN20-drift-input-id-and-ternary-button-register': {
      version: 1,
      intent: 'test',
      cases: [{
        scenario: 'short phone',
        path: '/merchant/register',
        steps: [{ op: 'fill', target: '#reg-phone', value: '123' }, { op: 'click', target: '获取验证码', value: '' }],
        checks: [{ kind: 'meaning', target: '', expected: '提示填写11位手机号' }, { kind: 'noRequest', target: '', expected: '' }],
      }],
    },
  }

  console.log('\n[Offline Stratum C 0-LLM healPlan() Smoke Audit]')
  for (const c of cases.filter(x => x.stratum === 'C')) {
    const temp = mkdtempSync(join(tmpdir(), 'p04-heal-smoke-'))
    try {
      execFileSync('bash', ['-c', 'git -C "$1" archive HEAD | tar -x -C "$2"', '--', webRepo, temp])
      applyPatchList(temp, c.patches)
      const git = (...args) => execFileSync('git', ['-C', temp, ...args], { stdio: 'ignore' })
      git('init', '--quiet')
      git('add', '.')
      git('-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', 'commit', '-qm', 'drift')
      const plan = canonicalCPlans[c.id]
      const preHash = checksChecksum(plan)
      const res = await healPlan({ plan, repoDir: temp, call: null })
      const postHash = checksChecksum(res.plan)
      console.log(
        `  ${c.id.padEnd(48)} healed=${String(res.healed).padEnd(5)} partial=${String(res.partial).padEnd(5)} hashSame=${preHash === postHash} changes=${JSON.stringify(res.changes.map(x => `${x.field || x.op}:${x.from}->${x.to}(${x.confidence})`))} unresolved=${JSON.stringify(res.unresolved.map(u => u.target))}`,
      )
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
}

async function runLive(opts) {
  const webRepo = resolveMallRepo(opts.repo)
  const casesFile = resolve(projectRoot, opts.cases || 'evals/refactoring-negatives.json')
  let cases = JSON.parse(readFileSync(casesFile, 'utf8'))
  if (opts.only) {
    const allowed = new Set(opts.only.split(',').map(s => s.trim()))
    cases = cases.filter(c => allowed.has(c.id))
  }
  if (opts.stratum) {
    const allowed = new Set(opts.stratum.split(',').map(s => s.trim().toUpperCase()))
    cases = cases.filter(c => allowed.has(c.stratum))
  }
  if (opts.limit) cases = cases.slice(0, Number(opts.limit))
  if (!cases.length) throw Error('No cases selected')

  const width = Number(opts.width || 1440)
  const rawDir = resolve(projectRoot, opts['raw-dir'] || 'runs/exp-refactoring-negatives')
  mkdirSync(rawDir, { recursive: true })
  const summaryOut = resolve(projectRoot, opts['summary-out'] || 'results/p0-4-refactoring-negatives-summary.json')

  const call = modelClient(opts)
  const judge = opts['judge-model']
    ? modelClient({
        model: opts['judge-model'],
        provider: opts['judge-provider'] || opts.provider,
        endpoint: opts['judge-endpoint'] || opts.endpoint,
        reasoning: opts['judge-reasoning'] || opts.reasoning,
      })
    : call

  const startedAt = new Date().toISOString()
  console.log(`\n[P0-4 Clean / Refactoring Negatives & UI-Drift Heal Benchmark]`)
  console.log(`  model=${opts.model} provider=${opts.provider || 'ollama'} endpoint=${opts.endpoint || 'default'} cases=${cases.length} width=${width}`)
  console.log(`  webRepo=${webRepo}`)

  const tBuild0 = Date.now()
  const baselineBuild = buildMallSnapshotMulti(webRepo, null, 'baseline')
  const baselineRepo = repository(baselineBuild.temp)
  console.log(`  Built clean baseline snapshot in ${Date.now() - tBuild0} ms (revision=${baselineRepo.revision.slice(0, 8)}, files=${baselineRepo.count})`)

  const executor = await createPlaywrightExecutor()
  const b1Browser = await launchHeadlessChrome()
  const caseRows = []

  const saveAll = () => {
    const summary = summarizeResults(caseRows)
    const fullReport = {
      experiment: 'p0-4-refactoring-negatives',
      startedAt,
      updatedAt: new Date().toISOString(),
      model: opts.model,
      provider: opts.provider || 'ollama',
      endpoint: opts.endpoint || null,
      judgeModel: opts['judge-model'] || opts.model,
      width,
      browser: executor.version,
      webRepoRevision: execFileSync('git', ['-C', webRepo, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(),
      totalCases: cases.length,
      completedCases: caseRows.length,
      summary,
      cases: caseRows,
    }
    writeFileSync(join(rawDir, 'full-results.json'), JSON.stringify(fullReport, null, 2) + '\n')
    const compactCases = caseRows.map(r => ({
      id: r.id,
      stratum: r.stratum,
      category: r.category,
      description: r.description,
      D: {
        genError: r.D.genError,
        genCalls: r.D.genCalls,
        genMs: r.D.genMs,
        checks: r.D.artifact?.checks?.map(c => ({ kind: c.kind, target: c.target, expected: c.expected })) || null,
        steps: r.D.artifact?.steps || null,
        path: r.D.artifact?.path || null,
        checksChecksum: r.D.checksChecksum,
        baselineVerdict: r.D.baselineVerdict,
        modifiedVerdict: r.D.modifiedVerdict ?? null,
        unhealedModifiedVerdict: r.D.unhealedModifiedVerdict ?? null,
        unhealedErrors: r.D.unhealedErrors ?? null,
        modifiedErrors: r.D.modifiedErrors ?? null,
        modifiedChecks: r.D.modifiedChecks ?? null,
        heal: r.D.heal ?? null,
      },
      B1: {
        genError: r.B1.genError,
        genCalls: r.B1.genCalls,
        genMs: r.B1.genMs,
        baselineVerdict: r.B1.baselineVerdict,
        baselineError: r.B1.baselineError ?? null,
        modifiedVerdict: r.B1.modifiedVerdict ?? null,
        modifiedError: r.B1.modifiedError ?? null,
        unhealedModifiedVerdict: r.B1.unhealedModifiedVerdict ?? null,
        unhealedModifiedError: r.B1.unhealedModifiedError ?? null,
      },
    }))
    writeFileSync(summaryOut, JSON.stringify({ ...fullReport, cases: compactCases }, null, 2) + '\n')
    return summary
  }

  try {
    for (const c of cases) {
      const caseRawDir = join(rawDir, c.id)
      mkdirSync(caseRawDir, { recursive: true })
      const mocksPath = c.mocks ? resolve(projectRoot, c.mocks) : undefined
      const baselineSite = makeSite({ dist: baselineBuild.distDir, mocks: mocksPath })

      // 1. Generate frozen D plan on Baseline Clean repo
      let dGenCalls = 0
      let dJudgeCalls = 0
      const dCountedCall = async (...args) => { dGenCalls++; return call(...args) }
      const dCountedJudge = async (...args) => { dJudgeCalls++; return judge(...args) }
      const dT0 = Date.now()
      let dPlan = null
      let dGenError = null
      try {
        dPlan = await generate({ intent: c.intent, repo: baselineRepo, call: dCountedCall, record() {} })
        writeFileSync(join(caseRawDir, 'd-plan.json'), JSON.stringify(dPlan, null, 2) + '\n')
      } catch (e) {
        dGenError = (e?.message || String(e)).slice(0, 320)
      }
      const dGenMs = Date.now() - dT0

      // 2. Generate frozen B1 script on Baseline Clean repo
      let b1GenCalls = 0
      const b1CountedCall = async (...args) => { b1GenCalls++; return call(...args) }
      const b1T0 = Date.now()
      let b1Artifact = null
      let b1GenError = null
      try {
        b1Artifact = await generateB1({ intent: c.intent, repo: baselineRepo, call: b1CountedCall })
        writeFileSync(join(caseRawDir, 'b1-script.js'), b1Artifact.testBody + '\n')
      } catch (e) {
        b1GenError = (e?.message || String(e)).slice(0, 320)
      }
      const b1GenMs = Date.now() - b1T0

      // 3. Replay both frozen artifacts on Baseline Clean Build
      const dBaseline = dPlan
        ? await replayPlanClean({ executor, site: baselineSite, plan: dPlan, judge: dCountedJudge, width })
        : { status: 'BLOCKED', errors: [dGenError || 'No plan'], checks: [] }
      const b1Baseline = b1Artifact
        ? await runB1OnSite({ browser: b1Browser, site: baselineSite, testBody: b1Artifact.testBody, width })
        : { status: 'BLOCKED', error: b1GenError || 'No script' }

      // 4. Build Modified (Non-Bug) Build
      const modifiedBuild = buildMallSnapshotMulti(webRepo, c.patches, `${c.id}-mod`)
      let pairedBugBuild = null
      try {
        const modifiedSite = makeSite({ dist: modifiedBuild.distDir, mocks: mocksPath })

        if (c.stratum === 'A' || c.stratum === 'B') {
          const dMod = dPlan
            ? await replayPlanClean({ executor, site: modifiedSite, plan: dPlan, judge: dCountedJudge, width })
            : { status: 'BLOCKED', errors: [dGenError || 'No plan'], checks: [] }
          const b1Mod = b1Artifact
            ? await runB1OnSite({ browser: b1Browser, site: modifiedSite, testBody: b1Artifact.testBody, width })
            : { status: 'BLOCKED', error: b1GenError || 'No script' }

          const row = {
            id: c.id,
            stratum: c.stratum,
            category: c.category,
            description: c.description,
            intent: c.intent,
            D: {
              genError: dGenError,
              genCalls: dGenCalls,
              judgeCalls: dJudgeCalls,
              genMs: dGenMs,
              checksChecksum: dPlan ? checksChecksum(dPlan) : null,
              baselineVerdict: dBaseline.status,
              baselineErrors: dBaseline.errors,
              modifiedVerdict: dMod.status,
              modifiedErrors: dMod.errors,
              modifiedChecks: dMod.checks,
              artifact: dPlan ? { path: dPlan.cases[0].path, steps: dPlan.cases[0].steps, checks: dPlan.cases[0].checks } : null,
            },
            B1: {
              genError: b1GenError,
              genCalls: b1GenCalls,
              genMs: b1GenMs,
              baselineVerdict: b1Baseline.status,
              baselineError: b1Baseline.error ?? null,
              modifiedVerdict: b1Mod.status,
              modifiedError: b1Mod.error ?? null,
              testBody: b1Artifact?.testBody ?? null,
            },
          }
          caseRows.push(row)
          console.log(
            `  [${c.stratum}] ${c.id.padEnd(46)} D:${dBaseline.status}->${dMod.status}  B1:${b1Baseline.status}->${b1Mod.status}`,
          )
        } else {
          // Stratum C: UI Control Label / Route Drift + Deterministic 0-LLM healPlan() + Paired Buggy Verification
          pairedBugBuild = buildMallSnapshotMulti(webRepo, c.pairedBugPatches, `${c.id}-bug`)
          const pairedBugSite = makeSite({ dist: pairedBugBuild.distDir, mocks: mocksPath })

          // Step 1: Unhealed replay on drifted clean build
          const dUnhealed = dPlan
            ? await replayPlanClean({ executor, site: modifiedSite, plan: dPlan, judge: dCountedJudge, width })
            : { status: 'BLOCKED', errorCode: null, errors: [dGenError || 'No plan'], checks: [] }
          const b1Unhealed = b1Artifact
            ? await runB1OnSite({ browser: b1Browser, site: modifiedSite, testBody: b1Artifact.testBody, width })
            : { status: 'BLOCKED', error: b1GenError || 'No script' }

          // Step 2: Deterministic 0-LLM healPlan() on drifted clean repo
          let healInfo = null
          if (dPlan) {
            const preHash = checksChecksum(dPlan)
            const hT0 = Date.now()
            const detRes = await healPlan({ plan: dPlan, repoDir: modifiedBuild.temp, call: null })
            const detHealMs = Date.now() - hT0
            const detPostHash = checksChecksum(detRes.plan)
            writeFileSync(join(caseRawDir, 'd-healed-deterministic.json'), JSON.stringify(detRes, null, 2) + '\n')

            let detClean = null
            let detBuggy = null
            if (detRes.healed) {
              detClean = await replayPlanClean({ executor, site: modifiedSite, plan: detRes.plan, judge: dCountedJudge, width })
              detBuggy = await replayPlanClean({ executor, site: pairedBugSite, plan: detRes.plan, judge: dCountedJudge, width })
            }

            let fallbackInfo = { used: false, llmCalls: 0, healed: false, healMs: 0, changes: [], unresolved: [], postChecksHash: null, driftedCleanVerdict: null, driftedBuggyVerdict: null }
            let finalHealed = detRes.healed
            let finalClean = detClean
            let finalBuggy = detBuggy
            let finalPostHash = detPostHash

            // If 0-LLM deterministic heal left unresolved steps (e.g. dynamic ternary JSX button),
            // also evaluate Picidae's built-in check-locked hybrid healPlan({ call }) fallback.
            if (!detRes.healed) {
              let fbCalls = 0
              const fbCall = async (...args) => { fbCalls++; return call(...args) }
              const fbT0 = Date.now()
              const fbRes = await healPlan({ plan: dPlan, repoDir: modifiedBuild.temp, call: fbCall })
              const fbMs = Date.now() - fbT0
              const fbPostHash = checksChecksum(fbRes.plan)
              writeFileSync(join(caseRawDir, 'd-healed-fallback.json'), JSON.stringify(fbRes, null, 2) + '\n')

              let fbClean = null
              let fbBuggy = null
              if (fbRes.healed) {
                fbClean = await replayPlanClean({ executor, site: modifiedSite, plan: fbRes.plan, judge: dCountedJudge, width })
                fbBuggy = await replayPlanClean({ executor, site: pairedBugSite, plan: fbRes.plan, judge: dCountedJudge, width })
              }
              fallbackInfo = {
                used: true,
                llmCalls: fbCalls,
                healed: fbRes.healed,
                partial: fbRes.partial,
                healMs: fbMs,
                changes: fbRes.changes,
                unresolved: fbRes.unresolved,
                postChecksHash: fbPostHash,
                checksUnchanged: fbPostHash === preHash,
                driftedCleanVerdict: fbClean?.status ?? null,
                driftedCleanErrors: fbClean?.errors ?? null,
                driftedBuggyVerdict: fbBuggy?.status ?? null,
                driftedBuggyChecks: fbBuggy?.checks ?? null,
              }
              finalHealed = fbRes.healed
              finalClean = fbClean
              finalBuggy = fbBuggy
              finalPostHash = fbPostHash
            }

            healInfo = {
              preChecksHash: preHash,
              detPostChecksHash: detPostHash,
              finalPostChecksHash: finalPostHash,
              checksChecksumInvariant: preHash === detPostHash && preHash === finalPostHash,
              deterministic: {
                llmCalls: 0,
                healed: detRes.healed,
                partial: detRes.partial,
                healMs: detHealMs,
                checksUnchanged: detRes.checksUnchanged && detPostHash === preHash,
                changes: detRes.changes,
                unresolved: detRes.unresolved,
                driftedCleanVerdict: detClean?.status ?? null,
                driftedCleanErrors: detClean?.errors ?? null,
                driftedBuggyVerdict: detBuggy?.status ?? null,
                driftedBuggyChecks: detBuggy?.checks ?? null,
              },
              fallback: fallbackInfo,
              finalHealed,
              finalDriftedCleanVerdict: finalClean?.status ?? null,
              finalDriftedBuggyVerdict: finalBuggy?.status ?? null,
            }
          }

          const row = {
            id: c.id,
            stratum: c.stratum,
            category: c.category,
            description: c.description,
            pairedBugId: c.pairedBugId,
            pairedBugDescription: c.pairedBugDescription,
            intent: c.intent,
            D: {
              genError: dGenError,
              genCalls: dGenCalls,
              judgeCalls: dJudgeCalls,
              genMs: dGenMs,
              checksChecksum: dPlan ? checksChecksum(dPlan) : null,
              baselineVerdict: dBaseline.status,
              baselineErrors: dBaseline.errors,
              unhealedModifiedVerdict: dUnhealed.status,
              unhealedErrorCode: dUnhealed.errorCode ?? null,
              unhealedErrors: dUnhealed.errors,
              heal: healInfo,
              artifact: dPlan ? { path: dPlan.cases[0].path, steps: dPlan.cases[0].steps, checks: dPlan.cases[0].checks } : null,
            },
            B1: {
              genError: b1GenError,
              genCalls: b1GenCalls,
              genMs: b1GenMs,
              baselineVerdict: b1Baseline.status,
              baselineError: b1Baseline.error ?? null,
              unhealedModifiedVerdict: b1Unhealed.status,
              unhealedModifiedError: b1Unhealed.error ?? null,
              testBody: b1Artifact?.testBody ?? null,
            },
          }
          caseRows.push(row)
          const detStr = healInfo?.deterministic?.healed
            ? `0LLM-HEAL(C:${healInfo.deterministic.driftedCleanVerdict},B:${healInfo.deterministic.driftedBuggyVerdict})`
            : `0LLM-PARTIAL->FB(C:${healInfo?.finalDriftedCleanVerdict},B:${healInfo?.finalDriftedBuggyVerdict})`
          console.log(
            `  [C] ${c.id.padEnd(46)} D:${dBaseline.status}->unheal:${dUnhealed.status}->${detStr} hash=${healInfo?.checksChecksumInvariant ? 'OK' : 'FAIL'} | B1:${b1Baseline.status}->${b1Unhealed.status}`,
          )
        }
        saveAll()
      } finally {
        rmSync(modifiedBuild.temp, { recursive: true, force: true })
        if (pairedBugBuild) rmSync(pairedBugBuild.temp, { recursive: true, force: true })
      }
    }

    const summary = saveAll()
    console.log('\n=== P0-4 Benchmark Summary ===')
    console.log(`  Stratum A (Refactor, n=${summary.strata.A.D.n}):`)
    console.log(`    D : Baseline PASS=${summary.strata.A.D.baselinePass}/${summary.strata.A.D.n}, Modified PASS=${summary.strata.A.D.modifiedPassAll}/${summary.strata.A.D.n}, FPR=${summary.strata.A.D.fprAll.k}/${summary.strata.A.D.fprAll.n} (${(summary.strata.A.D.fprAll.rate * 100).toFixed(1)}%, 95% CI [${(summary.strata.A.D.fprAll.ci95.lower * 100).toFixed(1)}%, ${(summary.strata.A.D.fprAll.ci95.upper * 100).toFixed(1)}%])`)
    console.log(`    B1: Baseline PASS=${summary.strata.A.B1.baselinePass}/${summary.strata.A.B1.n}, Modified PASS=${summary.strata.A.B1.modifiedPassAll}/${summary.strata.A.B1.n}, FPR=${summary.strata.A.B1.fprAll.k}/${summary.strata.A.B1.fprAll.n} (${(summary.strata.A.B1.fprAll.rate * 100).toFixed(1)}%, 95% CI [${(summary.strata.A.B1.fprAll.ci95.lower * 100).toFixed(1)}%, ${(summary.strata.A.B1.fprAll.ci95.upper * 100).toFixed(1)}%])`)
    console.log(`  Stratum B (Synonymous Copy, n=${summary.strata.B.D.n}):`)
    console.log(`    D : Baseline PASS=${summary.strata.B.D.baselinePass}/${summary.strata.B.D.n}, Modified PASS=${summary.strata.B.D.modifiedPassAll}/${summary.strata.B.D.n}, FPR=${summary.strata.B.D.fprAll.k}/${summary.strata.B.D.fprAll.n} (${(summary.strata.B.D.fprAll.rate * 100).toFixed(1)}%, 95% CI [${(summary.strata.B.D.fprAll.ci95.lower * 100).toFixed(1)}%, ${(summary.strata.B.D.fprAll.ci95.upper * 100).toFixed(1)}%])`)
    console.log(`    B1: Baseline PASS=${summary.strata.B.B1.baselinePass}/${summary.strata.B.B1.n}, Modified PASS=${summary.strata.B.B1.modifiedPassAll}/${summary.strata.B.B1.n}, FPR=${summary.strata.B.B1.fprAll.k}/${summary.strata.B.B1.fprAll.n} (${(summary.strata.B.B1.fprAll.rate * 100).toFixed(1)}%, 95% CI [${(summary.strata.B.B1.fprAll.ci95.lower * 100).toFixed(1)}%, ${(summary.strata.B.B1.fprAll.ci95.upper * 100).toFixed(1)}%])`)
    console.log(`  Combined A+B (n=${summary.strata.AB.D.n}):`)
    console.log(`    D : FPR=${summary.strata.AB.D.fprAll.k}/${summary.strata.AB.D.fprAll.n} (${(summary.strata.AB.D.fprAll.rate * 100).toFixed(1)}%) | B1: FPR=${summary.strata.AB.B1.fprAll.k}/${summary.strata.AB.B1.fprAll.n} (${(summary.strata.AB.B1.fprAll.rate * 100).toFixed(1)}%) | McNemar p=${summary.mcnemar.strataAB_D_vs_B1_cleanPass.pTwoSided}`)
    console.log(`  Stratum C (UI Drift + Heal, n=${summary.strata.C.n}):`)
    console.log(`    D 0-LLM heal: healed=${summary.strata.C.D.deterministic0Llm.healedPlans}/${summary.strata.C.n}, Clean PASS=${summary.strata.C.D.deterministic0Llm.cleanPass}/${summary.strata.C.n}, Buggy FAIL=${summary.strata.C.D.deterministic0Llm.buggyFail}/${summary.strata.C.n}, checksHash invariant=${summary.strata.C.D.checksChecksumInvariant}/${summary.strata.C.n}`)
    console.log(`    D check-locked (+fallback): healed=${summary.strata.C.D.checkLockedWithFallback.healedPlans}/${summary.strata.C.n}, Clean PASS=${summary.strata.C.D.checkLockedWithFallback.cleanPass}/${summary.strata.C.n}, Buggy FAIL=${summary.strata.C.D.checkLockedWithFallback.buggyFail}/${summary.strata.C.n}`)
    console.log(`    B1 unhealed: Clean PASS=${summary.strata.C.B1.unhealedModifiedPass}/${summary.strata.C.n}, 0-LLM recovery=0/${summary.strata.C.n}`)
    console.log(`    McNemar C (D 0-LLM vs B1): p=${summary.mcnemar.stratumC_D_0llmHeal_vs_B1_cleanPass.pTwoSided} | (D check-locked vs B1): p=${summary.mcnemar.stratumC_D_checkLockedHeal_vs_B1_cleanPass.pTwoSided}`)
    console.log(`  Summary saved to: ${summaryOut}`)
  } finally {
    await executor.close().catch(() => {})
    await b1Browser.close().catch(() => {})
    rmSync(baselineBuild.temp, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: opts } = parseArgs({
    options: Object.fromEntries(
      [
        'repo',
        'cases',
        'model',
        'provider',
        'endpoint',
        'reasoning',
        'judge-model',
        'judge-provider',
        'judge-endpoint',
        'judge-reasoning',
        'width',
        'only',
        'stratum',
        'limit',
        'raw-dir',
        'summary-out',
      ].map(k => [k, { type: 'string' }]),
    ),
  })
  await (opts.model ? runLive(opts) : runOfflineCheck(opts))
}
