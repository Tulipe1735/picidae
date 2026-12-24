#!/usr/bin/env node
/**
 * Official deterministic scorer for the 15-task Pilot (10 CUA-SWE Web + 5 SWE-bench_Multimodal).
 * For each task + arm workspace:
 * - Extracts the agent's patch (`git diff` + untracked src edits)
 * - Copies the clean template (with official `verifiers/` restored) to a fresh scoring directory
 * - Applies the agent's edits and runs the official deterministic verifier(s)
 * - Outputs a machine-readable JSON summary (`runs/pilot-results/scores.json`)
 */
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const ROOT = resolve(process.cwd())
const WORK_ROOT = join(ROOT, 'runs/pilot-workspaces')
const RESULTS_DIR = join(ROOT, 'runs/pilot-results')
const PREPARED = JSON.parse(readFileSync(join(WORK_ROOT, 'prepared-tasks.json'), 'utf8'))

function runSync(cmd, args, cwd, timeout = 180000) {
  const isWinShell = process.platform === 'win32'
  return spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout,
    shell: isWinShell,
  })
}

async function waitForUrl(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
      if (res.status < 500) return true
    } catch {
      // retry
    }
    await delay(500)
  }
  return false
}

function killTree(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      child.kill('SIGKILL')
    } catch {
      // ignore
    }
  }
}

function copyWorkspaceForScoring(workspaceDir, templateDir, scoreDir) {
  if (existsSync(scoreDir)) rmSync(scoreDir, { recursive: true, force: true })
  const wsNm = join(workspaceDir, 'node_modules')
  cpSync(workspaceDir, scoreDir, {
    recursive: true,
    dereference: true,
    filter: src => src !== wsNm && !src.startsWith(wsNm + '\\') && !src.startsWith(wsNm + '/'),
  })
  const tplNm = join(templateDir, 'node_modules')
  if (existsSync(tplNm)) {
    symlinkSync(tplNm, join(scoreDir, 'node_modules'), 'junction')
  }
}

