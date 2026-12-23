import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createEgoExecutor } from './ego.ts'
import type { WebExecutor } from './executor.ts'
import { createPlaywrightExecutor } from './executor.ts'
import type { ModelCall, ModelImage } from './model.ts'
import { ask, list, object, oneOf, str } from './model.ts'
import { assertMonotonicEvolution, assertOracleUnchanged, computeOracleHash, readPlan, savePlan } from './plans.ts'
import type { WebReplayOptions } from './replay.ts'
import { runWebReplay } from './replay.ts'
import { runParallel } from './scheduler.ts'
import type {
  CheckKind,
  OracleEvolutionEntry,
  OracleEvolutionReason,
  PlanCase,
  PlanCheck,
  PlanStep,
  ReportRow,
  TriageCategory,
  VerificationPlan,
  VerificationReport,
} from './schemas.ts'
import { assertValidPlan, defaultWebBackend } from './schemas.ts'
import { makeSite } from './site.ts'
import type { TriageSummary } from './triage.ts'
import { triageReport } from './triage.ts'

export interface ExploreIssueOptions {
  intent: string
  issueId?: string
  entryPath?: string
  referenceImages?: string[]
  dist?: string
  local?: string
  origin?: string
  entries?: string
  mocks?: string
  webBackend?: 'ego' | 'playwright'
  width?: number
  maxSteps?: number
  outDir: string
  explorer: ModelCall
  executor?: WebExecutor
  signal?: AbortSignal
}

export interface ExploreDraftResult {
  plan: VerificationPlan
  exploredSteps: number
  screenshots: string[]
}

const synthesizedCheckSchema = object({
  kind: oneOf(
    'visual',
    'meaning',
    'appears',
    'disappears',
    'absent',
    'exact',
    'path',
    'value',
    'checked',
    'request',
    'noRequest',
    'noConsoleError',
    'consoleContains',
  ),
  target: str,
  expected: str,
  region: str,
})

const exploreActionSchema = object({
  done: { type: 'boolean' },
  rationale: str,
  nextStep: {
    type: 'object',
    additionalProperties: false,
    properties: {
      op: oneOf('click', 'fill', 'press', 'select', 'scroll', 'wait'),
      target: str,
      value: str,
    },
    required: ['op', 'target', 'value'],
  },
  checks: list(synthesizedCheckSchema, 0, 8),
})

const probeSchema = object({
  residualViolation: { type: 'boolean' },
  rationale: str,
  proposedChecks: list(synthesizedCheckSchema, 0, 6),
})

const differentialSchema = object({
  hasMeaningfulDivergence: { type: 'boolean' },
  rationale: str,
  preferredCandidateId: str,
  discriminatingChecks: list(synthesizedCheckSchema, 0, 6),
})

const explorerSystemPrompt = `You are a Patch-Blind GUI verification explorer for Picidae.
You receive ONLY the user issue description (intent), optional reference screenshot(s), and the current live UI state (URL path, visible text excerpt, console errors, and current screenshot).
You NEVER see application source code or patches.
Your job is to reproduce the reported issue step-by-step on the buggy build, then emit checks that capture the EXPECTED CORRECT behavior (so the checks FAIL on the buggy build and PASS once fixed).
Rules:
- If you need another UI action to reach the buggy state, set done=false and fill nextStep (leave target/value as "" when unused) with checks=[].
- When the buggy state is visible, set done=true, set nextStep={op:"wait",target:"",value:""}, and emit 1-4 checks describing what the FIXED application MUST satisfy (use kind="visual" for layout/chart/rendering issues, kind="noConsoleError" for uncaught console errors, and text/path/value/request checks when deterministic).
- Never invent ungrounded UI targets; pick visible button/link/input labels from the observed page.`

const probeSystemPrompt = `You are a Patch-Blind Pass-Then-Probe RSI verifier for Picidae.
A candidate fix PASSED the current oracle generation O_t, unlocking a new UI state.
You receive the original user intent, the checks already in O_t, and the candidate's post-action UI observations (visible text, console errors, requests, screenshots). You NEVER see source code or diffs.
Inspect whether the newly reachable UI state STILL violates any part of the original user intent that O_t did not yet check (e.g., crash fixed but layout/chart/interaction still broken).
- If the UI fully satisfies the original intent, set residualViolation=false and proposedChecks=[].
- If a residual violation exists, set residualViolation=true and emit 1-3 strictly NEW checks that FAIL on this candidate and PASS only when the residual bug is fixed. Do not repeat checks already in O_t.`

