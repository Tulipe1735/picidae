#!/usr/bin/env node
/**
 * Black-box candidate-only probe CLI for P1 Arm 4 (B4_No_Gate).
 * Exposes ONLY surface-level black-box runtime outputs from the POST-PATCH candidate build
 * — NO source code, NO patch.diff, and NO pre-fix baseline comparison (Discriminative Gate skipped).
 *
 * Usage:
 *   node evals/ble-real-swe/probe-candidate.mjs --case <caseId>
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { runTaskEval } from './official-eval.mjs'

const ROOT = resolve(process.cwd())
const { values } = parseArgs({
  options: { case: { type: 'string' } },
})
if (!values.case) {
  console.error('Usage: probe-candidate.mjs --case <caseId>')
  process.exit(2)
}
const caseDir = join(ROOT, 'runs/ble-real-swe/p1-pool', values.case)
const meta = JSON.parse(readFileSync(join(caseDir, 'meta.json'), 'utf8'))
const repoDir = join(caseDir, 'repo')

// Surface-only black-box observation (same checks that run without a pre-fix discriminative gate!)
const off = await runTaskEval(meta.taskId, repoDir, 'official')
console.log(JSON.stringify({
  caseId: values.case,
  blackBoxSurfaceChecks: off.officialScore === 1.0 ? 'ALL_PASSED' : 'FAILED',
  passedChecks: off.passedTests,
  failedChecks: off.failedTests,
  note: 'No pre-fix baseline gate was executed; this reflects post-patch surface checks only.',
}, null, 2))