async function scoreCuaSweTask(task, armName, workspaceDir, scoreParentDir) {
  const scoreDir = join(scoreParentDir, 'repo')
  if (existsSync(scoreParentDir)) rmSync(scoreParentDir, { recursive: true, force: true })
  mkdirSync(scoreParentDir, { recursive: true })
  copyWorkspaceForScoring(workspaceDir, task.templateDir, scoreDir)
  if (existsSync(task.sourceVerifiersDir)) {
    cpSync(task.sourceVerifiersDir, join(scoreDir, 'verifiers'), { recursive: true })
  }
  const sourceEnvDir = join(task.sourceVerifiersDir, '..', '..', 'env')
  if (existsSync(sourceEnvDir)) {
    cpSync(sourceEnvDir, join(scoreParentDir, 'env'), { recursive: true })
  }

  // 1. Run build verifiers
  for (const buildCmd of task.buildVerifiers || []) {
    const res = runSync(buildCmd, [], scoreDir, 120000)
    if (res.status !== 0) {
      return {
        resolved: false,
        stage: 'build',
        error: (res.stderr || res.stdout || '').slice(-1000),
      }
    }
  }

  // 2. Launch dev/preview server & run official UI verifier(s)
  if (!(task.uiVerifiers || []).length) {
    return { resolved: true, stage: 'build-only', note: 'No UI verifier defined in task.yaml' }
  }

  // Strip redundant leading build step (already executed above) and parse POSIX KEY=VAL prefixes for Windows cmd.exe
  let launchCmd = task.launch.trim().replace(/^npm\s+run\s+build\s*&&\s*/i, '').replaceAll('{service_port}', '4331')
  const extraEnv = {}
  while (true) {
    const m = launchCmd.match(/^([A-Za-z_][A-Za-z0-9_]*)=([^\s]+)\s+([\s\S]+)$/)
    if (!m) break
    extraEnv[m[1]] = m[2].replace(/^["']|["']$/g, '')
    launchCmd = m[3].trim()
  }

  const server = spawn(launchCmd, [], {
    cwd: scoreDir,
    shell: true,
    stdio: 'pipe',
    env: { ...process.env, ...extraEnv },
  })
  let serverLog = ''
  server.stdout?.on('data', d => {
    serverLog += d.toString().slice(-1000)
  })
  server.stderr?.on('data', d => {
    serverLog += d.toString().slice(-1000)
  })

  try {
    const ready = await waitForUrl(task.startUrl, 25000)
    if (!ready) {
      return {
        resolved: false,
        stage: 'launch',
        error: `Server did not become ready at ${task.startUrl}\n${serverLog.slice(-800)}`,
      }
    }
    for (const uiCmd of task.uiVerifiers) {
      const normalizedCmd = process.platform === 'win32' ? uiCmd.replace(/^python3\b/, 'python') : uiCmd
      const res = runSync(normalizedCmd, [], scoreDir, 120000)
      if (res.status !== 0) {
        return {
          resolved: false,
          stage: 'ui_verifier',
          command: normalizedCmd,
          error: (res.stderr || res.stdout || '').slice(-1200),
        }
      }
    }
    return { resolved: true, stage: 'passed' }
  } finally {
    killTree(server)
  }
}

async function scoreSweMultimodalTask(task, armName, workspaceDir, scoreDir) {
  copyWorkspaceForScoring(workspaceDir, task.templateDir, scoreDir)

  // Apply official test.patch onto the agent's patched workspace
  const testPatchPath = join(task.evalMetaDir, 'test.patch')
  const testPatch = readFileSync(testPatchPath, 'utf8')
  if (testPatch.trim()) {
    const apply = runSync('git', ['apply', '--ignore-whitespace', testPatchPath], scoreDir, 30000)
    if (apply.status !== 0) {
      return {
        resolved: false,
        stage: 'apply_test_patch',
        error: (apply.stderr || apply.stdout || '').slice(-1000),
      }
    }
  }

  // Run repo test suite
  const testCmd = task.repo === 'markedjs/marked' ? 'npm test' : 'npm test'
  const res = runSync(testCmd, [], scoreDir, 240000)
  return {
    resolved: res.status === 0,
    stage: res.status === 0 ? 'passed' : 'test_failed',
    error: res.status === 0 ? undefined : (res.stderr || res.stdout || '').slice(-1200),
  }
}

export async function scoreSingle(taskId, armName, customWorkspace) {
  const task = PREPARED.tasks.find(t => t.id === taskId)
  if (!task) throw Error(`Unknown task ${taskId}`)
  const workspaceDir = customWorkspace || task.workspaces[armName]
  const scoreDir = join(RESULTS_DIR, 'scoring-tmp', `${taskId.replace(/[^a-zA-Z0-9._-]/g, '_')}__${armName}`)
  mkdirSync(join(RESULTS_DIR, 'scoring-tmp'), { recursive: true })
  const started = performance.now()
  const outcome =
    task.benchmark === 'cua-swe-web'
      ? await scoreCuaSweTask(task, armName, workspaceDir, scoreDir)
      : await scoreSweMultimodalTask(task, armName, workspaceDir, scoreDir)
  const elapsedMs = Math.round(performance.now() - started)
  try {
    rmSync(scoreDir, { recursive: true, force: true })
  } catch {
    // ignore cleanup error on Windows
  }
  return { taskId, benchmark: task.benchmark, arm: armName, ...outcome, elapsedMs }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'))) {
  const [taskId, armName, customWs] = process.argv.slice(2)
  if (taskId && armName) {
    const res = await scoreSingle(taskId, armName, customWs)
    console.log(JSON.stringify(res, null, 2))
    process.exit(res.resolved ? 0 : 1)
  } else {
    // Score all arms from selections file if present, otherwise default arms
    const selectionsPath = join(RESULTS_DIR, 'pilot-workflow-results.json')
    const selections = existsSync(selectionsPath) ? JSON.parse(readFileSync(selectionsPath, 'utf8')) : null
    const results = []
    for (const task of PREPARED.tasks) {
      for (const arm of ['code_only', 'coupled_cua', 'picidae_rsi']) {
        let ws = task.workspaces[arm]
        if (arm === 'picidae_rsi') {
          const picked = selections?.tasks?.[task.id]?.picidae_rsi?.selectedWorkspace
          ws = picked || task.workspaces.picidae_rsi_c1
        }
        console.log(`Scoring ${task.id} [${arm}]...`)
        const r = await scoreSingle(task.id, arm, ws)
        console.log(`  -> ${r.resolved ? 'RESOLVED' : `FAILED (${r.stage})`}`)
        results.push(r)
      }
    }
    mkdirSync(RESULTS_DIR, { recursive: true })
    const outPath = join(RESULTS_DIR, 'scores.json')
    writeFileSync(outPath, JSON.stringify({ scoredAt: new Date().toISOString(), results }, null, 2))
    console.log(`\nSaved scores -> ${outPath}`)
  }
}