const differentialSystemPrompt = `You are a Patch-Blind Differential Co-Evolution verifier for Picidae.
Multiple candidate fixes PASSED the current oracle generation O_t, yet they produced DIFFERENT UI observations or screenshots.
You receive the original user intent, the checks already in O_t, and side-by-side observations/screenshots of the diverging passing candidates. You NEVER see any source code or diffs.
Compare the diverging candidates strictly against the original user intent:
- If the difference is benign/irrelevant to intent, set hasMeaningfulDivergence=false, preferredCandidateId="", discriminatingChecks=[].
- If one candidate better satisfies the intent while another exhibits a subtle bug/shortcut/visual defect, set hasMeaningfulDivergence=true, set preferredCandidateId, and emit 1-3 strictly NEW discriminating checks that PASS on the faithful candidate and FAIL on the defective one.`

function toPlanCheck(
  raw: { kind: CheckKind; target: string; expected: string; region: string },
  referenceImage?: string,
): PlanCheck {
  return {
    kind: raw.kind,
    target: raw.target,
    expected: raw.expected,
    ...(raw.kind === 'visual'
      ? {
          visual: {
            compareBeforeAfter: true,
            ...(raw.region ? { region: raw.region } : {}),
            ...(referenceImage ? { referenceImage } : {}),
          },
        }
      : {}),
  }
}

export async function exploreIssue(opts: ExploreIssueOptions): Promise<ExploreDraftResult> {
  const maxSteps = Math.max(1, Math.min(opts.maxSteps ?? 8, 20))
  const width = opts.width ?? 1440
  const entryPath = opts.entryPath ?? '/'
  mkdirSync(opts.outDir, { recursive: true })

  const site = makeSite({
    dist: opts.dist,
    local: opts.local,
    origin: opts.origin,
    mocks: opts.mocks,
    entries: opts.entries?.split(','),
  })
  const ownExecutor = !opts.executor
  const backend = opts.webBackend ?? defaultWebBackend
  const executor =
    opts.executor ??
    (backend === 'ego'
      ? await createEgoExecutor({ bypass: site.bypass, signal: opts.signal })
      : await createPlaywrightExecutor({ bypass: site.bypass, signal: opts.signal }))

  const row: ReportRow & { requests: unknown[]; startup: unknown[]; errors: string[]; consoleErrors: string[] } = {
    id: 'explore',
    scenario: opts.issueId ?? 'explore',
    requests: [],
    startup: [],
    errors: [],
    consoleErrors: [],
  }
  const session = await executor.open({ width, site, row })
  const steps: PlanStep[] = []
  const screenshots: string[] = []
  let draftedChecks: PlanCheck[] = []

  const refImages: ModelImage[] = (opts.referenceImages ?? [])
    .filter(p => existsSync(p))
    .map((p, i) => ({ label: `issue-reference-${i + 1}`, base64Png: readFileSync(p).toString('base64') }))

  try {
    const startUrl = new URL(entryPath, site.host)
    if (startUrl.origin !== site.host) throw Error('Invalid entryPath outside target origin')
    await session.goto(startUrl.href)
    await session.settle()

    for (let stepIdx = 0; stepIdx <= maxSteps; stepIdx++) {
      opts.signal?.throwIfAborted()
      const shotPath = join(opts.outDir, `explore-${stepIdx}.png`)
      await session.screenshot(shotPath)
      screenshots.push(shotPath)

      const visibleText = (await session.text()).slice(0, 4000)
      const currentImages: ModelImage[] = [
        ...refImages,
        { label: `current-step-${stepIdx}`, base64Png: readFileSync(shotPath).toString('base64') },
      ]

      const decision = await ask<{
        done: boolean
        rationale: string
        nextStep: { op: PlanStep['op']; target: string; value: string }
        checks: Array<{ kind: CheckKind; target: string; expected: string; region: string }>
      }>(
        opts.explorer,
        explorerSystemPrompt,
        {
          issueId: opts.issueId ?? null,
          intent: opts.intent,
          stepIndex: stepIdx,
          maxSteps,
          executedSteps: steps,
          currentPath: session.path(),
          visibleText,
          consoleErrors: row.consoleErrors.slice(-10),
        },
        exploreActionSchema,
        ans => {
          if (ans.done && ans.checks.length === 0) throw Error('done=true requires at least one oracle check')
        },
        currentImages,
      )

      if (decision.done || stepIdx === maxSteps) {
        draftedChecks = decision.checks.map(c => toPlanCheck(c, opts.referenceImages?.[0]))
        break
      }

      const nextStep: PlanStep = {
        op: decision.nextStep.op,
        ...(decision.nextStep.target ? { target: decision.nextStep.target } : {}),
        ...(decision.nextStep.value ? { value: decision.nextStep.value } : {}),
      }
      await session.perform(nextStep)
      await session.settle()
      steps.push(nextStep)
    }
  } finally {
    await session.close()
    if (ownExecutor) await executor.close()
  }

  if (!draftedChecks.length) {
    throw Error('Explorer reached maxSteps without synthesizing any oracle checks')
  }
  if (!steps.length) {
    steps.push({ op: 'wait', value: '', target: 'body', timeoutMs: 1000 })
  }

  const testCase: PlanCase = {
    scenario: opts.issueId ? `Issue ${opts.issueId}` : 'Explored reproduction',
    path: entryPath,
    steps,
    checks: draftedChecks,
  }
  const plan: VerificationPlan = {
    version: 1,
    intent: opts.intent,
    ...(opts.issueId ? { intentId: opts.issueId } : {}),
    cases: [testCase],
  }
  assertValidPlan(plan)
  return { plan, exploredSteps: steps.length, screenshots }
}

