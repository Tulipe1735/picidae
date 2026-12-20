import type { BrokenCitation } from './impact.ts'
import type { IntentEntry } from './intents.ts'
import { intentHash } from './intents.ts'
import type { EvaluatedCheck, ReportRow, TriageCategory, VerificationPlan, VerificationReport } from './schemas.ts'

const STALE_PATTERNS = [
  /locator\.|waiting for locator|strict mode violation|resolved to \d+ elements/i,
  /missing or ambiguous|invisible target|control outside window|invalid target/i,
  /target unavailable|does not hit|no semantic control|no matching uia control/i,
  /stale/i,
]

const ENV_PATTERNS = [
  /ECONNREFUSED|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ENOTFOUND|ETIMEDOUT/i,
  /HTTP 429|HTTP 5\d\d|fetch failed|No complete CU response|timeout \d+ms exceeded/i,
  /User takeover|Window disappeared|Window hidden|Process changed|Native worker stopped/i,
  /window (?:repeatedly )?changed|window_changed|target_roi_changed/i,
  /pixel_unavailable|No AT-SPI|Unsupported|Unknown foreground window|privacy/i,
  /storageState|auth|401|403/i,
]

export interface TriageItem {
  id: string
  scenario: string
  category: TriageCategory
  healable: boolean
  headline: string
  nextAction: string
  failedChecks: EvaluatedCheck[]
  errors: string[]
  brokenCitations?: BrokenCitation[]
  agentHandoff: Record<string, unknown> | null
}

export interface TriageCounts {
  total: number
  PASS: number
  APP_BUG: number
  PLAN_STALE: number
  INTENT_EVOLVED: number
  ENV_BLOCKED: number
  NEEDS_REVIEW: number
}

export interface TriageSummary {
  overall: TriageCategory
  counts: TriageCounts
  items: TriageItem[]
}

export interface TriageOptions {
  plan?: VerificationPlan | null
  intentEntry?: IntentEntry | null
  brokenCitations?: BrokenCitation[]
}

function normalizeRow(row: ReportRow) {
  const checks = row.checks || row.verdicts || []
  const errors = [...(row.errors || [])]
  if (row.blocked && !errors.includes(row.blocked)) errors.push(row.blocked)
  const trace = row.trace || row.vision || []
  const actions = row.actions || []
  return {
    id: row.id || row.scenario || 'case-1',
    scenario: row.scenario || row.observation?.intent || row.id || 'Verification case',
    status:
      row.status ||
      (row.passed ? 'PASS' : errors.length ? 'BLOCKED' : checks.some(c => c.status === 'FAIL') ? 'FAIL' : 'REVIEW'),
    checks,
    errors,
    consoleErrors: row.consoleErrors || [],
    requests: row.requests || [],
    screenshots: row.screenshots || [],
    trace,
    actions,
    elapsedMs: row.elapsedMs ?? row.summary?.elapsedMs ?? null,
    path: row.path || null,
    observation: row.observation || null,
    errorCode: row.errorCode || null,
  }
}

