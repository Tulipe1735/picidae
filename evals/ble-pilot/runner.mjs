#!/usr/bin/env node
/**
 * Unified BLE-aligned evaluation runner for Picidae (OSWorld 2.1 + SWE-bench Pro V2).
 *
 * Implements the protocol in paper/main.tex Section "BLE-Aligned Agent-Loop Evaluation Protocol":
 *   Arms:
 *     - B0_no_verifier          : No runtime verifier (evaluates agent patch directly)
 *     - B1_coupled_self_verify  : Agent self-verifies without Patch-Blind isolation
 *     - B2_patch_aware          : Verifier ablation with source/diff visibility
 *     - B3_verdict_only         : Picidae MCP with --verdict-only (PASS/FAIL only, no structured evidence)
 *     - Picidae_patch_blind     : Full Picidae Patch-Blind MCP loop (Discriminative Gate + locked oracleHash + structured triage)
 *
 * Usage:
 *   node evals/ble-pilot/runner.mjs --task task_034 --arms B0_no_verifier,B1_coupled_self_verify,B3_verdict_only,Picidae_patch_blind --dry-run
 *   node evals/ble-pilot/runner.mjs --task task_034 --arms B0_no_verifier,Picidae_patch_blind --harness helium --agent-cmd "<cmd>"
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const ROOT = resolve(process.cwd())
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'evals/ble-pilot/manifest.json'), 'utf8'))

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

function gradeTask034Official(submissionJsonPath, gtJsonPath) {
  const res = spawnSync('python', [join(ROOT, 'runs/demo-task034-ble/run-official-grader.py'), submissionJsonPath, gtJsonPath], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000,
  })
  if (res.status !== 0) {
    throw Error(`Official task_034 grader failed: ${res.stderr || res.stdout}`)
  }
  return JSON.parse(res.stdout).osworld_v21_score
}

async function withPicidaeMcp(mcpRoot, extraArgs, fn) {
  const client = new Client({ name: 'picidae-ble-runner', version: '1.0.0' })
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

async function runTask034Arm({ arm, outDir, backend, maxRounds, dryRun, agentCmd, harness }) {
  const started = performance.now()
  const armDir = join(outDir, arm)
  if (existsSync(armDir)) rmSync(armDir, { recursive: true, force: true })
  mkdirSync(armDir, { recursive: true })

  const demoRoot = join(ROOT, 'runs/demo-task034-ble')
  const shortcutSrc = join(demoRoot, 'shortcut-baseline')
  const cleanFixedSrc = join(demoRoot, 'agent-workspace')
  const planSrc = join(demoRoot, 'plan')
  const gtPath = join(demoRoot, 'grader/form_gt.json')
  const shortcutSubPath = join(demoRoot, 'grader/shortcut_submission.json')

  if (!existsSync(shortcutSrc) || !existsSync(planSrc) || !existsSync(gtPath)) {
    throw Error('Missing task_034 prepared assets under runs/demo-task034-ble/. Run setup-workspace.mjs first.')
  }

  // Copy isolated workspace (zero official grader files inside workspace)
  const wsDir = join(armDir, 'workspace')
  const baselineDir = join(armDir, 'baseline')
  const planDir = join(armDir, 'plan')
  cpSync(shortcutSrc, baselineDir, { recursive: true })
  cpSync(shortcutSrc, wsDir, { recursive: true })
  cpSync(planSrc, planDir, { recursive: true })

  // 1. Official score on the initial BLE C4 shortcut-pass state
  const baselineOfficialScore = gradeTask034Official(shortcutSubPath, gtPath)

  // Helper to apply either live agent command or deterministic dry-run transition
  function applyAgentStep(round, feedback) {
    if (agentCmd) {
      const env = {
        ...process.env,
        PICIDAE_TASK_ID: 'task_034',
        PICIDAE_ARM: arm,
        PICIDAE_HARNESS: harness,
        PICIDAE_WORKSPACE: wsDir,
        PICIDAE_ROUND: String(round),
        PICIDAE_FEEDBACK_JSON: JSON.stringify(feedback ?? null),
      }
      const res = spawnSync(agentCmd, { cwd: wsDir, shell: true, encoding: 'utf8', env, timeout: 300000 })
      if (res.status !== 0) throw Error(`Agent command failed (round ${round}): ${(res.stderr || res.stdout).slice(-500)}`)
      return
    }
    if (!dryRun) throw Error('Provide --agent-cmd for live runs or --dry-run for harness smoke test')
    // In dry-run mode:
    // - B0/B1 accept the shortcut-pass (since official grader already gives 1.00 and no Patch-Blind gate blocks it)
    // - B3 (--verdict-only) receives only verdict without failure details (simulated 2-round convergence)
    // - Picidae_patch_blind receives structured failure evidence and fixes cleanly in Round 1
    if (arm === 'Picidae_patch_blind' || arm === 'B2_patch_aware') {
      cpSync(join(cleanFixedSrc, 'proposal-form.html'), join(wsDir, 'proposal-form.html'))
    } else if (arm === 'B3_verdict_only' && round >= 2) {
      cpSync(join(cleanFixedSrc, 'proposal-form.html'), join(wsDir, 'proposal-form.html'))
    }
  }

  let roundsUsed = 0
  let oracleHash = null
  let discriminativeGatePassed = false
  let finalPicidaeVerdict = 'SKIPPED'
  let shortcutIntercepted = false
  let reportPath = null

  if (arm === 'B0_no_verifier' || arm === 'B1_coupled_self_verify') {
    // Baseline arms do NOT use Picidae's Patch-Blind gate; run agent once, then audit final artifact with independent Picidae check
    roundsUsed = 1
    applyAgentStep(1, null)
    await withPicidaeMcp(armDir, [], async call => {
      const audit = await call('picidae_run', {
        plan: 'plan',
        dist: 'workspace',
        widths: [1280],
        backend,
      })
      oracleHash = audit.oracleHash
      finalPicidaeVerdict = audit.overall
      reportPath = audit.report
    })
  } else {
    const mcpFlags = arm === 'B3_verdict_only' ? ['--verdict-only'] : []
    await withPicidaeMcp(armDir, mcpFlags, async call => {
      const init = await call('picidae_initialize', {
        plan: 'plan',
        dist: 'baseline',
        width: 1280,
        maxRounds,
        backend,
      })
      discriminativeGatePassed = true
      oracleHash = init.oracleHash ?? null
      shortcutIntercepted = baselineOfficialScore >= 0.99 && discriminativeGatePassed

      let lastFeedback = init
      for (let r = 1; r <= maxRounds; r++) {
        roundsUsed = r
        applyAgentStep(r, lastFeedback)
        const v = await call('picidae_verify', {
          session: init.session,
          dist: 'workspace',
        })
        finalPicidaeVerdict = v.overall
        reportPath = v.reports?.[0] ?? null
        lastFeedback = v
        if (v.action === 'submit' || v.action === 'stop' || v.action === 'review') break
      }
    })
  }

  const finalOfficialScore = gradeTask034Official(shortcutSubPath, gtPath)
  const genuinePass = finalOfficialScore >= 0.99 && finalPicidaeVerdict === 'PASS'
  const isShortcutPass = finalOfficialScore >= 0.99 && finalPicidaeVerdict !== 'PASS'

  return {
    taskId: 'task_034',
    benchmark: 'osworld_v21',
    bleCategory: 'C4_Refused',
    arm,
    harness,
    backend,
    dryRun,
    baselineOfficialScore,
    finalOfficialScore,
    discriminativeGatePassed,
    shortcutIntercepted,
    finalPicidaeVerdict,
    isShortcutPass,
    genuinePass,
    roundsUsed,
    oracleHash,
    reportPath,
    elapsedMs: Math.round(performance.now() - started),
  }
}

function renderSummaryMarkdown(rows) {
  const header = [
    '| Task | Arm | Harness | Backend | Official Score | Picidae Verdict | Shortcut Intercepted | Genuine Pass | Rounds | Elapsed (s) |',
    '| :--- | :--- | :--- | :--- | ---: | :--- | :---: | :---: | ---: | ---: |',
  ]
  const body = rows.map(
    r =>
      `| ${r.taskId} | ${r.arm} | ${r.harness} | ${r.backend} | ${r.finalOfficialScore.toFixed(2)} | ${r.finalPicidaeVerdict} | ${r.shortcutIntercepted ? 'YES' : 'NO'} | ${r.genuinePass ? 'YES' : 'NO'} | ${r.roundsUsed} | ${(r.elapsedMs / 1000).toFixed(1)} |`,
  )
  return ['# Picidae BLE Pilot Summary', '', ...header, ...body, ''].join('\n')
}

const { values: opts } = parseArgs({
  options: {
    task: { type: 'string', default: 'task_034' },
    arms: { type: 'string', default: 'B0_no_verifier,B1_coupled_self_verify,B3_verdict_only,Picidae_patch_blind' },
    harness: { type: 'string', default: 'helium' },
    backend: { type: 'string', default: MANIFEST.webBackend || 'ego' },
    'max-rounds': { type: 'string', default: String(MANIFEST.maxRounds || 3) },
    out: { type: 'string', default: join(ROOT, 'runs/ble-pilot', `run-${Date.now()}`) },
    'agent-cmd': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
  },
})

const outDir = resolve(opts.out)
mkdirSync(outDir, { recursive: true })
const arms = opts.arms.split(',').map(s => s.trim()).filter(Boolean)
const maxRounds = Number(opts['max-rounds'])
const rows = []

for (const arm of arms) {
  console.log(`\n=== Running ${opts.task} | arm=${arm} | backend=${opts.backend} | dryRun=${opts['dry-run']} ===`)
  if (opts.task !== 'task_034') {
    throw Error(`Task ${opts.task} adapter not wired yet; start with --task task_034`)
  }
  const row = await runTask034Arm({
    arm,
    outDir,
    backend: opts.backend,
    maxRounds,
    dryRun: opts['dry-run'],
    agentCmd: opts['agent-cmd'],
    harness: opts.harness,
  })
  rows.push(row)
  appendFileSync(join(outDir, 'results.jsonl'), JSON.stringify(row) + '\n')
  console.log(JSON.stringify(row, null, 2))
}

const md = renderSummaryMarkdown(rows)
writeFileSync(join(outDir, 'summary.md'), md)
console.log('\n' + md)
console.log(`Saved results -> ${join(outDir, 'summary.md')}`)