export interface BootstrapVerifierOptions {
  /** Initial Patch-Blind plan path or in-memory VerificationPlan */
  plan: string | VerificationPlan
  /** Output directory where Generation-1 oracle.spec + bindings.json are persisted */
  outDir: string
  issueId?: string
  /** Replay target options against the buggy baseline build */
  replay: Omit<WebReplayOptions, 'plan' | 'out'>
  /** Skip requiring buggy baseline failure (default: false — Discriminative Gate enforced!) */
  allowUnverified?: boolean
  /** Injectable replay runner for unit testing */
  replayFn?: (opts: WebReplayOptions) => Promise<VerificationReport>
}

export interface BootstrapVerifierResult {
  planDir: string
  generation: number
  oracleHash: string
  discriminativeGatePassed: boolean
  failedCheckCount: number
  baselineReportPath: string
  baselineTriage: TriageSummary
  plan: VerificationPlan
}

/**
 * Initialize Generation 1 of a Monotonic RSI Patch-Blind Verifier:
 * enforces the Discriminative Gate (must fail on the buggy baseline) and stamps lineage metadata.
 */
export async function bootstrapVerifier(opts: BootstrapVerifierOptions): Promise<BootstrapVerifierResult> {
  const sourcePlan = typeof opts.plan === 'string' ? readPlan(opts.plan) : structuredClone(opts.plan)
  assertValidPlan(sourcePlan)

  mkdirSync(opts.outDir, { recursive: true })
  const draftDir = join(opts.outDir, '.gen1-draft')
  const baselineOut = join(opts.outDir, 'baseline-gen1')
  savePlan(draftDir, sourcePlan)

  const runner = opts.replayFn ?? runWebReplay
  const baselineReport = await runner({
    ...opts.replay,
    plan: draftDir,
    out: baselineOut,
  })
  const baselineTriage = triageReport(baselineReport, { plan: sourcePlan })
  const failedCheckCount = baselineTriage.items.reduce((sum, item) => sum + item.failedChecks.length, 0)
  const discriminativeGatePassed = baselineTriage.overall === 'APP_BUG' && failedCheckCount > 0

  if (!discriminativeGatePassed && !opts.allowUnverified) {
    const reason =
      baselineTriage.overall === 'PASS'
        ? 'DISCRIMINATIVE_GATE_FAILED: initial oracle passed on the buggy baseline build'
        : `DISCRIMINATIVE_GATE_BLOCKED (${baselineTriage.overall}): ${baselineTriage.items[0]?.headline ?? 'baseline replay did not fail on an oracle condition'}`
    throw Error(reason)
  }

  const oracleHash = computeOracleHash(sourcePlan)
  const baselineReportPath = join(baselineOut, 'report.json')
  const totalChecks = sourcePlan.cases.reduce((n, c) => n + c.checks.length, 0)
  const gen1Entry: OracleEvolutionEntry = {
    generation: 1,
    at: new Date().toISOString(),
    reason: 'initial_bootstrap',
    parentOracleHash: null,
    oracleHash,
    addedCheckCount: totalChecks,
    discriminativeGate: {
      buggyBaselineFailed: discriminativeGatePassed,
      failedCheckCount,
      baselineReport: baselineReportPath,
    },
    summary: `Bootstrapped Generation-1 Patch-Blind verifier (${totalChecks} check(s))`,
  }
  const evolvedPlan: VerificationPlan = {
    ...sourcePlan,
    ...(opts.issueId ? { intentId: opts.issueId } : {}),
    oracleEvolution: {
      ...(opts.issueId ? { issueId: opts.issueId } : {}),
      patchBlind: true,
      monotonic: true,
      generation: 1,
      oracleHash,
      parentOracleHash: null,
      history: [gen1Entry],
    },
  }
  savePlan(opts.outDir, evolvedPlan)

  return {
    planDir: opts.outDir,
    generation: 1,
    oracleHash,
    discriminativeGatePassed,
    failedCheckCount,
    baselineReportPath,
    baselineTriage,
    plan: evolvedPlan,
  }
}

