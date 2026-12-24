#!/usr/bin/env node
/**
 * Prepares isolated, leak-free workspaces for all 15 Pilot tasks (10 CUA-SWE Web + 5 SWE-bench_Multimodal).
 * - Strips `verifiers/` from every agent workspace so ZERO agents can peek at official grading scripts.
 * - Pre-installs dependencies once per task template, then clones clean arm directories:
 *   code_only/, coupled_cua/, picidae_rsi_c1/, picidae_rsi_c2/
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'evals/pilot/manifest.json'), 'utf8'))
const CUA_SWE_WEB_DIR = join(ROOT, 'runs/pilot-datasets/cua-swe/dataset/web/tasks')
const SWE_MM_FILE = join(ROOT, 'runs/pilot-datasets/swe-mm-dev-2.json')
const WORK_ROOT = join(ROOT, 'runs/pilot-workspaces')
const REPO_CACHE = join(ROOT, 'runs/pilot-datasets/repo-cache')

const ARMS = ['code_only', 'coupled_cua', 'picidae_rsi_c1', 'picidae_rsi_c2']

function run(cmd, args, cwd, label) {
  const isWinNpm = process.platform === 'win32' && ['npm', 'npx'].includes(cmd)
  const res = spawnSync(isWinNpm ? `${cmd}.cmd` : cmd, args, {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe',
    timeout: 240000,
    shell: isWinNpm,
  })
  if (res.status !== 0) {
    throw Error(`${label} failed (${cmd} ${args.join(' ')}):\n${(res.stderr || res.stdout || '').slice(-1500)}`)
  }
  return res.stdout
}

function parseTaskYaml(yamlText) {
  const id = (yamlText.match(/^id:\s*(.+)$/m) || [])[1]?.trim() || ''
  const type = (yamlText.match(/^type:\s*(.+)$/m) || [])[1]?.trim() || ''
  const difficulty = (yamlText.match(/^difficulty:\s*(.+)$/m) || [])[1]?.trim() || ''
  const startUrl = (yamlText.match(/start_url:\s*['"]?(https?:\/\/[^\s,'"}]+)['"]?/m) || [])[1]?.trim() || 'http://127.0.0.1:4173'
  const viewport = (yamlText.match(/viewport_or_device:\s*(.+)$/m) || [])[1]?.trim() || 'desktop-1280x720'

  // Extract instruction (quoted single-line or plain single-line)
  let instruction = ''
  const instMatch = yamlText.match(/^instruction:\s*(.+)$/m)
  if (instMatch) {
    instruction = instMatch[1].trim().replace(/^["']|["']$/g, '')
  }

  // Extract launch command(s)
  let launch = 'npm run dev'
  const inlineLaunch = yamlText.match(/launch:\s*\[([^\]]+)\]/)
  if (inlineLaunch) {
    launch = inlineLaunch[1].trim().replace(/^["']|["']$/g, '')
  } else {
    const blockLaunch = yamlText.match(/launch:\s*\n\s*-\s*(.+)/)
    if (blockLaunch) launch = blockLaunch[1].trim().replace(/^["']|["']$/g, '')
  }

  // Extract build and ui verifiers
  const extractList = key => {
    const inline = yamlText.match(new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`))
    if (inline) {
      return inline[1]
        .split(',')
        .map(s => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean)
    }
    const block = yamlText.match(new RegExp(`${key}:\\s*\\n((?:\\s+-\\s+.+\\n?)+)`))
    if (block) {
      return block[1]
        .split('\n')
        .map(l => l.replace(/^\s*-\s*/, '').trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean)
    }
    return []
  }

  return {
    id,
    type,
    difficulty,
    instruction,
    startUrl,
    viewport,
    launch,
    buildVerifiers: extractList('build'),
    uiVerifiers: extractList('ui'),
  }
}

function copyWithJunctionNodeModules(templateDir, destDir, stripVerifiers) {
  if (existsSync(destDir)) rmSync(destDir, { recursive: true, force: true })
  const nmPrefix = join(templateDir, 'node_modules')
  cpSync(templateDir, destDir, {
    recursive: true,
    dereference: true,
    filter: src => {
      if (src === nmPrefix || src.startsWith(nmPrefix + '\\') || src.startsWith(nmPrefix + '/')) return false
      if (stripVerifiers && (src.endsWith('\\verifiers') || src.endsWith('/verifiers'))) return false
      return true
    },
  })
  if (existsSync(nmPrefix)) {
    symlinkSync(nmPrefix, join(destDir, 'node_modules'), 'junction')
  }
}

function initGitRepo(dir) {
  if (existsSync(join(dir, '.git'))) rmSync(join(dir, '.git'), { recursive: true, force: true })
  const gi = join(dir, '.gitignore')
  const existing = existsSync(gi) ? readFileSync(gi, 'utf8') : ''
  if (!existing.includes('node_modules')) appendFileSync(gi, '\nnode_modules/\n')
  run('git', ['init', '-q'], dir, 'git init')
  run('git', ['config', 'user.email', 'pilot@picidae.local'], dir, 'git config email')
  run('git', ['config', 'user.name', 'Picidae Pilot'], dir, 'git config name')
  run('git', ['add', '-A'], dir, 'git add')
  run('git', ['commit', '-q', '-m', 'baseline buggy snapshot'], dir, 'git commit')
}

function ensureCleanArmCopies(taskWorkDir, templateDir) {
  for (const arm of ARMS) {
    const armDir = join(taskWorkDir, arm)
    copyWithJunctionNodeModules(templateDir, armDir, true)
    const vDir = join(armDir, 'verifiers')
    if (existsSync(vDir)) rmSync(vDir, { recursive: true, force: true })
    initGitRepo(armDir)
  }
}

