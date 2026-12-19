import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { modelClient } from '../src/model.ts'
import { repository } from '../src/source.ts'
import { generate } from '../src/agent.ts'
import { evaluate } from '../src/oracle.ts'
import { makeSite } from '../src/site.ts'
import { createPlaywrightExecutor } from '../src/executor.ts'
import { generateB0 } from './baseline-b0.mjs'
import { generateB1, launchHeadlessChrome, runB1OnSite } from './baseline-b1-playwright.mjs'
import { mulberry32 } from './compare-b0.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(here, '..')

export function shuffleArms(arms, rng) {
  const arr = [...arms]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

export function classifyOutcome({ genError, cleanVerdict, buggyVerdict }) {
  if (genError) {
    const refusal = /^(?:Blocked:|Cannot bind:|Needs clarification:)/.test(genError)
    return refusal ? 'premature_refusal' : 'gen_invalid'
  }
  if (cleanVerdict === 'PASS' && buggyVerdict === 'FAIL') return 'discriminating'
  if (buggyVerdict === 'PASS') {
    return cleanVerdict === 'FAIL' ? 'false_pass_inverted' : 'false_pass_weak'
  }
  return 'broken_test'
}

export function summarizeArmRows(rows) {
  const n = rows.length
  const count = kind => rows.filter(r => r.outcome === kind).length
  const discriminating = count('discriminating')
  const falsePassInverted = count('false_pass_inverted')
  const falsePassWeak = count('false_pass_weak')
  const falsePass = falsePassInverted + falsePassWeak
  const prematureRefusal = count('premature_refusal')
  const genInvalid = count('gen_invalid')
  const brokenTest = count('broken_test')
  const cleanPass = rows.filter(r => r.cleanVerdict === 'PASS').length
  const caught = rows.filter(r => !r.genError && r.buggyVerdict === 'FAIL').length
  const avgGenCalls = +(rows.reduce((s, r) => s + r.genCalls, 0) / (n || 1)).toFixed(2)
  const avgJudgeCalls = +(rows.reduce((s, r) => s + (r.judgeCalls || 0), 0) / (n || 1)).toFixed(2)
  const avgGenMs = Math.round(rows.reduce((s, r) => s + r.genMs, 0) / (n || 1))
  const avgTotalMs = Math.round(rows.reduce((s, r) => s + r.totalMs, 0) / (n || 1))
  return {
    n,
    discriminating,
    caught,
    cleanPass,
    falsePass,
    falsePassInverted,
    falsePassWeak,
    prematureRefusal,
    genInvalid,
    brokenTest,
    avgGenCalls,
    avgJudgeCalls,
    avgGenMs,
    avgTotalMs,
  }
}

export function buildMallSnapshot(webRepoDir, patch = null, revision = 'HEAD') {
  const root = realpathOrResolve(webRepoDir)
  const temp = mkdtempSync(join(tmpdir(), 'p0-mall-'))
  const archive = execFileSync('git', ['-C', root, 'archive', '--format=tar', revision], { maxBuffer: 256 * 1024 ** 2 })
  execFileSync('tar', ['-xf', '-', '-C', temp], { input: archive })
  if (patch) {
    const target = join(temp, patch.file)
    const original = readFileSync(target, 'utf8')
    if (!patch.find || original.split(patch.find).length !== 2 || patch.find === patch.replace) {
      rmSync(temp, { recursive: true, force: true })
      throw Error(`Expected one unique nontrivial mutation in ${patch.file}`)
    }
    writeFileSync(target, original.replace(patch.find, () => patch.replace))
  }
  const git = (...args) => execFileSync('git', ['-C', temp, ...args], { stdio: 'ignore' })
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', 'commit', '-qm', patch ? 'mutant' : 'clean')
  const nm = join(root, 'node_modules')
  if (!existsSync(nm)) {
    rmSync(temp, { recursive: true, force: true })
    throw Error(`Missing node_modules in ${root}; run bun install first`)
  }
  symlinkSync(nm, join(temp, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const distDir = join(temp, 'dist')
  execFileSync('bun', ['run', 'vite', 'build', '--outDir', distDir, '--logLevel', 'error'], {
    cwd: temp,
    env: { ...process.env, VITE_MALL_CHANNEL_KEY: 'pk_browser_demo' },
    stdio: 'pipe',
  })
  return { temp, distDir }
}

function realpathOrResolve(p) {
  return resolve(projectRoot, p)
}

export async function replayPlanOnSite({ executor, site, plan, judge, width = 1440 }) {
  const test = plan.cases?.[0]
  if (!test || !test.steps?.length || !test.checks?.length) {
    return { status: 'BLOCKED', errors: ['Empty plan'], checks: [], requests: [] }
  }
  const row = { id: `1-${width}`, scenario: test.scenario, started: false, startup: [], requests: [], actions: [], checks: [], errors: [] }
  const session = await executor.open({ width, site, row })
  let observation = null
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
    observation = { intent: plan.intent, before, after, path: row.path, requests: row.requests, fields }
  } catch (e) {
    row.errors.push((e?.message || String(e)).split('\n')[0].slice(0, 240))
  } finally {
    await session.close()
  }
  if (observation && !row.errors.length) {
    for (const check of test.checks) {
      try {
        row.checks.push(await evaluate(check, observation, judge))
      } catch (e) {
        row.errors.push((e?.message || String(e)).split('\n')[0].slice(0, 240))
      }
    }
  }
  const status = row.errors.length ? 'BLOCKED'
    : row.checks.some(c => c.status === 'FAIL') ? 'FAIL'
    : row.checks.some(c => c.status === 'REVIEW') ? 'REVIEW' : 'PASS'
  return { status, errors: row.errors, checks: row.checks, requests: row.requests, path: row.path }
}

async function runSingleArm(arm, { intent, repo, call, judge, executor, b1Browser, cleanSite, buggySite, width }) {
  let genCalls = 0
  let judgeCalls = 0
  const countedGen = async (...args) => { genCalls++; return call(...args) }
  const countedJudge = judge ? async (...args) => { judgeCalls++; return judge(...args) } : null
  const t0 = Date.now()

  try {
    if (arm === 'B1') {
      const artifact = await generateB1({ intent, repo, call: countedGen })
      const genMs = Date.now() - t0
      const clean = await runB1OnSite({ browser: b1Browser, site: cleanSite, testBody: artifact.testBody, width })
      const buggy = await runB1OnSite({ browser: b1Browser, site: buggySite, testBody: artifact.testBody, width })
      const row = {
        arm,
        genCalls,
        judgeCalls: 0,
        genMs,
        totalMs: Date.now() - t0,
        genError: null,
        cleanVerdict: clean.status,
        buggyVerdict: buggy.status,
        cleanDetail: { error: clean.error, requests: clean.requests },
        buggyDetail: { error: buggy.error, requests: buggy.requests },
        artifact: { testBody: artifact.testBody },
      }
      row.outcome = classifyOutcome(row)
      return row
    }

    const plan = arm === 'B0'
      ? await generateB0({ intent, repo, call: countedGen })
      : await generate({ intent, repo, call: countedGen, record() {} })
    const genMs = Date.now() - t0
    const clean = await replayPlanOnSite({ executor, site: cleanSite, plan, judge: countedJudge, width })
    const buggy = await replayPlanOnSite({ executor, site: buggySite, plan, judge: countedJudge, width })
    const row = {
      arm,
      genCalls,
      judgeCalls,
      genMs,
      totalMs: Date.now() - t0,
      genError: null,
      cleanVerdict: clean.status,
      buggyVerdict: buggy.status,
      cleanDetail: { errors: clean.errors, checks: clean.checks, requests: clean.requests, path: clean.path },
      buggyDetail: { errors: buggy.errors, checks: buggy.checks, requests: buggy.requests, path: buggy.path },
      artifact: { path: plan.cases[0].path, steps: plan.cases[0].steps, checks: plan.cases[0].checks },
    }
    row.outcome = classifyOutcome(row)
    return row
  } catch (e) {
    const genMs = Date.now() - t0
    const row = {
      arm,
      genCalls,
      judgeCalls,
      genMs,
      totalMs: genMs,
      genError: (e?.message || String(e)).slice(0, 320),
      cleanVerdict: 'BLOCKED',
      buggyVerdict: 'BLOCKED',
      artifact: null,
    }
    row.outcome = classifyOutcome(row)
    return row
  }
}

function printSummaryTable(summary) {
  console.log('\n| Arm | Discriminating (Clean PASS & Buggy FAIL) | False Pass (Inverted / Weak) | Premature Refusal | Gen Invalid | Broken on Clean | Avg Gen Calls | Avg Gen ms |')
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const arm of ['Ours', 'B0', 'B1']) {
    if (!summary[arm]) continue
    const s = summary[arm]
    console.log(
      `| ${arm} | ${s.discriminating}/${s.n} | ${s.falsePass}/${s.n} (${s.falsePassInverted}/${s.falsePassWeak}) | ${s.prematureRefusal}/${s.n} | ${s.genInvalid}/${s.n} | ${s.brokenTest}/${s.n} | ${s.avgGenCalls} | ${s.avgGenMs} |`
    )
  }
}

async function runLive(opts) {
  const webRepo = opts.repo || resolve(projectRoot, '../online-mall/web')
  const mutantsFile = resolve(projectRoot, opts.mutants || 'evals/mall-mutants.json')
  let mutants = JSON.parse(readFileSync(mutantsFile, 'utf8'))
  if (opts.only) {
    const allowed = new Set(opts.only.split(',').map(s => s.trim()))
    mutants = mutants.filter(m => allowed.has(m.id))
  }
  if (opts.limit) mutants = mutants.slice(0, Number(opts.limit))
  if (!mutants.length) throw Error('No mutants selected')

  const arms = (opts.arms || 'Ours,B0,B1').split(',').map(s => s.trim())
  const width = Number(opts.width || 1440)
  const seed = Number(opts.seed ?? 42)
  const rng = mulberry32(seed)
  const call = modelClient(opts)
  const judge = opts['judge-model']
    ? modelClient({
        model: opts['judge-model'],
        provider: opts['judge-provider'] || opts.provider,
        endpoint: opts['judge-endpoint'] || opts.endpoint,
        reasoning: opts['judge-reasoning'] || opts.reasoning,
      })
    : call

  console.log(`\n[P0 Real-Browser 3-Arm Mutant Experiment]`)
  console.log(`  model=${opts.model} (${opts.provider || 'ollama'}) judge=${opts['judge-model'] || opts.model} mutants=${mutants.length} arms=${arms.join(',')} seed=${seed}`)
  const tBuild0 = Date.now()
  const cleanBuild = buildMallSnapshot(webRepo, null)
  console.log(`  Built clean online-mall/web bundle in ${Date.now() - tBuild0} ms`)

  const executor = await createPlaywrightExecutor()
  const b1Browser = await launchHeadlessChrome()
  const perArm = Object.fromEntries(arms.map(a => [a, []]))
  const blocks = []

  const saveReport = () => {
    const summary = Object.fromEntries(arms.map(a => [a, summarizeArmRows(perArm[a])]))
    const report = {
      experiment: 'P0-real-browser-3arm',
      startedAt: new Date().toISOString(),
      model: opts.model,
      provider: opts.provider ?? 'ollama',
      judgeModel: opts['judge-model'] || opts.model,
      seed,
      width,
      browser: executor.version,
      totalMutants: mutants.length,
      completedMutants: blocks.length,
      summary,
      blocks,
    }
    if (opts.out) writeFileSync(resolve(projectRoot, opts.out), JSON.stringify(report, null, 2) + '\n')
    return summary
  }

  try {
    for (const mutant of mutants) {
      const order = shuffleArms(arms, rng)
      const mocksPath = mutant.mocks ? resolve(projectRoot, mutant.mocks) : undefined
      const mutantBuild = buildMallSnapshot(webRepo, mutant.patch)
      try {
        const mutatedRepo = repository(mutantBuild.temp)
        const cleanSite = makeSite({ dist: cleanBuild.distDir, mocks: mocksPath })
        const buggySite = makeSite({ dist: mutantBuild.distDir, mocks: mocksPath })
        const block = { mutant: mutant.id, bugType: mutant.bugType, order, results: {} }
        for (const arm of order) {
          const res = await runSingleArm(arm, {
            intent: mutant.intent,
            repo: mutatedRepo,
            call,
            judge,
            executor,
            b1Browser,
            cleanSite,
            buggySite,
            width,
          })
          perArm[arm].push(res)
          block.results[arm] = res
        }
        blocks.push(block)
        const line = arms.map(a => {
          const r = block.results[a]
          return `${a}[${r.outcome}:${r.cleanVerdict}->${r.buggyVerdict},c=${r.genCalls}]`
        }).join('  ')
        console.log(`  ${mutant.id.padEnd(40)} ${line}`)
        saveReport()
      } finally {
        rmSync(mutantBuild.temp, { recursive: true, force: true })
      }
    }
    const finalSummary = saveReport()
    printSummaryTable(finalSummary)
  } finally {
    await executor.close().catch(() => {})
    await b1Browser.close().catch(() => {})
    rmSync(cleanBuild.temp, { recursive: true, force: true })
  }
}

function runOfflineVerification(opts) {
  const webRepo = opts.repo || resolve(projectRoot, '../online-mall/web')
  const mutantsFile = resolve(projectRoot, opts.mutants || 'evals/mall-mutants.json')
  const mutants = JSON.parse(readFileSync(mutantsFile, 'utf8'))
  console.log(`\n[Offline P0 Real-App Mutant Verification] ${mutants.length} mutants against ${webRepo}`)
  for (const m of mutants) {
    const file = join(webRepo, m.patch.file)
    const content = readFileSync(file, 'utf8')
    if (!content.includes(m.patch.find)) {
      throw Error(`Patch mismatch on ${m.id} (${m.patch.file})`)
    }
    if (m.mocks && !existsSync(resolve(projectRoot, m.mocks))) {
      throw Error(`Missing mocks file ${m.mocks} for ${m.id}`)
    }
    console.log(`  PASS  ${m.id.padEnd(40)} (${m.bugType})`)
  }
  console.log('\nAll 12 real-app mutant patches verified cleanly.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: opts } = parseArgs({ options: Object.fromEntries([
    'repo', 'mutants', 'model', 'provider', 'endpoint', 'reasoning',
    'judge-model', 'judge-provider', 'judge-endpoint', 'judge-reasoning',
    'seed', 'width', 'only', 'limit', 'arms', 'out',
  ].map(k => [k, { type: 'string' }])) })
  await (opts.model ? runLive(opts) : runOfflineVerification(opts))
}