export interface EvolveVerifierOptions {
  /** Directory containing current Generation-t oracle.spec + bindings.json */
  planDir: string
  reason: Exclude<OracleEvolutionReason, 'initial_bootstrap'>
  /** New checks appended to `caseIndex` (default 0). Prior checks are strictly preserved. */
  addedChecks?: PlanCheck[]
  caseIndex?: number
  /** Optional new cases appended monotonically */
  addedCases?: PlanCase[]
  /** Candidate IDs that triggered this counterexample / differential refinement */
  counterexampleCandidateIds?: string[]
  summary?: string
  /** Optional buggy baseline replay options to re-verify Discriminative Gate */
  buggyBaseline?: Omit<WebReplayOptions, 'plan' | 'out'>
  /** Optional counterexample target to confirm the new oracle catches it */
  counterexampleTarget?: Omit<WebReplayOptions, 'plan' | 'out'>
  /** Directory for gate verification artifacts (defaults to `<planDir>/.rsi-gen-<N>`) */
  workDir?: string
  replayFn?: (opts: WebReplayOptions) => Promise<VerificationReport>
}

export interface EvolveVerifierResult {
  planDir: string
  generation: number
  parentOracleHash: string
  oracleHash: string
  addedCheckCount: number
  entry: OracleEvolutionEntry
  plan: VerificationPlan
}

/**
 * Monotonic RSI promotion (O_t -> O_{t+1}):
 * 1. Appends new checks/cases without deleting or weakening any prior check.
 * 2. Verifies assertMonotonicEvolution(O_t, O_{t+1}).
 * 3. Optionally verifies Counterexample Gate (catches counterexample) & Baseline Discriminative Gate (still fails buggy build).
 * 4. Persists O_{t+1} with chained parentOracleHash -> oracleHash lineage.
 */
