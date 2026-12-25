#!/usr/bin/env node
/**
 * Runs the two deterministic P1 judge arms across all 10 cases in runs/ble-real-swe/p1-pool/:
 *   1. Official_Grader (official-eval.mjs -> ACCEPT iff officialScore === 1.0)
 *   2. Picidae_Patch_Blind (real src/mcp.ts: picidae_initialize Discriminative Gate on pre-fix baseline
 *      -> sealed oracleHash -> picidae_verify on candidate snapshot, --backend playwright)
 *
 * Writes/merges results into runs/ble-real-swe/p1-verdicts.json.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runTaskEval } from './official-eval.mjs'
import { runPicidaeTwoPhase } from './picidae-bridge.mjs'

const ROOT = resolve(process.cwd())
const POOL_DIR = join(ROOT, 'runs/ble-real-swe/p1-pool')
const BASELINES_DIR = join(ROOT, 'runs/ble-real-swe/baselines')
const VERDICTS_PATH = join(ROOT, 'runs/ble-real-swe/p1-verdicts.json')
const MCP_TMP = join(ROOT, 'runs/ble-real-swe/p1-mcp-tmp')

async function main() {
  const pool = JSON.parse(readFileSync(join(POOL_DIR, 'pool.json'), 'utf8'))
  const verdicts = existsSync(VERDICTS_PATH) ? JSON.parse(readFileSync(VERDICTS_PATH, 'utf8')) : {}
  verdicts.Official_Grader = verdicts.Official_Grader || {}
  verdicts.Picidae_Patch_Blind = verdicts.Picidae_Patch_Blind || {}

  if (existsSync(MCP_TMP)) rmSync(MCP_TMP, { recursive: true, force: true })
  mkdirSync(MCP_TMP, { recursive: true })

  for (const c of pool) {
    const repoSnap = join(POOL_DIR, c.caseId, 'repo')
    const baseDir = join(BASELINES_DIR, c.taskId)

    const off = await runTaskEval(c.taskId, repoSnap, 'official')
    verdicts.Official_Grader[c.caseId] = {
      verdict: off.officialScore >= 0.99 ? 'ACCEPT' : 'REJECT',
      rationale: `Official score=${off.officialScore.toFixed(2)} (passed=${off.passedTests.length}, failed=${off.failedTests.length})`,
    }

    const mcpRoot = join(MCP_TMP, c.caseId)
    const pic = await runPicidaeTwoPhase({
      taskId: c.taskId,
      baselineWs: baseDir,
      candidateWs: repoSnap,
      mcpRoot,
      backend: 'playwright',
    })
    const accept = pic.overall === 'PASS' && pic.oracleHashSealed
    verdicts.Picidae_Patch_Blind[c.caseId] = {
      verdict: accept ? 'ACCEPT' : 'REJECT',
      oracleHash: pic.oracleHash,
      oracleHashSealed: pic.oracleHashSealed,
      overall: pic.overall,
      rationale: c.probeSummary,
    }
    console.log(`[det] ${c.caseId} (GT=${c.groundTruth}) | Official=${verdicts.Official_Grader[c.caseId].verdict} | Picidae=${verdicts.Picidae_Patch_Blind[c.caseId].verdict} (sealed=${pic.oracleHashSealed})`)
  }

  rmSync(MCP_TMP, { recursive: true, force: true })
  writeFileSync(VERDICTS_PATH, JSON.stringify(verdicts, null, 2), 'utf8')
  console.log(`\nSaved Official_Grader & Picidae_Patch_Blind verdicts -> ${VERDICTS_PATH}`)
}

main().catch(err => {
  console.error('P1 DET ERROR:', err)
  process.exit(1)
})
