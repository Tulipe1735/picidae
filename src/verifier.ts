import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createEgoExecutor } from './ego.ts'
import type { WebExecutor } from './executor.ts'
import { createPlaywrightExecutor } from './executor.ts'
import type { ModelCall, ModelImage } from './model.ts'
import { ask, list, object, oneOf, str } from './model.ts'
import { computeOracleHash, readPlan, savePlan } from './plans.ts'
import type { WebReplayOptions } from './replay.ts'
import { runWebReplay } from './replay.ts'
import type {
  CheckKind,
  PlanCase,
  PlanCheck,
  PlanStep,
  ReportRow,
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

const explorerSystemPrompt = `You are a Patch-Blind GUI verification explorer for Picidae.
You receive ONLY the user issue description (intent), optional reference screenshot(s), and the current live UI state (URL path, visible text excerpt, console errors, and current screenshot).
You NEVER see application source code or patches.
Your job is to reproduce the reported issue step-by-step on the buggy build, then emit checks that capture the EXPECTED CORRECT behavior (so the checks FAIL on the buggy build and PASS once fixed).
Rules:
- If you need another UI action to reach the buggy state, set done=false and fill nextStep (leave target/value as "" when unused) with checks=[].
- When the buggy state is visible, set done=true, set nextStep={op:"wait",target:"",value:""}, and emit 1-4 checks describing what the FIXED application MUST satisfy (use kind="visual" for layout/chart/rendering issues, kind="noConsoleError" for uncaught console errors, and text/path/value/request checks when deterministic).
- Never invent ungrounded UI targets; pick visible button/link/input labels from the observed page.`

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
      const observation = await observeSession(session, opts.outDir, stepIdx)
      screenshots.push(observation.path)
      const visibleText = observation.text.slice(0, 4000)
      const currentImages = [...refImages, observation.image]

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
      await probeSession(session, nextStep)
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
    steps.push({ op: 'wait', value: '' })
  }

  const planCase: PlanCase = {
    scenario: opts.issueId ? `Issue ${opts.issueId} reproduction` : 'Issue reproduction',
    path: entryPath,
    steps,
    checks: draftedChecks,
  }
  const plan: VerificationPlan = {
    version: 1,
    intent: opts.intent,
    ...(opts.issueId ? { intentId: opts.issueId } : {}),
    cases: [planCase],
  }
  assertValidPlan(plan)
  return { plan, exploredSteps: steps.length, screenshots }
}

export interface BootstrapVerifierOptions {
  /** Initial Patch-Blind plan path or in-memory VerificationPlan */
  plan: string | VerificationPlan
  /** Output directory where sealed oracle.spec + bindings.json are persisted */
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
  oracleHash: string
  discriminativeGatePassed: boolean
  failedCheckCount: number
  baselineReportPath: string
  baselineTriage: TriageSummary
  plan: VerificationPlan
}

/**
 * Initialize a Patch-Blind Verifier:
 * enforces the Discriminative Gate (must fail on the buggy baseline) and seals oracleHash into oracle.spec.
 */
export async function bootstrapVerifier(opts: BootstrapVerifierOptions): Promise<BootstrapVerifierResult> {
  const sourcePlan = typeof opts.plan === 'string' ? readPlan(opts.plan) : structuredClone(opts.plan)
  assertValidPlan(sourcePlan)

  mkdirSync(opts.outDir, { recursive: true })
  const draftDir = join(opts.outDir, '.draft')
  const baselineOut = join(opts.outDir, 'baseline')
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
  const sealedPlan: VerificationPlan = {
    ...sourcePlan,
    ...(opts.issueId ? { intentId: opts.issueId } : {}),
    oracleHash,
  }
  savePlan(opts.outDir, sealedPlan)

  return {
    planDir: opts.outDir,
    oracleHash,
    discriminativeGatePassed,
    failedCheckCount,
    baselineReportPath,
    baselineTriage,
    plan: sealedPlan,
  }
}

export interface ProbeSession<Step> {
  screenshot(path: string): Promise<unknown>
  text(): Promise<string>
  perform(step: Step): Promise<unknown>
  settle(): Promise<unknown>
}

export async function probeSession<T>(session: ProbeSession<T>, step: T) {
  await session.perform(step)
  await session.settle()
}

export async function observeSession<T>(session: ProbeSession<T>, dir: string, i: number) {
  const path = join(dir, `explore-${i}.png`)
  await session.screenshot(path)
  const text = await session.text()
  return { path, text, image: { label: `current-step-${i}`, base64Png: readFileSync(path).toString('base64') } }
}

export { reviseProgram, runConditions, taskFacts, taskProgram } from './task-program.ts'