export async function evolveVerifier(opts: EvolveVerifierOptions): Promise<EvolveVerifierResult> {
  const prevPlan = readPlan(opts.planDir)
  assertValidPlan(prevPlan)
  const parentOracleHash = assertOracleUnchanged(prevPlan)

  const nextPlan: VerificationPlan = structuredClone(prevPlan)
  delete nextPlan.oracleEvolution
  const targetIdx = opts.caseIndex ?? 0
  if (opts.addedChecks?.length) {
    if (!nextPlan.cases[targetIdx]) throw Error(`Case index ${targetIdx} out of bounds`)
    nextPlan.cases[targetIdx].checks.push(...structuredClone(opts.addedChecks))
  }
  if (opts.addedCases?.length) {
    nextPlan.cases.push(...structuredClone(opts.addedCases))
  }
  assertValidPlan(nextPlan)

  const prevGen = prevPlan.oracleEvolution?.generation ?? 1
  const nextGen = prevGen + 1
  const { nextHash, addedCheckCount } = assertMonotonicEvolution(prevPlan, nextPlan)

  const gateDir = opts.workDir ?? join(opts.planDir, `.rsi-gen-${nextGen}`)
  const runner = opts.replayFn ?? runWebReplay
  let discriminativeGate: OracleEvolutionEntry['discriminativeGate']

  if (opts.counterexampleTarget || opts.buggyBaseline) {
    mkdirSync(gateDir, { recursive: true })
    const candidateBundle = join(gateDir, 'candidate-plan')
    savePlan(candidateBundle, { ...nextPlan, oracleEvolution: undefined })

    if (opts.counterexampleTarget) {
      const ceReport = await runner({
        ...opts.counterexampleTarget,
        plan: candidateBundle,
        out: join(gateDir, 'counterexample-check'),
      })
      const ceTriage = triageReport(ceReport, { plan: nextPlan })
      if (ceTriage.overall !== 'APP_BUG') {
        throw Error(
          `RSI_COUNTEREXAMPLE_GATE_FAILED: proposed O_${nextGen} did not fail on counterexample (got ${ceTriage.overall})`,
        )
      }
    }

    if (opts.buggyBaseline) {
      const baseOut = join(gateDir, 'baseline-check')
      const baseReport = await runner({
        ...opts.buggyBaseline,
        plan: candidateBundle,
        out: baseOut,
      })
      const baseTriage = triageReport(baseReport, { plan: nextPlan })
      const failedCheckCount = baseTriage.items.reduce((sum, item) => sum + item.failedChecks.length, 0)
      if (baseTriage.overall !== 'APP_BUG' || failedCheckCount === 0) {
        throw Error(
          `RSI_BASELINE_GATE_FAILED: proposed O_${nextGen} no longer fails on original buggy baseline (got ${baseTriage.overall})`,
        )
      }
      discriminativeGate = {
        buggyBaselineFailed: true,
        failedCheckCount,
        baselineReport: join(baseOut, 'report.json'),
      }
    }
  }

  const entry: OracleEvolutionEntry = {
    generation: nextGen,
    at: new Date().toISOString(),
    reason: opts.reason,
    parentOracleHash,
    oracleHash: nextHash,
    addedCheckCount,
    ...(opts.counterexampleCandidateIds?.length ? { counterexampleCandidateIds: opts.counterexampleCandidateIds } : {}),
    ...(discriminativeGate ? { discriminativeGate } : {}),
    ...(opts.summary ? { summary: opts.summary } : {}),
  }

  const prevHistory = prevPlan.oracleEvolution?.history ?? [
    {
      generation: prevGen,
      at: new Date().toISOString(),
      reason: 'initial_bootstrap',
      parentOracleHash: null,
      oracleHash: parentOracleHash,
      addedCheckCount: prevPlan.cases.reduce((n, c) => n + c.checks.length, 0),
    },
  ]
  nextPlan.oracleEvolution = {
    ...(prevPlan.oracleEvolution?.issueId ? { issueId: prevPlan.oracleEvolution.issueId } : {}),
    patchBlind: true,
    monotonic: true,
    generation: nextGen,
    oracleHash: nextHash,
    parentOracleHash,
    history: [...prevHistory, entry],
  }

  assertMonotonicEvolution(prevPlan, nextPlan)
  savePlan(opts.planDir, nextPlan)

  return {
    planDir: opts.planDir,
    generation: nextGen,
    parentOracleHash,
    oracleHash: nextHash,
    addedCheckCount,
    entry,
    plan: nextPlan,
  }
}

function collectReportImages(report: VerificationReport, reportDir: string, prefix: string): ModelImage[] {
  const images: ModelImage[] = []
  for (const row of report.results ?? []) {
    const afterShot =
      row.observation?.screenshots?.after ??
      (row.screenshots?.length ? join(reportDir, row.screenshots.at(-1)!) : undefined)
    if (afterShot && existsSync(afterShot)) {
      images.push({ label: `${prefix}:${row.id ?? 'case'}`, base64Png: readFileSync(afterShot).toString('base64') })
    }
  }
  return images
}

function summarizeReportForRefiner(report: VerificationReport) {
  return (report.results ?? []).map(row => ({
    id: row.id ?? 'case',
    path: row.path ?? row.observation?.path ?? null,
    afterText: (row.observation?.after ?? '').slice(0, 1500),
    consoleErrors: row.consoleErrors ?? [],
    requests: row.requests ?? [],
    screenshots: row.screenshots ?? [],
  }))
}