mkdirSync(WORK_ROOT, { recursive: true })
mkdirSync(REPO_CACHE, { recursive: true })

const preparedTasks = []

// 1. Prepare 10 CUA-SWE (Web) tasks
for (const taskId of MANIFEST.cuaSweWebTasks) {
  const srcTaskDir = join(CUA_SWE_WEB_DIR, taskId)
  const yamlText = readFileSync(join(srcTaskDir, 'task.yaml'), 'utf8')
  const meta = parseTaskYaml(yamlText)
  const taskWorkDir = join(WORK_ROOT, taskId)
  const templateDir = join(taskWorkDir, 'template')
  mkdirSync(taskWorkDir, { recursive: true })

  if (!existsSync(join(templateDir, 'node_modules'))) {
    if (existsSync(templateDir)) rmSync(templateDir, { recursive: true, force: true })
    cpSync(join(srcTaskDir, 'repo'), templateDir, { recursive: true })
    console.log(`[CUA-SWE] Installing deps for ${taskId}...`)
    try {
      run('npm', ['ci', '--no-audit', '--no-fund'], templateDir, `npm ci ${taskId}`)
    } catch {
      run('npm', ['install', '--no-audit', '--no-fund'], templateDir, `npm install ${taskId}`)
    }
  } else {
    console.log(`[CUA-SWE] Reusing cached template for ${taskId}`)
  }

  ensureCleanArmCopies(taskWorkDir, templateDir)
  preparedTasks.push({
    id: taskId,
    benchmark: 'cua-swe-web',
    type: meta.type,
    difficulty: meta.difficulty,
    instruction: meta.instruction,
    startUrl: meta.startUrl,
    viewport: meta.viewport,
    launch: meta.launch,
    buildVerifiers: meta.buildVerifiers,
    uiVerifiers: meta.uiVerifiers,
    templateDir,
    sourceVerifiersDir: join(srcTaskDir, 'repo', 'verifiers'),
    workspaces: Object.fromEntries(ARMS.map(a => [a, join(taskWorkDir, a)])),
  })
}

// 2. Prepare 5 SWE-bench_Multimodal tasks
const sweRows = JSON.parse(readFileSync(SWE_MM_FILE, 'utf8')).rows.map(r => r.row)
const sweById = new Map(sweRows.map(r => [r.instance_id, r]))

for (const instanceId of MANIFEST.sweMultimodalTasks) {
  const row = sweById.get(instanceId)
  if (!row) throw Error(`Missing SWE-MM task ${instanceId} in ${SWE_MM_FILE}`)
  const repoSlug = row.repo.replace('/', '__')
  const cachedRepo = join(REPO_CACHE, repoSlug)
  if (!existsSync(cachedRepo)) {
    console.log(`[SWE-MM] Cloning ${row.repo}...`)
    run('git', ['clone', `https://github.com/${row.repo}.git`, cachedRepo], REPO_CACHE, `clone ${row.repo}`)
  }

  const taskWorkDir = join(WORK_ROOT, instanceId)
  const templateDir = join(taskWorkDir, 'template')
  mkdirSync(taskWorkDir, { recursive: true })

  if (!existsSync(join(templateDir, 'node_modules'))) {
    if (existsSync(templateDir)) rmSync(templateDir, { recursive: true, force: true })
    cpSync(cachedRepo, templateDir, { recursive: true })
    run('git', ['checkout', '-q', '-f', row.base_commit], templateDir, `checkout ${instanceId}`)
    console.log(`[SWE-MM] Installing deps for ${instanceId}...`)
    try {
      run('npm', ['ci', '--no-audit', '--no-fund', '--legacy-peer-deps'], templateDir, `npm ci ${instanceId}`)
    } catch {
      run('npm', ['install', '--no-audit', '--no-fund', '--legacy-peer-deps'], templateDir, `npm install ${instanceId}`)
    }
  } else {
    console.log(`[SWE-MM] Reusing cached template for ${instanceId}`)
  }

  // Store test_patch strictly OUTSIDE agent workspaces
  const evalMetaDir = join(taskWorkDir, '.official-eval')
  mkdirSync(evalMetaDir, { recursive: true })
  writeFileSync(join(evalMetaDir, 'test.patch'), row.test_patch || '')
  writeFileSync(join(evalMetaDir, 'gold.patch'), row.patch || '')
  writeFileSync(
    join(evalMetaDir, 'meta.json'),
    JSON.stringify(
      {
        instance_id: row.instance_id,
        repo: row.repo,
        base_commit: row.base_commit,
        FAIL_TO_PASS: row.FAIL_TO_PASS,
        PASS_TO_PASS: row.PASS_TO_PASS,
      },
      null,
      2,
    ),
  )

  for (const arm of ARMS) {
    const armDir = join(taskWorkDir, arm)
    copyWithJunctionNodeModules(templateDir, armDir, false)
    run('git', ['checkout', '-q', '-f', row.base_commit], armDir, `checkout ${arm}`)
  }

  preparedTasks.push({
    id: instanceId,
    benchmark: 'swe-bench-multimodal',
    repo: row.repo,
    baseCommit: row.base_commit,
    instruction: row.problem_statement,
    evalMetaDir,
    templateDir,
    workspaces: Object.fromEntries(ARMS.map(a => [a, join(taskWorkDir, a)])),
  })
}

const outManifest = join(WORK_ROOT, 'prepared-tasks.json')
writeFileSync(outManifest, JSON.stringify({ preparedAt: new Date().toISOString(), tasks: preparedTasks }, null, 2))
console.log(`\nPrepared ${preparedTasks.length} Pilot tasks -> ${outManifest}`)
