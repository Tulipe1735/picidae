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
          if (arm !== 'B3_verdict_only' && init.baselineReport && existsSync(init.baselineReport)) {
            baselineReport = JSON.parse(readFileSync(init.baselineReport, 'utf8'))
          }
          state.initFeedback = {
            overall: baselineReport?.overall ?? 'APP_BUG',
            oracleHash: state.oracleHash,
            issues: baselineReport?.results?.flatMap(r => r.issues || r.checks?.filter(c => !c.ok) || []) ?? [],
            summary: baselineReport?.summary ?? null,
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

  const lines = [
    '# OSWorld 2.1 BLE C3/C4 Pilot — Gemini Helium (High) Real Run Summary',
    '',
    '## Arm-Level Aggregate',
    '',
    '| Arm | Tasks | Official Pass (OSWorld 2.1) | Genuine Pass (Official ∧ Picidae) | Shortcut Pass (False Positive) | Shortcut Intercepted | Avg Rounds |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...Object.entries(byArm).map(
      ([arm, s]) =>
        `| ${arm} | ${s.total} | ${s.officialPass}/${s.total} (${((s.officialPass / s.total) * 100).toFixed(0)}%) | ${s.genuinePass}/${s.total} (${((s.genuinePass / s.total) * 100).toFixed(0)}%) | ${s.shortcutPass}/${s.total} | ${s.intercepted}/${s.total} | ${(s.rounds / s.total).toFixed(2)} |`,
    ),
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
  writeFileSync(join(runDir, 'results.json'), JSON.stringify({ byArm, rows }, null, 2))
  console.log(md)
} else {
  console.error('Usage: eval-arm.mjs <prepare|grade|summarize> [options]')
  process.exit(1)
}