export async function probePassingCandidate(opts: {
  plan: VerificationPlan
  candidateId: string
  report: VerificationReport
  reportDir: string
  refiner: ModelCall
}): Promise<{ residualViolation: boolean; rationale: string; proposedChecks: PlanCheck[] }> {
  const images = collectReportImages(opts.report, opts.reportDir, `candidate-${opts.candidateId}`)
  const ans = await ask<{
    residualViolation: boolean
    rationale: string
    proposedChecks: Array<{ kind: CheckKind; target: string; expected: string; region: string }>
  }>(
    opts.refiner,
    probeSystemPrompt,
    {
      intent: opts.plan.intent,
      currentGeneration: opts.plan.oracleEvolution?.generation ?? 1,
      existingChecks: opts.plan.cases.flatMap(c => c.checks),
      candidateId: opts.candidateId,
      observations: summarizeReportForRefiner(opts.report),
    },
    probeSchema,
    res => {
      if (res.residualViolation && res.proposedChecks.length === 0) {
        throw Error('residualViolation=true requires at least one proposed check')
      }
    },
    images.length ? images : undefined,
  )
  return {
    residualViolation: ans.residualViolation,
    rationale: ans.rationale,
    proposedChecks: ans.proposedChecks.map(c => toPlanCheck(c)),
  }
}

export async function synthesizeDifferentialChecks(opts: {
  plan: VerificationPlan
  passingCandidates: Array<{ id: string; report: VerificationReport; reportDir: string }>
  refiner: ModelCall
}): Promise<{
  hasMeaningfulDivergence: boolean
  rationale: string
  preferredCandidateId: string | null
  discriminatingChecks: PlanCheck[]
}> {
  const images = opts.passingCandidates.flatMap(c => collectReportImages(c.report, c.reportDir, `candidate-${c.id}`))
  const ans = await ask<{
    hasMeaningfulDivergence: boolean
    rationale: string
    preferredCandidateId: string
    discriminatingChecks: Array<{ kind: CheckKind; target: string; expected: string; region: string }>
  }>(
    opts.refiner,
    differentialSystemPrompt,
    {
      intent: opts.plan.intent,
      currentGeneration: opts.plan.oracleEvolution?.generation ?? 1,
      existingChecks: opts.plan.cases.flatMap(c => c.checks),
      candidates: opts.passingCandidates.map(c => ({
        id: c.id,
        observations: summarizeReportForRefiner(c.report),
      })),
    },
    differentialSchema,
    res => {
      if (res.hasMeaningfulDivergence && res.discriminatingChecks.length === 0) {
        throw Error('hasMeaningfulDivergence=true requires at least one discriminating check')
      }
    },
    images.length ? images : undefined,
  )
  return {
    hasMeaningfulDivergence: ans.hasMeaningfulDivergence,
    rationale: ans.rationale,
    preferredCandidateId: ans.preferredCandidateId || null,
    discriminatingChecks: ans.discriminatingChecks.map(c => toPlanCheck(c)),
  }
}

function hasObservationDivergence(reports: VerificationReport[]): boolean {
  if (reports.length < 2) return false
  const signatures = new Set(
    reports.map(r =>
      JSON.stringify(
        (r.results ?? []).map(row => ({
          path: row.path ?? row.observation?.path ?? null,
          after: (row.observation?.after ?? '').trim(),
          consoleErrors: row.consoleErrors ?? [],
          requests: row.requests ?? [],
          screenshots: row.screenshots ?? [],
        })),
      ),
    ),
  )
  return signatures.size > 1
}

export interface CandidateSpec {
  id: string
  dist?: string
  local?: string
  origin?: string
  entries?: string
  mocks?: string
  startCmd?: string
  readyUrl?: string
}

export interface CandidateVerdict {
  id: string
  overall: TriageCategory
  passed: boolean
  failedCheckCount: number
  consoleErrorCount: number
  elapsedMs: number
  reportPath: string
  failureStep: number | null
  verifierFeedback: Array<Record<string, unknown>>
}

export interface CoEvolveOptions {
  /** Patch-Blind multimodal model for Pass-Then-Probe and Differential Co-Evolution */
  refiner: ModelCall
  enableDifferential?: boolean
  enablePassThenProbe?: boolean
  /** Maximum monotonic RSI promotions in a single verification call (default: 2) */
  maxEvolutionRounds?: number
  /** Optional buggy baseline target to re-verify Discriminative Gate on every evolution */
  buggyBaseline?: Omit<WebReplayOptions, 'plan' | 'out'>
}

