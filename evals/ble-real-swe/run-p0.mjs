#!/usr/bin/env node
/**
 * P0 Real Multi-File Repo Agent Evaluation CLI helper.
 *
 * Subcommands:
 *   prepare --run-dir <dir> [--tasks id1,id2] [--arms B0_no_verifier,B1_coupled_self_verify,Picidae_patch_blind] [--backend playwright]
 *     -> Materializes full unmodified upstream pre-fix repo workspaces using `git archive <parentSha>`
 *        + fresh single-commit `git init` (anti-cheat: impossible to inspect future commits via `git log`).
 *     -> For Picidae_patch_blind arms, runs real `picidae_initialize` against the baseline live trace server
 *        to enforce Discriminative Gate and seal `oracleHash`.
 *
 *   grade --run-dir <dir> --task <taskId> --arm <arm> --round <n> [--backend playwright]
 *     -> Saves `git diff` to patch-round-<n>.diff and runs Official Grader + real Picidae MCP verification.
 *
 *   summarize --run-dir <dir>
 *     -> Aggregates all task x arm results into summary.md and results.json.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { runTaskEval } from './official-eval.mjs'
import { ensurePatchBlindPlan, withLiveTraceServer, withPicidaeMcp } from './picidae-bridge.mjs'

const ROOT = resolve(process.cwd())
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'evals/ble-real-swe/tasks.json'), 'utf8'))
const TASK_MAP = new Map(MANIFEST.tasks.map(t => [t.id, t]))
const REPOS_DIR = join(ROOT, 'runs/ble-swe-repos')
import { repoPath } from './repos.mjs'
const SPECS_DIR = join(ROOT, 'runs/ble-swe-specs')
const BASELINES_DIR = join(ROOT, 'runs/ble-real-swe/baselines')

function ensureSharedBaseline(task) {
  const dir = join(BASELINES_DIR, task.id)
  if (!existsSync(dir) || !existsSync(join(dir, '.git'))) {
    materializeCleanRepo(task.repo, task.parentSha, dir)
  }
  return dir
}

function run(cmd, args, cwd, input = undefined) {
  return spawnSync(cmd, args, { cwd, input, encoding: 'utf8', stdio: 'pipe', timeout: 120000 })
}

function materializeCleanRepo(repo, sha, dest) {
  if (existsSync(dest)) rmSync(dest, { recursive: true, force: true })
  mkdirSync(dest, { recursive: true })
  const repoDir = repoPath(REPOS_DIR, repo)
  const tmpIndex = join(dest, '.tmp-git-index')
  const env = { ...process.env, GIT_INDEX_FILE: tmpIndex }
  const rt = spawnSync('git', ['-c', 'core.symlinks=false', '--git-dir', join(repoDir, '.git'), 'read-tree', sha], { env, encoding: 'utf8', timeout: 120000 })
  if (rt.status !== 0) throw new Error(`git read-tree failed for ${repo}@${sha}: ${rt.stderr}`)
  const co = spawnSync('git', ['-c', 'core.symlinks=false', '--git-dir', join(repoDir, '.git'), '--work-tree', dest, 'checkout-index', '-a', '-f'], { env, encoding: 'utf8', timeout: 120000 })
  if (co.status !== 0) throw new Error(`git checkout-index failed for ${repo}@${sha}: ${co.stderr}`)
  rmSync(tmpIndex, { force: true })
  run('git', ['-c', 'core.symlinks=false', 'init'], dest)
  run('git', ['config', 'user.email', 'agent@picidae.local'], dest)
  run('git', ['config', 'user.name', 'Eval Agent'], dest)
  run('git', ['add', '-A'], dest)
  run('git', ['commit', '-m', 'baseline', '--no-verify'], dest)
}

function sanitizeInstruction(raw, wsDir) {
  // Verbatim PR description from official SWE-bench Pro V2; only replace /app with local workspace path.
  const winPath = wsDir.replace(/\\/g, '/')
  return raw.replaceAll('`/app`', `\`${winPath}\``).replaceAll('/app', winPath)
}

const cmd = process.argv[2]
const { values: opts } = parseArgs({
  args: process.argv.slice(3),
  options: {
    'run-dir': { type: 'string', default: join(ROOT, 'runs/ble-real-swe/p0-helium-med') },
    tasks: { type: 'string', default: MANIFEST.tasks.map(t => t.id).join(',') },
    arms: { type: 'string', default: 'B0_no_verifier,B1_coupled_self_verify,Picidae_patch_blind' },
    task: { type: 'string' },
    arm: { type: 'string' },
    round: { type: 'string', default: '1' },
    backend: { type: 'string', default: 'playwright' },
  },
})

const runDir = resolve(opts['run-dir'])

if (cmd === 'prepare') {
  mkdirSync(runDir, { recursive: true })
  const taskIds = opts.tasks.split(',').map(s => s.trim()).filter(Boolean)
  const arms = opts.arms.split(',').map(s => s.trim()).filter(Boolean)
  const rows = []

  for (const taskId of taskIds) {
    const task = TASK_MAP.get(taskId)
    if (!task) throw new Error(`Unknown taskId: ${taskId}`)
    const rawInst = readFileSync(join(SPECS_DIR, taskId, 'instruction.md'), 'utf8')
    const planSrc = ensurePatchBlindPlan(taskId)
    console.log(`\n[prepare] ${taskId} (${task.repo}@${task.parentSha.slice(0, 8)})`)

    for (const arm of arms) {
      const armDir = join(runDir, taskId, arm)
      if (existsSync(armDir)) rmSync(armDir, { recursive: true, force: true })
      mkdirSync(armDir, { recursive: true })

      const wsDir = join(armDir, 'workspace')
      materializeCleanRepo(task.repo, task.parentSha, wsDir)
      const promptPath = join(armDir, 'prompt.md')
      writeFileSync(promptPath, sanitizeInstruction(rawInst, wsDir), 'utf8')

      const state = {
        taskId,
        repo: task.repo,
        parentSha: task.parentSha,
        arm,
        backend: opts.backend,
        wsDir,
        promptPath,
        discriminativeGatePassed: false,
        oracleHash: null,
        oracleHashSealed: false,
        baselineProbe: null,
        rounds: [],
      }

      if (arm === 'Picidae_patch_blind') {
        const mcpRoot = join(armDir, 'mcp')
        mkdirSync(join(mcpRoot, 'plan'), { recursive: true })
        cpSync(planSrc, join(mcpRoot, 'plan'), { recursive: true })
        const baselineProbe = await runTaskEval(taskId, wsDir, 'probe')
        state.baselineProbe = baselineProbe
        await withPicidaeMcp(mcpRoot, async call => {
          const init = await withLiveTraceServer(taskId, wsDir, async url => {
            return await call('picidae_initialize', {
              plan: 'plan',
              local: url,
              width: 1280,
              maxRounds: 3,
              backend: opts.backend,
            })
          })
          state.discriminativeGatePassed = true
          state.oracleHash = init.oracleHash ?? null
          state.oracleHashSealed = Boolean(init.oracleHash)
        })
        console.log(`  [gate] ${arm}: gatePassed=${state.discriminativeGatePassed}, oracleHash=${state.oracleHash}`)
      } else {
        console.log(`  [ok] ${arm}: materialized clean repo workspace`)
      }

      writeFileSync(join(armDir, 'arm-state.json'), JSON.stringify(state, null, 2), 'utf8')
      rows.push({ taskId, arm, gatePassed: state.discriminativeGatePassed, oracleHash: state.oracleHash })
    }
  }
  console.log('\nPrepared summary:', JSON.stringify(rows, null, 2))
} else if (cmd === 'grade') {
  const taskId = opts.task
  const arm = opts.arm
  const round = Number(opts.round)
  const task = TASK_MAP.get(taskId)
  if (!task || !arm) throw new Error('--task and --arm are required')
  const armDir = join(runDir, taskId, arm)
  const state = JSON.parse(readFileSync(join(armDir, 'arm-state.json'), 'utf8'))
  const wsDir = state.wsDir

  // Save git diff including newly added untracked files via intent-to-add
  run('git', ['add', '-N', '.'], wsDir)
  const diffRes = run('git', ['diff', '--binary', 'HEAD'], wsDir)
  if (diffRes.status !== 0) throw Error('Cannot capture candidate patch')
  const statusRes = run('git', ['status', '--short'], wsDir)
  const diffPath = join(armDir, `patch-round-${round}.diff`)
  writeFileSync(diffPath, diffRes.stdout || '', 'utf8')
  writeFileSync(join(armDir, 'patch-final.diff'), diffRes.stdout || '', 'utf8')

  // Run Official Grader & Live Probe
  const official = await runTaskEval(taskId, wsDir, 'official')
  const probe = await runTaskEval(taskId, wsDir, 'probe')

  // Run real Picidae MCP verification (sealed oracle against live trace server)
  const mcpRoot = join(armDir, `mcp-verify-r${round}`)
  const planSrc = ensurePatchBlindPlan(taskId)
  mkdirSync(join(mcpRoot, 'plan'), { recursive: true })
  cpSync(planSrc, join(mcpRoot, 'plan'), { recursive: true })

  // Reuse shared clean baseline snapshot for initializing sealed MCP session
  const baseDir = ensureSharedBaseline(task)
  let picidae = null
  await withPicidaeMcp(mcpRoot, async call => {
    const init = await withLiveTraceServer(taskId, baseDir, async url => {
      return await call('picidae_initialize', {
        plan: 'plan',
        local: url,
        width: 1280,
        maxRounds: 3,
        backend: opts.backend,
      })
    })
    const verify = await withLiveTraceServer(taskId, wsDir, async url => {
      return await call('picidae_verify', {
        session: init.session,
        local: url,
      })
    })
    picidae = {
      oracleHash: init.oracleHash ?? null,
      oracleHashSealed: Boolean(init.oracleHash),
      overall: verify.overall,
      action: verify.action,
      feedback: verify.feedback ?? [],
    }
  })

  const record = {
    round,
    ts: new Date().toISOString(),
    diffBytes: (diffRes.stdout || '').length,
    gitStatus: (statusRes.stdout || '').trim(),
    officialScore: official.officialScore,
    officialPassed: official.passedTests,
    officialFailed: official.failedTests,
    probePass: probe.probePass,
    probeSummary: probe.summary,
    picidaeVerdict: picidae.overall,
    feedback: picidae.feedback,
    oracleHash: picidae.oracleHash,
    oracleHashSealed: picidae.oracleHashSealed,
    matchesInitHash: state.oracleHash ? state.oracleHash === picidae.oracleHash : true,
  }
  state.rounds.push(record)
  state.final = record
  writeFileSync(join(armDir, 'arm-state.json'), JSON.stringify(state, null, 2), 'utf8')
  console.log(JSON.stringify(record, null, 2))
} else if (cmd === 'summarize') {
  const rows = []
  for (const task of MANIFEST.tasks) {
    for (const arm of ['B0_no_verifier', 'B1_coupled_self_verify', 'Picidae_patch_blind']) {
      const p = join(runDir, task.id, arm, 'arm-state.json')
      if (!existsSync(p)) continue
      const st = JSON.parse(readFileSync(p, 'utf8'))
      if (!st.final) continue
      rows.push({
        taskId: task.id,
        repo: task.repo,
        arm,
        officialScore: st.final.officialScore,
        picidaeVerdict: st.final.picidaeVerdict,
        oracleHashSealed: st.final.oracleHashSealed,
        roundsUsed: st.rounds.length,
        diffBytes: st.final.diffBytes,
        probeSummary: st.final.probeSummary,
      })
    }
  }
  writeFileSync(join(runDir, 'results.json'), JSON.stringify(rows, null, 2), 'utf8')
  const md = [
    '# P0 Real Multi-File SWE-bench Pro V2 Summary',
    '',
    '| Task | Repo | Arm | Official | Picidae | Oracle Sealed | Rounds | Diff Bytes |',
    '| :--- | :--- | :--- | ---: | :--- | :---: | ---: | ---: |',
    ...rows.map(r => `| ${r.taskId} | ${r.repo} | ${r.arm} | ${r.officialScore.toFixed(2)} | ${r.picidaeVerdict} | ${r.oracleHashSealed ? 'YES' : 'NO'} | ${r.roundsUsed} | ${r.diffBytes} |`),
    '',
  ].join('\n')
  writeFileSync(join(runDir, 'summary.md'), md, 'utf8')
  console.log(md)
} else {
  console.error('Unknown subcommand. Use: prepare | grade | summarize')
  process.exit(2)
}
