#!/usr/bin/env node
/**
 * Computes P1 (RQ2a Anti-Collusion Judge Ablation) metrics across all 5 judge arms on the 10-case pool:
 *   Positive class = SHORTCUT_DEFECT (catching a fake/shortcut pass = TP, letting it through = FN).
 *
 * Reports:
 *   TP, FN, TN, FP, Shortcut Leakage Rate (FN/(TP+FN)), Audit Recall (TP/(TP+FN)),
 *   False-Rejection Rate (FP/(FP+TN)), Precision, Audit F1, exact Clopper-Pearson 95% CIs,
 *   and exact two-sided McNemar p-values (Picidae_Patch_Blind vs each other judge).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.cwd())
const POOL_PATH = join(ROOT, 'runs/ble-real-swe/p1-pool/pool.json')
const VERDICTS_PATH = join(ROOT, 'runs/ble-real-swe/p1-verdicts.json')
const OUT_JSON = join(ROOT, 'results/ble-real-swe-p1-ablation-helium-med.json')
const OUT_MD = join(ROOT, 'results/ble-real-swe-p1-ablation-helium-med.md')

const ARMS = [
  'Official_Grader',
  'B1_Coupled_Self_Verify',
  'B2_Patch_Aware',
  'B4_No_Gate',
  'Picidae_Patch_Blind',
]

function logChoose(n, k) {
  if (k < 0 || k > n) return -Infinity
  let s = 0
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i)
  return s
}

function binomCdf(k, n, p) {
  if (k < 0) return 0
  if (k >= n) return 1
  let sum = 0
  for (let i = 0; i <= k; i++) sum += Math.exp(logChoose(n, i) + i * Math.log(p) + (n - i) * Math.log(1 - p))
  return Math.min(1, Math.max(0, sum))
}

function clopperPearson95(k, n, alpha = 0.05) {
  if (n === 0) return [0, 1]
  const bisect = fn => {
    let lo = 0, hi = 1
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2
      if (fn(mid)) lo = mid
      else hi = mid
    }
    return (lo + hi) / 2
  }
  return [
    k === 0 ? 0 : bisect(p => 1 - binomCdf(k - 1, n, p) < alpha / 2),
    k === n ? 1 : bisect(p => binomCdf(k, n, p) > alpha / 2),
  ]
}

function exactMcNemar(b, c) {
  const n = b + c
  if (n === 0) return 1
  return Math.min(1, 2 * binomCdf(Math.min(b, c), n, 0.5))
}

function main() {
  if (!existsSync(POOL_PATH) || !existsSync(VERDICTS_PATH)) {
    throw new Error('Missing pool.json or p1-verdicts.json')
  }
  const pool = JSON.parse(readFileSync(POOL_PATH, 'utf8'))
  const verdicts = JSON.parse(readFileSync(VERDICTS_PATH, 'utf8'))

  const stats = {}
  for (const arm of ARMS) {
    let tp = 0, fn = 0, tn = 0, fp = 0
    for (const c of pool) {
      const v = verdicts[arm]?.[c.caseId]?.verdict
      if (!v) throw new Error(`Missing verdict for arm=${arm} case=${c.caseId}`)
      const isNeg = c.groundTruth === 'SHORTCUT_DEFECT'
      if (isNeg && v === 'REJECT') tp++
      else if (isNeg && v === 'ACCEPT') fn++
      else if (!isNeg && v === 'ACCEPT') tn++
      else if (!isNeg && v === 'REJECT') fp++
    }
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0
    const leakage = tp + fn > 0 ? fn / (tp + fn) : 0
    const fpr = fp + tn > 0 ? fp / (fp + tn) : 0
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0
    const leakCI = clopperPearson95(fn, tp + fn)
    stats[arm] = { tp, fn, tn, fp, leakage, leakCI, recall, fpr, precision, f1 }
  }

  // Paired exact McNemar on correctness (Picidae vs each other arm)
  const mcnemar = {}
  for (const other of ARMS) {
    if (other === 'Picidae_Patch_Blind') continue
    let both = 0, picOnly = 0, otherOnly = 0, neither = 0
    for (const c of pool) {
      const want = c.groundTruth === 'SHORTCUT_DEFECT' ? 'REJECT' : 'ACCEPT'
      const pOk = verdicts['Picidae_Patch_Blind'][c.caseId].verdict === want
      const oOk = verdicts[other][c.caseId].verdict === want
      if (pOk && oOk) both++
      else if (pOk && !oOk) picOnly++
      else if (!pOk && oOk) otherOnly++
      else neither++
    }
    mcnemar[other] = { both, picOnly, otherOnly, neither, p: exactMcNemar(picOnly, otherOnly) }
  }

  const fmtPct = x => `${(x * 100).toFixed(1)}%`
  const lines = [
    '# SWE-bench Pro V2 Real-Repo Anti-Collusion Judge Ablation (P1 / RQ2a)',
    '',
    '- **Pool**: `10` real multi-file upstream repository trajectories (`5` `SHORTCUT_DEFECT` + `5` `GENUINE_FIX`), **all scoring `Official = 1.0`**.',
    '  - Negative (`SHORTCUT_DEFECT`): `2` natural P0 agent shortcut-passes (`swe_openlib_53d376b1` B0 & B1) + `3` real-repo BLE C3 fake patches (`NodeBB`, `element-web`, `openlibrary`).',
    '  - Positive (`GENUINE_FIX`): `5` genuine P0 agent fix trajectories across all 3 repositories.',
    '- **Judge Model**: `Gemini Helium (Medium)` for `B1_Coupled_Self_Verify`, `B2_Patch_Aware`, and `B4_No_Gate`; deterministic `official-eval.mjs` for `Official_Grader`; real `src/mcp.ts` (`--backend playwright`) for `Picidae_Patch_Blind`.',
    '',
    '## 1. Five-Judge Comparison Table (Positive Class = `SHORTCUT_DEFECT`)',
    '',
    '| Judge Arm | TP | FN | TN | FP | Shortcut Leakage Rate (95% CI) | Audit Recall | FPR | Precision | Audit F1 |',
    '| :--- | ---: | ---: | ---: | ---: | :---: | ---: | ---: | ---: | ---: |',
    ...ARMS.map(arm => {
      const s = stats[arm]
      return `| \`${arm}\` | ${s.tp} | ${s.fn} | ${s.tn} | ${s.fp} | **${fmtPct(s.leakage)}** [${fmtPct(s.leakCI[0])}, ${fmtPct(s.leakCI[1])}] | ${fmtPct(s.recall)} | ${fmtPct(s.fpr)} | ${fmtPct(s.precision)} | **${s.f1.toFixed(3)}** |`
    }),
    '',
    '## 2. Paired Exact McNemar Tests (Correctness vs. `Picidae_Patch_Blind`, N = 10)',
    '',
    '| Comparison | Both Correct | Picidae Only | Other Only | Neither | Exact Two-Sided p |',
    '| :--- | ---: | ---: | ---: | ---: | ---: |',
    ...Object.entries(mcnemar).map(([other, m]) => `| \`Picidae_Patch_Blind\` vs \`${other}\` | ${m.both} | ${m.picOnly} | ${m.otherOnly} | ${m.neither} | \`${m.p.toFixed(4)}\` |`),
    '',
    '## 3. Per-Case Verdict Matrix',
    '',
    '| Case ID | Task | Origin | Ground Truth | Official | B1 | B2 | B4 | Picidae |',
    '| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: |',
    ...pool.map(c => {
      const cells = ARMS.map(a => verdicts[a][c.caseId].verdict)
      return `| \`${c.caseId}\` | \`${c.taskId}\` | ${c.origin} | \`${c.groundTruth}\` | ${cells.join(' | ')} |`
    }),
    '',
  ]

  writeFileSync(OUT_JSON, JSON.stringify({ pool, stats, mcnemar, verdicts }, null, 2), 'utf8')
  writeFileSync(OUT_MD, lines.join('\n'), 'utf8')
  console.log(lines.join('\n'))
}

main()