export interface VerifyCandidatesOptions {
  /** Path to verifier plan bundle (oracle.spec + bindings.json) */
  planDir: string
  /** Output root where per-candidate reports and summary.json are written */
  outDir: string
  candidates: CandidateSpec[]
  /** Shared replay options (webBackend, widths, model, provider, endpoint, etc.) */
  replay: Omit<
    WebReplayOptions,
    'plan' | 'out' | 'dist' | 'local' | 'origin' | 'entries' | 'mocks' | 'startCmd' | 'readyUrl'
  >
  /** Maximum number of candidates verified concurrently (default: min(candidates.length, 4)) */
  concurrency?: number
  /** Optional Monotonic RSI + Differential Co-Evolution settings */
  coEvolve?: CoEvolveOptions
  signal?: AbortSignal
  /** Injectable replay runner for unit testing */
  replayFn?: (opts: WebReplayOptions) => Promise<VerificationReport>
}

export interface VerifyCandidatesSummary {
  generation: number
  oracleHash: string
  parentOracleHash: string | null
  evolved: boolean
  evolutionEvents: OracleEvolutionEntry[]
  bestCandidateId: string | null
  passedCount: number
  totalCount: number
  candidates: CandidateVerdict[]
  summaryPath: string
}

/**
 * Parallel Best-of-N Verifier-in-the-Loop with optional Monotonic RSI + Differential Co-Evolution:
 * 1. Verifies N candidate patches concurrently against O_t (asserting oracleHash integrity).
 * 2. If >=2 candidates pass with diverging observations, distills Patch-Blind differential checks -> promotes O_t -> O_{t+1} and re-evaluates.
 * 3. If a candidate still passes and Pass-Then-Probe finds a residual intent violation in newly reachable UI state, promotes O_t -> O_{t+1} and re-evaluates.
 */
