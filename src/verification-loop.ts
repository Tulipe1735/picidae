import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { readPlan } from './plans.ts'
import { runWebReplay, type WebReplayOptions } from './replay.ts'
import type { VerificationPlan } from './schemas.ts'
import { triageReport } from './triage.ts'
import { bootstrapVerifier } from './verifier.ts'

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
