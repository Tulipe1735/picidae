#!/usr/bin/env node
/**
 * Fetches exact pre-fix parent commits from the 3 real upstream repositories
 * (NodeBB, element-web, openlibrary) into runs/ble-swe-repos/<repo>/
 * and downloads official SWE-bench Pro V2 specs into runs/ble-swe-specs/<taskId>/.
 *
 * Uses shallow single-commit fetches so it is fast and self-contained.
 * Verifies every parentSha exists as a commit object and every spec file is non-empty.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const MANIFEST = JSON.parse(readFileSync(join(ROOT, 'evals/ble-real-swe/tasks.json'), 'utf8'))
const REPOS_DIR = join(ROOT, 'runs/ble-swe-repos')
import { repoPath } from './repos.mjs'
const SPECS_DIR = join(ROOT, 'runs/ble-swe-specs')

mkdirSync(REPOS_DIR, { recursive: true })
mkdirSync(SPECS_DIR, { recursive: true })

function run(cmd, args, cwd) {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: 'pipe', timeout: 300000 })
  return res
}

function hasCommit(repoDir, sha) {
  const res = run('git', ['cat-file', '-t', sha], repoDir)
  return res.status === 0 && res.stdout.trim() === 'commit'
}

async function fetchTextWithRetry(url, attempts = 3) {
  for (let i = 1; i <= attempts; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'picidae-eval' } })
      if (r.ok) return await r.text()
      if (r.status === 404) throw new Error(`HTTP 404 for ${url}`)
      console.warn(`  [retry ${i}/${attempts}] HTTP ${r.status} for ${url}`)
    } catch (e) {
      if (String(e.message).includes('HTTP 404')) throw e
      console.warn(`  [retry ${i}/${attempts}] fetch error for ${url}: ${e.message}`)
    }
    await new Promise(r => setTimeout(r, 1000 * i))
  }
  // Fallback to curl.exe on Windows
  const curl = spawnSync(process.platform==='win32'?'curl.exe':'curl', ['-sL', '--fail', '--retry','3',url], { encoding: 'utf8', timeout: 90000, maxBuffer: 16*1024*1024 })
  if (curl.status === 0 && curl.stdout.length > 0) return curl.stdout
  throw new Error(`Failed to download ${url} after ${attempts} attempts and curl fallback`)
}

async function main() {
  // 1. Download official SWE-bench Pro V2 specs for all 9 tasks
  const sha = MANIFEST.sweBenchProCommit
  const specFiles = [
    ['instruction.md', 'instruction.md'],
    ['tests/test_patch.patch', 'test_patch.patch'],
    ['tests/config.json', 'config.json'],
    ['solution/gold_patch.diff', 'gold_patch.diff'],
  ]

  console.log('=== Step 1a: Downloading official SWE-bench Pro V2 specs ===')
  for (const task of MANIFEST.tasks) {
    const outDir = join(SPECS_DIR, task.id)
    mkdirSync(outDir, { recursive: true })
    const baseUrl = `https://raw.githubusercontent.com/${MANIFEST.sweBenchProRepo}/${sha}/v2/tasks/${task.taskDir}`
    const sizes = []
    for (const [remote, local] of specFiles) {
      const dest = join(outDir, local)
      if (existsSync(dest) && readFileSync(dest, 'utf8').length > 0) {
        sizes.push(`${local}=cached(${readFileSync(dest, 'utf8').length})`)
        continue
      }
      const txt = await fetchTextWithRetry(`${baseUrl}/${remote}`)
      writeFileSync(dest, txt, 'utf8')
      sizes.push(`${local}=${txt.length}`)
    }
    writeFileSync(join(outDir, 'task.json'), JSON.stringify(task, null, 2), 'utf8')
    console.log(`  [spec] ${task.id}: ${sizes.join(', ')}`)
  }

  // 2. Fetch exact pre-fix parent commits from the 3 real upstream repos
  console.log('\n=== Step 1b: Fetching real upstream repo pre-fix commits ===')
  const byRepo = new Map()
  for (const task of MANIFEST.tasks) {
    if (!byRepo.has(task.repo)) byRepo.set(task.repo, [])
    byRepo.get(task.repo).push(task.parentSha)
  }

  for (const [repoName, shas] of byRepo.entries()) {
    const repoUrl = MANIFEST.repos[repoName]
    const repoDir = repoPath(REPOS_DIR, repoName)
    if (!existsSync(join(repoDir, '.git'))) {
      mkdirSync(repoDir, { recursive: true })
      const init = run('git', ['init'], repoDir)
      if (init.status !== 0) throw new Error(`git init failed for ${repoName}: ${init.stderr}`)
      run('git', ['remote', 'add', 'origin', repoUrl], repoDir)
    }

    const missing = shas.filter(s => !hasCommit(repoDir, s))
    if (missing.length > 0) {
      console.log(`  [fetch] ${repoName}: fetching ${missing.length} commit(s) (${missing.map(s => s.slice(0, 8)).join(', ')})...`)
      const res = run('git', ['fetch', '--depth', '1', '--no-tags', 'origin', ...missing], repoDir)
      if (res.status !== 0) {
        console.warn(`  [fetch] batch failed for ${repoName}, trying one-by-one: ${res.stderr.slice(0, 300)}`)
        for (const s of missing) {
          const r1 = run('git', ['fetch', '--depth', '1', '--no-tags', 'origin', s], repoDir)
          if (r1.status !== 0) throw new Error(`git fetch failed for ${repoName}@${s}: ${r1.stderr}`)
        }
      }
    } else {
      console.log(`  [cached] ${repoName}: all ${shas.length} parent commit(s) already present`)
    }

    for (const s of shas) {
      if (!hasCommit(repoDir, s)) throw new Error(`Missing commit object after fetch: ${repoName}@${s}`)
      if (run('git', ['update-ref', 'refs/picidae/'+s, s], repoDir).status !== 0) throw Error('Cannot pin '+s)
      const countRes = run('git', ['ls-tree', '-r', '--name-only', s], repoDir)
      const fileCount = countRes.status === 0 ? countRes.stdout.trim().split('\n').filter(Boolean).length : 0
      console.log(`    [ok] ${repoName}@${s.slice(0, 8)} (${fileCount} tracked files)`)
    }
  }

  console.log('\nALL ASSETS FETCHED AND VERIFIED.')
}

main().catch(err => {
  console.error('ERROR:', err.message)
  process.exit(1)
})