export async function verifyCandidatesParallel(opts: VerifyCandidatesOptions): Promise<VerifyCandidatesSummary> {
  if (!opts.candidates.length) throw Error('Provide at least one candidate to verify')
  mkdirSync(opts.outDir, { recursive: true })
  const runner = opts.replayFn ?? runWebReplay
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? Math.min(opts.candidates.length, 4), 16))
  const maxRounds = opts.coEvolve ? Math.max(1, opts.coEvolve.maxEvolutionRounds ?? 2) : 0
  const evolutionEvents: OracleEvolutionEntry[] = []

  const evaluateRound = async (round: number, activeCandidates: CandidateSpec[]) => {
    const plan = readPlan(opts.planDir)
    assertValidPlan(plan)
    const oracleHash = assertOracleUnchanged(plan)
    const roundDir = round === 0 ? opts.outDir : join(opts.outDir, `rsi-round-${round}`)
    mkdirSync(roundDir, { recursive: true })

    const rawResults = await runParallel(
      activeCandidates,
      concurrency,
      async candidate => {
        const started = performance.now()
        const candidateOut = join(roundDir, `candidate-${candidate.id.replace(/[^a-zA-Z0-9._-]/g, '_')}`)
        const report = await runner({
          ...opts.replay,
          plan: opts.planDir,
          out: candidateOut,
          dist: candidate.dist,
          local: candidate.local,
          origin: candidate.origin,
          entries: candidate.entries,
          mocks: candidate.mocks,
          startCmd: candidate.startCmd,
          readyUrl: candidate.readyUrl,
          signal: opts.signal,
        })
        const elapsedMs = Math.round(performance.now() - started)
        const triage = triageReport(report, { plan })
        const failedCheckCount = triage.items.reduce((sum, item) => sum + item.failedChecks.length, 0)
        const consoleErrorCount = (report.results ?? []).reduce((sum, row) => sum + (row.consoleErrors?.length ?? 0), 0)
        const firstFail = triage.items.find(item => item.category !== 'PASS')
        const verifierFeedback = triage.items
          .map(item => item.agentHandoff)
          .filter((h): h is Record<string, unknown> => Boolean(h))

        const verdict: CandidateVerdict = {
          id: candidate.id,
          overall: triage.overall,
          passed: triage.overall === 'PASS',
          failedCheckCount,
          consoleErrorCount,
          elapsedMs,
          reportPath: join(candidateOut, 'report.json'),
          failureStep: firstFail?.failureStep ?? null,
          verifierFeedback,
        }
        return { candidate, report, reportDir: candidateOut, verdict }
      },
      opts.signal,
    )

    // Guarantee oracle.spec was never tampered with by any candidate execution
    const postPlan = readPlan(opts.planDir)
    assertOracleUnchanged(postPlan, oracleHash)
    return { plan, rawResults }
  }

  let { plan, rawResults } = await evaluateRound(0, opts.candidates)
  const latestById = new Map(rawResults.map(r => [r.candidate.id, r]))

  for (let round = 1; round <= maxRounds && opts.coEvolve; round++) {
    const passing = [...latestById.values()].filter(r => r.verdict.passed)
    if (!passing.length) break

    let evolvedThisRound = false

    // RSI Trigger A: Differential Co-Evolution when >= 2 passing candidates diverge
    if (
      (opts.coEvolve.enableDifferential ?? true) &&
      passing.length >= 2 &&
      hasObservationDivergence(passing.map(p => p.report))
    ) {
      const diff = await synthesizeDifferentialChecks({
        plan,
        passingCandidates: passing.map(p => ({ id: p.candidate.id, report: p.report, reportDir: p.reportDir })),
        refiner: opts.coEvolve.refiner,
      })
      if (diff.hasMeaningfulDivergence && diff.discriminatingChecks.length) {
        const evolved = await evolveVerifier({
          planDir: opts.planDir,
          reason: 'differential_refinement',
          addedChecks: diff.discriminatingChecks,
          counterexampleCandidateIds: passing.map(p => p.candidate.id),
          summary: diff.rationale,
          buggyBaseline: opts.coEvolve.buggyBaseline,
          workDir: join(opts.outDir, `rsi-gate-${round}-diff`),
          replayFn: opts.replayFn,
        })
        evolutionEvents.push(evolved.entry)
        evolvedThisRound = true
      }
    }

    // RSI Trigger B: Pass-Then-Probe on top passing candidate
    if (!evolvedThisRound && (opts.coEvolve.enablePassThenProbe ?? true)) {
      const top = passing[0]
      const probe = await probePassingCandidate({
        plan,
        candidateId: top.candidate.id,
        report: top.report,
        reportDir: top.reportDir,
        refiner: opts.coEvolve.refiner,
      })
      if (probe.residualViolation && probe.proposedChecks.length) {
        const evolved = await evolveVerifier({
          planDir: opts.planDir,
          reason: 'pass_then_probe',
          addedChecks: probe.proposedChecks,
          counterexampleCandidateIds: [top.candidate.id],
          summary: probe.rationale,
          buggyBaseline: opts.coEvolve.buggyBaseline,
          workDir: join(opts.outDir, `rsi-gate-${round}-probe`),
          replayFn: opts.replayFn,
        })
        evolutionEvents.push(evolved.entry)
        evolvedThisRound = true
      }
    }

    if (!evolvedThisRound) break

    // Re-evaluate previously passing candidates under the sharpened generation O_{t+1}
    const nextRound = await evaluateRound(
      round,
      passing.map(p => p.candidate),
    )
    plan = nextRound.plan
    for (const item of nextRound.rawResults) {
      latestById.set(item.candidate.id, item)
    }
  }

  const finalPlan = readPlan(opts.planDir)
  const oracleHash = assertOracleUnchanged(finalPlan)
  const ranked = [...latestById.values()]
    .map(r => r.verdict)
    .sort((a, b) => {
      if (a.passed !== b.passed) return a.passed ? -1 : 1
      if (a.failedCheckCount !== b.failedCheckCount) return a.failedCheckCount - b.failedCheckCount
      if (a.consoleErrorCount !== b.consoleErrorCount) return a.consoleErrorCount - b.consoleErrorCount
      return a.elapsedMs - b.elapsedMs
    })

  const bestCandidateId = ranked[0]?.passed ? ranked[0].id : null
  const passedCount = ranked.filter(v => v.passed).length
  const summaryPath = join(opts.outDir, 'candidates-summary.json')
  const summary: VerifyCandidatesSummary = {
    generation: finalPlan.oracleEvolution?.generation ?? 1,
    oracleHash,
    parentOracleHash: finalPlan.oracleEvolution?.parentOracleHash ?? null,
    evolved: evolutionEvents.length > 0,
    evolutionEvents,
    bestCandidateId,
    passedCount,
    totalCount: ranked.length,
    candidates: ranked,
    summaryPath,
  }
  mkdirSync(dirname(summaryPath), { recursive: true })
  writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n')
  return summary
}
