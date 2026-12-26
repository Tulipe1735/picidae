import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { ActiveEvidence } from './active-probes.ts'
import { MissingSession } from './guest-tab.ts'
import type { ModelCall } from './model.ts'
import { readPlan } from './plans.ts'
import { runWebReplay, type WebReplayOptions } from './replay.ts'
import type { VerificationPlan, VerificationReport } from './schemas.ts'
import { type Binding, digest } from './task-program.ts'
import { triageReport } from './triage.ts'
import {
  bootstrapVerifier,
  observeSession,
  type ProbeSession,
  probeSession,
  runConditions,
  taskFacts,
  taskProgram,
} from './verifier.ts'

type Target = Pick<WebReplayOptions, 'dist' | 'local'>
interface LoopOptions {
  plan: VerificationPlan
  baseline: Target
  out: string
  width: number
  maxRounds: number
  replay: Pick<WebReplayOptions, 'model' | 'provider' | 'endpoint' | 'webBackend'>
  signal?: AbortSignal
}

// One Patch-Blind session per issue. A separate runner can be injected for controlled experiments.
export async function startVerification(opts: LoopOptions, runner = runWebReplay) {
  const { width, maxRounds, out } = opts
  if (!Number.isSafeInteger(maxRounds) || maxRounds < 1) throw Error('Invalid round limit')
  const replay = { ...opts.replay, quiet: true }
  const initial = await bootstrapVerifier({
    plan: opts.plan,
    outDir: out,
    replayFn: runner,
    replay: { ...replay, ...opts.baseline, widths: String(width), signal: opts.signal },
  })
  const sealed = readPlan(out)
  let round = 0
  let busy = false
  let passed = false
  const log = (event: unknown) => appendFileSync(join(out, 'rounds.jsonl'), JSON.stringify(event) + '\n')
  const info = {
    maxRounds,
    width,
    oracleHash: initial.oracleHash,
    baselineReport: initial.baselineReportPath,
  }
  log(info)

  async function verify(target: Target, signal?: AbortSignal) {
    if (busy || passed || round >= maxRounds) throw Error('Verification busy or closed')
    busy = true
    const current = ++round
    const started = performance.now()
    const reports: string[] = []
    function assertSealed() {
      if (!isDeepStrictEqual(readPlan(out), sealed)) throw Error('Verification plan changed during session')
    }
    try {
      assertSealed()
      const dir = join(out, 'round-' + current + '-' + width)
      const report = await runner({ ...replay, ...target, plan: out, out: dir, widths: String(width), signal })
      assertSealed()
      reports.push(join(dir, 'report.json'))
      const summary = triageReport(report, { plan: sealed })
      if (summary.items.length !== sealed.cases.length && summary.overall === 'PASS')
        throw Error('Incomplete replay evidence')
      passed = summary.overall === 'PASS'
      const action = passed
        ? 'submit'
        : current >= maxRounds
          ? 'stop'
          : summary.overall === 'APP_BUG'
            ? 'repair'
            : 'review'
      const result = {
        round: current,
        viewport: width,
        overall: summary.overall,
        action,
        reports,
        elapsedMs: Math.round(performance.now() - started),
        feedback: summary.items.filter(item => item.category !== 'PASS').map(item => item.agentHandoff ?? item),
      }
      log(result)
      return result
    } catch (error) {
      log({ round: current, reports, error: String(error) })
      throw error
    } finally {
      busy = false
    }
  }
  return {
    info,
    verify,
    get closed() {
      return !busy && (passed || round >= maxRounds)
    },
  }
}

export async function verifyTaskResult(
  intent: string,
  session:
    | (ProbeSession<'inspect'> & {
        interact?: (intent: string, bindings: Binding[], dir: string) => Promise<ActiveEvidence[]>
      })
    | { partial: string },
  judge: ModelCall,
  dir: string,
  programFile?: string,
) {
  try {
    const program = await taskProgram(intent, judge, programFile)
    const programHash = digest(program)
    writeFileSync(join(dir, 'program.json'), JSON.stringify(program, null, 2))
    const capture = async (live: ProbeSession<'inspect'>) => {
      await probeSession(live, 'inspect')
      return observeSession(live, dir, 0)
    }
    const { path, text } = 'partial' in session ? { path: undefined, text: session.partial } : await capture(session)
    if (!text.trim()) throw Error('Empty evidence')
    writeFileSync(join(dir, 'evidence.json'), text)
    const interactions =
      'interact' in session && session.interact ? await session.interact(intent, program.probes, dir) : []
    if (interactions.length) writeFileSync(join(dir, 'interactions.json'), JSON.stringify(interactions, null, 2))
    const facts = taskFacts(text, interactions, !path)
    writeFileSync(join(dir, 'facts.json'), JSON.stringify(facts, null, 2))
    const checks = await runConditions(
      program,
      facts,
      {
        intent,
        before: '',
        after: text,
        fields: {},
        guestEvidence: text.slice(0, 18000),
        interactions,
        screenshots: { after: path },
      },
      judge,
    )
    if (program.probes.length && !interactions.length) {
      checks.push({
        kind: 'meaning',
        target: 'probes',
        expected: 'Required interactive observations',
        status: 'REVIEW',
        actual: null,
        quote: 'Interactive evidence unavailable',
      })
    }
    const unmet = checks.filter(c => c.status === 'FAIL').map(c => c.basis || c.expected)
    const unknown = checks.filter(c => c.status !== 'PASS' && c.status !== 'FAIL').map(c => c.basis || c.expected)
    if (!path) {
      const reason = 'Partial archive. Original final state unavailable.'
      unknown.push(reason)
      checks.push({
        kind: 'meaning',
        target: 'archive',
        expected: reason,
        status: 'REVIEW',
        actual: null,
        quote: reason,
      })
    }
    const verdict = unmet.length ? 'FAIL' : unknown.length || !checks.length || !path ? 'UNKNOWN' : 'PASS'
    const report: VerificationReport = {
      intent,
      target: 'desktop',
      platform: 'osworld',
      verified: verdict === 'PASS',
      results: [
        {
          id: 'delivery',
          scenario: intent,
          status: verdict === 'UNKNOWN' ? 'REVIEW' : verdict,
          checks,
          screenshots: path ? [path, ...interactions.flatMap(p => p.screenshots)] : [],
        },
      ],
    }
    const triage = triageReport(report)
    const feedback = checks
      .filter(c => c.status !== 'PASS')
      .map(c => `${c.status}: ${c.basis || c.expected} — ${c.quote}`)
      .join('\n')
    writeFileSync(join(dir, 'report.json'), JSON.stringify({ ...report, programHash, triage }, null, 2))
    return {
      verdict,
      programHash,
      revision: program.revision,
      usage: judge.usage,
      checks,
      unmet,
      unknown,
      feedback,
      interactions,
      triage: triage.overall,
      dir,
    }
  } catch (error) {
    return {
      verdict: error instanceof MissingSession ? 'UNKNOWN' : 'ERROR',
      checks: [],
      unmet: [],
      unknown: [intent],
      feedback: 'Verification unavailable',
      error: String(error),
    }
  }
}
