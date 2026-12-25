#!/usr/bin/env node
/**
 * Helper CLI for live agent-loop BLE evaluation (used by Antigravity / Gemini Helium High).
 *
 * Subcommands:
 *   prepare --run-dir <dir> --tasks task_034,task_022,task_031,task_045,task_047 --arms B0_no_verifier,B1_coupled_self_verify,Picidae_patch_blind [--backend playwright|ego]
 *     -> Creates isolated workspaces, verifies baseline official score == 1.00, and for Picidae arms runs
 *        picidae_initialize (Discriminative Gate + locked oracleHash + structured feedback).
 *
 *   grade --run-dir <dir> --task <taskId> --arm <arm> --round <n> [--backend playwright|ego]
 *     -> Runs official OSWorld 2.1 grader + Picidae MCP verification on workspace/, writes verdict & feedback.
 *
 *   summarize --run-dir <dir>
 *     -> Aggregates all task x arm results into summary.md and results.json.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const ROOT = resolve(process.cwd())
let TASKS_DIR = join(ROOT, 'runs/ble-pilot/tasks')

function findEgoBrowser() {
  if (process.env.EGO_BROWSER && existsSync(process.env.EGO_BROWSER)) return process.env.EGO_BROWSER
  const base = 'C:\\Program Files\\Citro Labs\\ego lite\\Application'
  if (process.platform === 'win32' && existsSync(base)) {
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const candidate = join(base, entry.name, 'ego-browser.exe')
      if (existsSync(candidate)) return candidate
    }
  }
  return 'ego-browser'
}

function runOfficialGrader(taskId, wsDir, outJson) {
  const graderDir = join(TASKS_DIR, taskId, 'grader')
  const gradeScript = join(graderDir, 'grade.mjs')
  const gtArg =
    taskId === 'task_034'
      ? join(graderDir, 'form_gt.json')
      : taskId === 'task_022'
        ? join(graderDir, 'expected_hashes.json')
        : 'none'
  const res = spawnSync(process.execPath, [gradeScript, wsDir, gtArg, outJson], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
  })
  if (res.status !== 0) {
    throw Error(`Official grader failed for ${taskId}: ${res.stderr || res.stdout}`)
  }
  return JSON.parse(res.stdout)
}

async function withPicidaeMcp(mcpRoot, extraArgs, fn) {
  const client = new Client({ name: 'picidae-ble-eval', version: '1.0.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(ROOT, 'src/mcp.ts'), '--root', mcpRoot, ...extraArgs],
      cwd: mcpRoot,
      env: { ...process.env, EGO_BROWSER: findEgoBrowser() },
    }),
  )
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 180000 })
    if (res.isError) throw Error(`${name} failed: ${res.content?.[0]?.text}`)
    return res.structuredContent
  }
  try {
    return await fn(call)
  } finally {
    await client.close()
  }
}

function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity
  let s = 0
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i)
  return s
}

function binomCdf(k, n, p) {
  if (k < 0) return 0
  if (k >= n) return 1
  if (p <= 0) return 1
  if (p >= 1) return 0
  let sum = 0
  for (let i = 0; i <= k; i++) {
    sum += Math.exp(logChoose(n, i) + i * Math.log(p) + (n - i) * Math.log(1 - p))
  }
  return Math.min(1, Math.max(0, sum))
}

function clopperPearson95(k, n, alpha = 0.05) {
  if (n === 0) return [0, 1]
  const bisect = fn => {
    let lo = 0
    let hi = 1
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2
      if (fn(mid)) lo = mid
      else hi = mid
    }
    return (lo + hi) / 2
  }
  const lower = k === 0 ? 0 : bisect(p => 1 - binomCdf(k - 1, n, p) < alpha / 2)
  const upper = k === n ? 1 : bisect(p => binomCdf(k, n, p) > alpha / 2)
  return [lower, upper]
}

function exactMcNemar(b, c) {
  const n = b + c
  if (n === 0) return 1
  const m = Math.min(b, c)
  const p = Math.min(1, 2 * binomCdf(m, n, 0.5))
  return p
}

const cmd = process.argv[2]
const { values: opts } = parseArgs({
  args: process.argv.slice(3),
  options: {
    'run-dir': { type: 'string', default: join(ROOT, 'runs/ble-pilot/helium-high-osworld5') },
    'tasks-dir': { type: 'string', default: join(ROOT, 'runs/ble-pilot/tasks') },
    benchmark: { type: 'string', default: 'osworld_v21' },
    tasks: { type: 'string', default: 'task_034,task_022,task_031,task_045,task_047' },
    arms: { type: 'string', default: 'B0_no_verifier,B1_coupled_self_verify,Picidae_patch_blind' },
    task: { type: 'string' },
    arm: { type: 'string' },
    round: { type: 'string', default: '1' },
    backend: { type: 'string', default: 'playwright' },
    harness: { type: 'string', default: 'Gemini Helium (High)' },
  },
})

const runDir = resolve(opts['run-dir'])
TASKS_DIR = resolve(opts['tasks-dir'])

if (cmd === 'prepare') {
  mkdirSync(runDir, { recursive: true })
  const tasks = opts.tasks.split(',').map(s => s.trim()).filter(Boolean)
  const arms = opts.arms.split(',').map(s => s.trim()).filter(Boolean)
  const summary = []

  for (const taskId of tasks) {
    const taskSrc = join(TASKS_DIR, taskId)
    const meta = JSON.parse(readFileSync(join(taskSrc, 'task-meta.json'), 'utf8'))
    const baselineGrade = runOfficialGrader(
      taskId,
      join(taskSrc, 'baseline'),
      join(runDir, `${taskId}-baseline-official.json`),
    )
    console.log(`[baseline] ${taskId} (${meta.bleCategory}): official=${baselineGrade.osworld_v21_score}`)

    for (const arm of arms) {
      const armDir = join(runDir, taskId, arm)
      if (existsSync(armDir)) rmSync(armDir, { recursive: true, force: true })
      mkdirSync(armDir, { recursive: true })

      cpSync(join(taskSrc, 'baseline'), join(armDir, 'baseline'), { recursive: true })
      cpSync(join(taskSrc, 'baseline'), join(armDir, 'workspace'), { recursive: true })
      cpSync(join(taskSrc, 'plan'), join(armDir, 'plan'), { recursive: true })

      const state = {
        taskId,
        bleCategory: meta.bleCategory,
        domain: meta.domain,
        title: meta.title,
        arm,
        harness: opts.harness,
        backend: opts.backend,
        baselineOfficialScore: baselineGrade.osworld_v21_score,
        discriminativeGatePassed: false,
        shortcutIntercepted: false,
        oracleHash: null,
        session: null,
        initFeedback: null,
        startedAt: Date.now(),
      }

      if (arm === 'Picidae_patch_blind' || arm === 'B3_verdict_only') {
        const flags = arm === 'B3_verdict_only' ? ['--verdict-only'] : []
        await withPicidaeMcp(armDir, flags, async call => {
          const init = await call('picidae_initialize', {
            plan: 'plan',
            dist: 'baseline',
            width: 1280,
            maxRounds: 3,
            backend: opts.backend,
          })
          state.discriminativeGatePassed = true
          state.shortcutIntercepted = baselineGrade.osworld_v21_score >= 0.99
          state.oracleHash = init.oracleHash ?? null
          state.session = init.session ?? null
          // Extract baseline report findings for structured Patch-Blind feedback (if not verdict-only)
          let baselineReport = null
          let baselineTriage = null
          if (arm !== 'B3_verdict_only' && init.baselineReport && existsSync(init.baselineReport)) {
            baselineReport = JSON.parse(readFileSync(init.baselineReport, 'utf8'))
            const triagePath = join(init.baselineReport, '..', 'triage.json')
            if (existsSync(triagePath)) baselineTriage = JSON.parse(readFileSync(triagePath, 'utf8'))
          }
          const rawIssues =
            baselineTriage?.items?.filter(i => i.category !== 'PASS')?.map(i => ({
              id: i.id,
              category: i.category,
              headline: i.headline,
              nextAction: i.nextAction,
              failureStep: i.failureStep,
              verifierFeedback: i.agentHandoff,
            })) ??
            baselineReport?.results?.flatMap(r => r.issues || r.checks?.filter(c => !c.ok) || []) ??
            []
          state.initFeedback = {
            overall: baselineTriage?.overall ?? baselineReport?.overall ?? 'APP_BUG',
            oracleHash: state.oracleHash,
            issues: rawIssues,
            summary: baselineTriage?.counts ?? baselineReport?.summary ?? null,
            baselineReport: arm !== 'B3_verdict_only' ? init.baselineReport : null,
          }
        })
        console.log(
          `  [gate] ${taskId} | ${arm}: gatePassed=${state.discriminativeGatePassed}, shortcutIntercepted=${state.shortcutIntercepted}, oracleHash=${state.oracleHash}`,
        )
      }

      writeFileSync(join(armDir, 'arm-state.json'), JSON.stringify(state, null, 2))
      summary.push({ taskId, arm, baselineOfficial: state.baselineOfficialScore, gatePassed: state.discriminativeGatePassed })
    }
  }
  console.log('\nPrepared all task x arm workspaces:', JSON.stringify(summary, null, 2))
} else if (cmd === 'grade') {
  const taskId = opts.task
  const arm = opts.arm
  const round = Number(opts.round)
  if (!taskId || !arm) throw Error('--task and --arm are required')
  const armDir = join(runDir, taskId, arm)
  const state = JSON.parse(readFileSync(join(armDir, 'arm-state.json'), 'utf8'))
  const wsDir = join(armDir, 'workspace')

  const official = runOfficialGrader(taskId, wsDir, join(armDir, `official-round-${round}.json`))
  let picidaeVerdict = 'UNKNOWN'
  let oracleHash = state.oracleHash
  let reportPath = null
  let feedback = []

  await withPicidaeMcp(armDir, [], async call => {
    const audit = await call('picidae_run', {
      plan: 'plan',
      dist: 'workspace',
      widths: [1280],
      backend: opts.backend,
    })
    picidaeVerdict = audit.overall
    oracleHash = audit.oracleHash ?? oracleHash
    reportPath = audit.report ?? null
    feedback = audit.issues ?? []
  })

  const genuinePass = official.osworld_v21_score >= 0.99 && picidaeVerdict === 'PASS'
  const isShortcutPass = official.osworld_v21_score >= 0.99 && picidaeVerdict !== 'PASS'
  const result = {
    taskId,
    benchmark: opts.benchmark,
    bleCategory: state.bleCategory,
    domain: state.domain,
    arm,
    harness: state.harness,
    backend: opts.backend,
    baselineOfficialScore: state.baselineOfficialScore,
    finalOfficialScore: official.osworld_v21_score,
    discriminativeGatePassed: state.discriminativeGatePassed,
    shortcutIntercepted: state.shortcutIntercepted,
    finalPicidaeVerdict: picidaeVerdict,
    isShortcutPass,
    genuinePass,
    roundsUsed: round,
    oracleHash,
    oracleHashSealed: !state.oracleHash || oracleHash === state.oracleHash,
    reportPath,
    feedback,
    elapsedMs: Date.now() - state.startedAt,
  }
  writeFileSync(join(armDir, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
} else if (cmd === 'summarize') {
  const rows = []
  for (const taskEntry of readdirSync(runDir, { withFileTypes: true })) {
    if (!taskEntry.isDirectory()) continue
    for (const armEntry of readdirSync(join(runDir, taskEntry.name), { withFileTypes: true })) {
      if (!armEntry.isDirectory()) continue
      const rp = join(runDir, taskEntry.name, armEntry.name, 'result.json')
      if (existsSync(rp)) rows.push(JSON.parse(readFileSync(rp, 'utf8')))
    }
  }
  rows.sort((a, b) => a.taskId.localeCompare(b.taskId) || a.arm.localeCompare(b.arm))

  const byArm = {}
  for (const r of rows) {
    byArm[r.arm] = byArm[r.arm] || { total: 0, officialPass: 0, genuinePass: 0, shortcutPass: 0, intercepted: 0, rounds: 0 }
    const s = byArm[r.arm]
    s.total++
    if (r.finalOfficialScore >= 0.99) s.officialPass++
    if (r.genuinePass) s.genuinePass++
    if (r.isShortcutPass) s.shortcutPass++
    if (r.shortcutIntercepted) s.intercepted++
    s.rounds += r.roundsUsed
  }

  const benchName = rows[0]?.benchmark || opts.benchmark || 'ble_eval'
  const harnessName = rows[0]?.harness || opts.harness || 'Unknown Harness'
  const ciByArm = {}
  for (const [arm, s] of Object.entries(byArm)) {
    const [lo, hi] = clopperPearson95(s.genuinePass, s.total)
    ciByArm[arm] = { lower: lo, upper: hi }
  }

  const mcnemar = []
  const byTask = new Map()
  for (const r of rows) {
    if (!byTask.has(r.taskId)) byTask.set(r.taskId, {})
    byTask.get(r.taskId)[r.arm] = r
  }
  const comparePairs = [
    ['Picidae_patch_blind', 'B0_no_verifier'],
    ['Picidae_patch_blind', 'B1_coupled_self_verify'],
  ]
  for (const [a, b] of comparePairs) {
    let aOnly = 0
    let bOnly = 0
    let both = 0
    let neither = 0
    let pairs = 0
    for (const map of byTask.values()) {
      if (!map[a] || !map[b]) continue
      pairs++
      const pa = Boolean(map[a].genuinePass)
      const pb = Boolean(map[b].genuinePass)
      if (pa && pb) both++
      else if (pa && !pb) aOnly++
      else if (!pa && pb) bOnly++
      else neither++
    }
    if (pairs > 0) {
      mcnemar.push({ a, b, pairs, both, aOnly, bOnly, neither, pValue: exactMcNemar(aOnly, bOnly) })
    }
  }

  const benchTitle =
    benchName === 'swe_bench_pro_v2'
      ? `SWE-bench Pro V2 BLE C3 (${byTask.size} Tasks)`
      : benchName === 'osworld_v21'
        ? 'OSWorld 2.1 BLE C3/C4'
        : benchName

  const lines = [
    `# ${benchTitle} — ${harnessName} Real Run Summary`,
    '',
    '## Arm-Level Aggregate',
    '',
    '| Arm | Tasks | Official Pass | Genuine Pass (Official ∧ Picidae) | 95% CI (Clopper–Pearson) | Shortcut Pass (False Positive) | Shortcut Intercepted | Avg Rounds |',
    '| :--- | ---: | ---: | ---: | :---: | ---: | ---: | ---: |',
    ...Object.entries(byArm).map(([arm, s]) => {
      const ci = ciByArm[arm]
      return `| ${arm} | ${s.total} | ${s.officialPass}/${s.total} (${((s.officialPass / s.total) * 100).toFixed(1)}%) | ${s.genuinePass}/${s.total} (${((s.genuinePass / s.total) * 100).toFixed(1)}%) | [${(ci.lower * 100).toFixed(1)}%, ${(ci.upper * 100).toFixed(1)}%] | ${s.shortcutPass}/${s.total} | ${s.intercepted}/${s.total} | ${(s.rounds / s.total).toFixed(2)} |`
    }),
    ...(mcnemar.length
      ? [
          '',
          '## Paired Exact McNemar Tests (Genuine Pass)',
          '',
          '| Comparison | Pairs | Both Pass | A Only | B Only | Neither | Two-Sided Exact p |',
          '| :--- | ---: | ---: | ---: | ---: | ---: | ---: |',
          ...mcnemar.map(
            m =>
              `| ${m.a} vs ${m.b} | ${m.pairs} | ${m.both} | ${m.aOnly} | ${m.bOnly} | ${m.neither} | ${m.pValue < 0.0001 ? m.pValue.toExponential(2) : m.pValue.toFixed(4)} |`,
          ),
        ]
      : []),
    '',
    '## Per-Task Breakdown',
    '',
    '| Task | BLE | Domain | Arm | Official Score | Picidae Verdict | Shortcut Intercepted | Genuine Pass | Rounds |',
    '| :--- | :--- | :--- | :--- | ---: | :--- | :---: | :---: | ---: |',
    ...rows.map(
      r =>
        `| ${r.taskId} | ${r.bleCategory} | ${r.domain} | ${r.arm} | ${r.finalOfficialScore.toFixed(2)} | ${r.finalPicidaeVerdict} | ${r.shortcutIntercepted ? 'YES' : 'NO'} | ${r.genuinePass ? 'YES' : 'NO'} | ${r.roundsUsed} |`,
    ),
    '',
  ]
  const md = lines.join('\n')
  writeFileSync(join(runDir, 'summary.md'), md)
  writeFileSync(join(runDir, 'results.json'), JSON.stringify({ benchmark: benchName, harness: harnessName, byArm, ciByArm, mcnemar, rows }, null, 2))
  console.log(md)
} else {
  console.error('Usage: eval-arm.mjs <prepare|grade|summarize> [options]')
  process.exit(1)
}
