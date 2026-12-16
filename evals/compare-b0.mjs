import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { modelClient } from '../src/model.mjs'
import { repository } from '../src/source.mjs'
import { generate } from '../src/agent.mjs'
import { evaluate } from '../src/oracle.mjs'
import { generateB0 } from './baseline-b0.mjs'

const here = dirname(fileURLToPath(import.meta.url))

// Mulberry32 seeded PRNG for reproducible paired block randomization.
export function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function withMutantRepo(patch, fn) {
  const temp = mkdtempSync(join(tmpdir(), 'eval-mutant-'))
  try {
    cpSync(join(here, 'fixture-mall'), temp, { recursive: true })
    if (patch) {
      const target = join(temp, patch.file)
      const original = readFileSync(target, 'utf8')
      if (!original.includes(patch.find)) {
        throw Error(`Mutant patch did not match ${patch.file}`)
      }
      writeFileSync(target, original.replace(patch.find, patch.replace))
    }
    const git = (...args) => execFileSync('git', ['-C', temp, ...args], { stdio: 'ignore' })
    git('init', '--quiet')
    git('add', '.')
    git('-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', 'commit', '-qm', 'mutant')
    return fn(repository(temp))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export async function scorePlan(plan, observation, judge) {
  const checks = plan.cases?.[0]?.checks || []
  if (!checks.length) return { status: 'BLOCKED', checks: [] }
  const evaluated = []
  for (const check of checks) {
    try {
      evaluated.push(await evaluate(check, { ...observation, intent: plan.intent }, judge))
    } catch (e) {
      evaluated.push({ ...check, status: 'BLOCKED', error: e.message })
    }
  }
  const status = evaluated.some(c => c.status === 'BLOCKED') ? 'BLOCKED'
    : evaluated.some(c => c.status === 'FAIL') ? 'FAIL'
    : evaluated.some(c => c.status === 'REVIEW') ? 'REVIEW' : 'PASS'
  return { status, checks: evaluated }
}

function summarizeArm(rows) {
  const n = rows.length
  const caught = rows.filter(r => r.buggyVerdict === 'FAIL').length
  const falsePass = rows.filter(r => r.buggyVerdict === 'PASS').length
  const cleanPass = rows.filter(r => r.cleanVerdict === 'PASS').length
  const discriminating = rows.filter(r => r.cleanVerdict === 'PASS' && r.buggyVerdict === 'FAIL').length
  const blocked = rows.filter(r => r.genError || r.buggyVerdict === 'BLOCKED').length
  const review = rows.filter(r => r.buggyVerdict === 'REVIEW').length
  const avgCalls = +(rows.reduce((s, r) => s + r.calls, 0) / n).toFixed(2)
  const avgMs = Math.round(rows.reduce((s, r) => s + r.ms, 0) / n)
  return { n, caught, falsePass, cleanPass, discriminating, blocked, review, avgCalls, avgMs }
}

function printSummary(stats) {
  console.log('\n| Arm | Discriminating (Clean PASS & Buggy FAIL) | Bug Caught (TPR) | False Pass (Contaminated) | Clean Pass | Blocked/Review | Avg Calls | Avg ms |')
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const [arm, s] of Object.entries(stats)) {
    console.log(
      `| ${arm} | ${s.discriminating}/${s.n} | ${s.caught}/${s.n} | ${s.falsePass}/${s.n} | ${s.cleanPass}/${s.n} | ${s.blocked}/${s.review} | ${s.avgCalls} | ${s.avgMs} |`
    )
  }
}

async function runArm(arm, { intent, repo, call, judge, cleanObservation, buggyObservation }) {
  let calls = 0
  const t0 = Date.now()
  const counted = async (...args) => { calls++; return call(...args) }
  try {
    const plan = arm === 'B0'
      ? await generateB0({ intent, repo, call: counted, record() {} })
      : await generate({ intent, repo, call: counted, record() {} })
    const clean = await scorePlan(plan, cleanObservation, judge)
    const buggy = await scorePlan(plan, buggyObservation, judge)
    return {
      arm, calls, ms: Date.now() - t0, genError: null,
      checks: plan.cases[0].checks,
      cleanVerdict: clean.status,
      buggyVerdict: buggy.status,
      cleanChecks: clean.checks,
      buggyChecks: buggy.checks,
    }
  } catch (e) {
    return {
      arm, calls, ms: Date.now() - t0, genError: e.message,
      checks: [], cleanVerdict: 'BLOCKED', buggyVerdict: 'BLOCKED',
    }
  }
}

async function runLive(opts) {
  const cases = new Map(JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8')).map(c => [c.id, c]))
  const mutants = JSON.parse(readFileSync(join(here, 'mutants.json'), 'utf8'))
  const seed = Number(opts.seed ?? 42)
  const rng = mulberry32(seed)
  const call = modelClient(opts)
  const judge = call

  const perArm = { B0: [], Ours: [] }
  const blocks = []

  console.log(`\n[Paired B0 vs Ours Contamination Experiment] model=${opts.model} seed=${seed} mutants=${mutants.length}`)
  for (const mutant of mutants) {
    const item = cases.get(mutant.caseId)
    const order = rng() < 0.5 ? ['B0', 'Ours'] : ['Ours', 'B0']
    const block = { mutant: mutant.id, bugType: mutant.bugType, order, results: {} }
    await withMutantRepo(mutant.patch, async repo => {
      for (const arm of order) {
        const res = await runArm(arm, {
          intent: item.intent, repo, call, judge,
          cleanObservation: mutant.cleanObservation,
          buggyObservation: mutant.buggyObservation,
        })
        perArm[arm].push(res)
        block.results[arm] = res
      }
    })
    blocks.push(block)
    const b0 = block.results.B0
    const ours = block.results.Ours
    console.log(
      `  ${mutant.id.padEnd(26)} order=${order.join('>').padEnd(7)} ` +
      `B0[clean=${b0.cleanVerdict},buggy=${b0.buggyVerdict},calls=${b0.calls}]  ` +
      `Ours[clean=${ours.cleanVerdict},buggy=${ours.buggyVerdict},calls=${ours.calls}]`
    )
  }

  const summary = { B0: summarizeArm(perArm.B0), Ours: summarizeArm(perArm.Ours) }
  printSummary(summary)
  const report = { mode: 'live', model: opts.model, provider: opts.provider ?? 'ollama', seed, summary, blocks }
  if (opts.out) writeFileSync(opts.out, JSON.stringify(report, null, 2) + '\n')
}

async function runOfflineCheck() {
  const mutants = JSON.parse(readFileSync(join(here, 'mutants.json'), 'utf8'))
  const cleanHash = withMutantRepo(null, repo => repo.snapshot)
  console.log(`\n[Offline Mutant Patch Verification] ${mutants.length} mutants`)
  for (const m of mutants) {
    const mutatedHash = withMutantRepo(m.patch, repo => repo.snapshot)
    if (mutatedHash === cleanHash) throw Error(`Mutant ${m.id} produced identical repo snapshot`)
    console.log(`  PASS  ${m.id.padEnd(26)} (${m.bugType}) snapshot=${mutatedHash.slice(0, 12)}`)
  }
  console.log('\nAll mutant patches apply cleanly. Run with --model to execute the live paired B0 vs Ours experiment:')
  console.log('  node evals/compare-b0.mjs --model qwen3-vl:8b --provider chatml --seed 42 --out runs/exp-b0.json')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: opts } = parseArgs({ options: Object.fromEntries(
    ['model', 'provider', 'endpoint', 'reasoning', 'seed', 'out'].map(k => [k, { type: 'string' }])
  ) })
  await (opts.model ? runLive(opts) : runOfflineCheck())
}