export function triageRow(
  rawRow: ReportRow,
  { plan, intentEntry, brokenCitations = [] }: TriageOptions = {},
): TriageItem {
  const row = normalizeRow(rawRow)
  const failedChecks = row.checks.filter(c => c.status === 'FAIL')
  const reviewChecks = row.checks.filter(c => c.status === 'REVIEW' || c.status === 'UNSURE')
  const errorText = row.errors.join(' | ')
  const hasUncertainDelivery = row.trace.some(t => t.delivery === 'uncertain')
  const uncertainAx = row.trace.some(t => t.track === 'ax' && t.delivery === 'uncertain')

  // 1. Check intent evolution first when linked to intent.md
  if (intentEntry && plan) {
    const stored = plan.intentHash || (plan.intent ? intentHash(plan.intent) : null)
    if (stored && stored !== intentEntry.hash) {
      return {
        id: row.id,
        scenario: row.scenario,
        category: 'INTENT_EVOLVED',
        healable: false,
        headline: `Intent [${intentEntry.id}] changed in intent.md; existing plan is outdated`,
        nextAction: 'Run `peck sync` to regenerate plan checks and steps from updated intent.md',
        failedChecks,
        errors: row.errors,
        agentHandoff: null,
      }
    }
  }

  if (uncertainAx) {
    return {
      id: row.id,
      scenario: row.scenario,
      category: 'NEEDS_REVIEW',
      healable: false,
      headline: 'AX action may have taken effect',
      nextAction: 'Inspect the target window before any further action',
      failedChecks,
      errors: row.errors,
      agentHandoff: null,
    }
  }

  // 2. Clean pass
  if (row.status === 'PASS' && !failedChecks.length && !row.errors.length) {
    return {
      id: row.id,
      scenario: row.scenario,
      category: 'PASS',
      healable: false,
      headline: hasUncertainDelivery
        ? 'Passed Oracle checks (note: Track B reported uncertain visual delivery)'
        : 'All frozen verification checks passed',
      nextAction: 'None',
      failedChecks: [],
      errors: [],
      agentHandoff: null,
    }
  }

  // 3. Explicit failed frozen checks -> APP_BUG
  if (failedChecks.length) {
    const summary = failedChecks
      .map(
        c =>
          `${c.kind}${c.target ? `(${c.target})` : ''}: expected ${JSON.stringify(c.expected)}, actual ${JSON.stringify(c.actual)}`,
      )
      .join('; ')
    return {
      id: row.id,
      scenario: row.scenario,
      category: 'APP_BUG',
      healable: false,
      headline: `Application violated ${failedChecks.length} frozen check(s): ${summary}`,
      nextAction: 'Inspect failed checks and fix the application code (do not weaken frozen checks)',
      failedChecks,
      errors: row.errors,
      agentHandoff: {
        type: 'APP_BUG',
        scenario: row.scenario,
        path: row.path,
        intent: plan?.intent || row.observation?.intent || null,
        failedChecks,
        consoleErrors: row.consoleErrors,
        requests: row.requests,
        screenshots: row.screenshots,
        instruction:
          'Fix the application code so all frozen checks pass. Do not modify or remove the assertions in plan.json.',
      },
    }
  }

  // 4. Environment / preemption / backend limitation -> ENV_BLOCKED
  if (
    row.errorCode === 'ENV_BLOCKED' ||
    row.trace.some(t => t.track === 'ax' && t.decision === 'blocked') ||
    (row.errors.length && ENV_PATTERNS.some(re => re.test(errorText)))
  ) {
    const isTakeover = /User takeover/i.test(errorText)
    const receipts = row.trace.filter(t => t.decision === 'dispatched').length
    return {
      id: row.id,
      scenario: row.scenario,
      category: 'ENV_BLOCKED',
      healable: false,
      headline: isTakeover
        ? `Stopped on user takeover${receipts ? ` (recorded dispatches: ${receipts})` : ''}`
        : `Environment or backend blocked: ${row.errors[0]}`,
      nextAction: isTakeover
        ? 'Check the target state before resuming the test'
        : 'Check dev server, auth storageState, network/endpoint, or backend toolkit support',
      failedChecks: [],
      errors: row.errors,
      agentHandoff: null,
    }
  }

  // 5. Missing/renamed control or broken citation -> PLAN_STALE (auto-healable!)
  if (brokenCitations.length || (row.errors.length && STALE_PATTERNS.some(re => re.test(errorText)))) {
    return {
      id: row.id,
      scenario: row.scenario,
      category: 'PLAN_STALE',
      healable: true,
      headline: `UI control or route drifted from plan: ${row.errors[0] || `${brokenCitations.length} broken citation(s)`}`,
      nextAction:
        'Run `peck heal` to re-bind steps to current UI controls while keeping checks cryptographically frozen',
      failedChecks: [],
      errors: row.errors,
      brokenCitations,
      agentHandoff: null,
    }
  }

  // 6. Uncaught runtime pageerror -> APP_BUG
  if (row.errors.length && !row.trace.length && !row.checks.length && row.consoleErrors.length) {
    return {
      id: row.id,
      scenario: row.scenario,
      category: 'APP_BUG',
      healable: false,
      headline: `Uncaught runtime error during verification: ${row.errors[0]}`,
      nextAction: 'Fix the uncaught application error and re-run verification',
      failedChecks: [],
      errors: row.errors,
      agentHandoff: {
        type: 'APP_BUG',
        scenario: row.scenario,
        path: row.path,
        errors: row.errors,
        consoleErrors: row.consoleErrors,
        screenshots: row.screenshots,
        instruction: 'Fix the runtime exception observed during verification.',
      },
    }
  }

  // 7. Needs review / uncertain
  if (reviewChecks.length || hasUncertainDelivery) {
    return {
      id: row.id,
      scenario: row.scenario,
      category: 'NEEDS_REVIEW',
      healable: false,
      headline: reviewChecks.length
        ? `${reviewChecks.length} semantic check(s) require judge model or human review`
        : 'Pixel dispatch sent with uncertain visual delivery',
      nextAction: reviewChecks.length
        ? 'Re-run with --model <judge> or review newly visible lines manually'
        : 'Verify target window state via Oracle or inspect screenshot',
      failedChecks: [],
      errors: row.errors,
      agentHandoff: null,
    }
  }

  // Fallback: unknown error -> ENV_BLOCKED
  return {
    id: row.id,
    scenario: row.scenario,
    category: 'ENV_BLOCKED',
    healable: false,
    headline: row.errors[0] || 'Execution did not complete',
    nextAction: 'Inspect error details and re-run',
    failedChecks: [],
    errors: row.errors,
    agentHandoff: null,
  }
}

export function triageReport(report: VerificationReport, options: TriageOptions = {}): TriageSummary {
  const rows: ReportRow[] = Array.isArray(report.results) ? report.results : [report as ReportRow]
  const items = rows.map(row => triageRow(row, options))
  const counts: TriageCounts = {
    total: items.length,
    PASS: items.filter(i => i.category === 'PASS').length,
    APP_BUG: items.filter(i => i.category === 'APP_BUG').length,
    PLAN_STALE: items.filter(i => i.category === 'PLAN_STALE').length,
    INTENT_EVOLVED: items.filter(i => i.category === 'INTENT_EVOLVED').length,
    ENV_BLOCKED: items.filter(i => i.category === 'ENV_BLOCKED').length,
    NEEDS_REVIEW: items.filter(i => i.category === 'NEEDS_REVIEW').length,
  }
  const overall: TriageCategory = counts.APP_BUG
    ? 'APP_BUG'
    : counts.INTENT_EVOLVED
      ? 'INTENT_EVOLVED'
      : counts.PLAN_STALE
        ? 'PLAN_STALE'
        : counts.ENV_BLOCKED
          ? 'ENV_BLOCKED'
          : counts.NEEDS_REVIEW
            ? 'NEEDS_REVIEW'
            : 'PASS'
  return { overall, counts, items }
}
