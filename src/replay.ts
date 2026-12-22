import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { createAuditLog } from './audit.ts'
import { createEgoExecutor } from './ego.ts'
import { withEnvironment } from './env.ts'
import type { WebExecutor } from './executor.ts'
import { createPlaywrightExecutor } from './executor.ts'
import { modelClient } from './model.ts'
import { evaluate } from './oracle.ts'
import { readPlan, reportPlan, savePlan, splitPlan } from './plans.ts'
import type { ExecutionContext, Observation, PlanCase, ReportRow, VerificationReport } from './schemas.ts'
import { assertValidPlan, defaultWebBackend, executionContextHash, normalizeExecutionContext } from './schemas.ts'
import { makeSite } from './site.ts'

export interface WebReplayOptions {
  webBackend?: string
  headed?: boolean
  witness?: string
  height?: number
  plan: string
  out: string
  origin?: string
  entries?: string
  dist?: string
  local?: string
  mocks?: string
  widths?: string
  model?: string
  provider?: string
  endpoint?: string
  reasoning?: string
  retries?: number
  retryWindowMs?: number
  maxOutputRetries?: number
  executionContext?: ExecutionContext
  recheck?: string
  storageState?: string
  startCmd?: string
  readyTimeout?: string | number
  readyUrl?: string
  beforeHook?: string
  afterHook?: string
  uploadRoot?: string
  recordVideo?: boolean
  signal?: AbortSignal
  quiet?: boolean
}

export async function runWebReplay(opts: WebReplayOptions): Promise<VerificationReport> {
  if (!opts.out || !opts.plan) {
    throw Error('Provide --plan FILE --out NEW_DIR and --dist DIR, --local URL, or --origin URL --entries PATHS')
  }
  const headed = opts.headed ?? false
  const webBackend = opts.webBackend ?? (headed ? 'playwright' : defaultWebBackend)
  if (headed && webBackend !== 'playwright') throw Error('--headed requires the Playwright Web backend')
  if (webBackend !== 'ego' && webBackend !== 'playwright') throw Error('Invalid --web-backend')
  const height = opts.height ?? 900
  if (!Number.isInteger(height) || height < 240 || height > 4096 || (webBackend === 'playwright' && height !== 900))
    throw Error('Invalid viewport height')
  const parsed = readPlan(opts.plan)
  assertValidPlan(parsed)
  const plan = parsed
  const site = makeSite({
    dist: opts.dist,
    origin: opts.origin,
    local: opts.local,
    mocks: opts.mocks,
    entries: opts.entries?.split(','),
    hashes: JSON.parse(process.env.ENTRY_HASHES || '{}'),
  })
  const resolvedExecutionContext = normalizeExecutionContext({
    ...plan.executionContext,
    ...opts.executionContext,
    mode: opts.executionContext?.mode ?? (opts.dist ? 'dist' : opts.origin ? 'origin' : 'local'),
    networkPolicy:
      opts.executionContext?.networkPolicy ?? (opts.dist ? 'isolated' : opts.origin ? 'allow-origin' : 'local-only'),
    allowUpload: opts.executionContext?.allowUpload ?? Boolean(opts.uploadRoot),
    ...(opts.origin ? { allowedOrigin: opts.origin } : {}),
  })
  const envHash = executionContextHash(resolvedExecutionContext)
  const widths = (opts.widths || '1440,390').split(',').map(Number)
  if (widths.some(w => !Number.isInteger(w) || w < 240 || w > 4096) || new Set(widths).size !== widths.length) {
    throw Error('Invalid viewport widths')
  }
  const report: VerificationReport & { results: ReportRow[] } = {
    webBackend,
    ...(headed && { headed }),
    height,
    intent: plan.intent,
    executionContext: resolvedExecutionContext ?? null,
    executionContextHash: envHash,
    mocksHash: site.mocksHash,
    origin: site.host,
    widths,
    model: opts.model || null,
    started: new Date().toISOString(),
    assets: site.assets,
    results: [],
  }
  const previous: VerificationReport | null = opts.recheck
    ? (JSON.parse(readFileSync(opts.recheck, 'utf8')) as VerificationReport)
    : null
  const baseline = opts.recheck && reportPlan(dirname(resolve(opts.recheck)))
  if (
    previous &&
    ((previous.webBackend ?? 'playwright') !== webBackend ||
      (previous.headed ?? false) !== headed ||
      (previous.height ?? 900) !== height ||
      previous.results?.some(
        (row, i) => row.id !== Math.floor(i / widths.length) + 1 + '-' + widths[i % widths.length],
      ) ||
      !baseline ||
      !isDeepStrictEqual(splitPlan(readPlan(baseline)), splitPlan(plan)) ||
      (previous.mocksHash ?? null) !== report.mocksHash ||
      (previous.executionContextHash !== undefined && previous.executionContextHash !== report.executionContextHash) ||
      previous.origin !== report.origin ||
      previous.model !== report.model ||
      String(previous.widths) !== String(widths) ||
      previous.results?.some(row => row.id === 'environment') ||
      previous.results?.length !== plan.cases.length * widths.length)
  ) {
    throw Error('Incompatible baseline')
  }
  mkdirSync(opts.out)
  savePlan(opts.out, plan)
  const audit = createAuditLog(join(opts.out, 'audit.jsonl'))
  const judge = opts.model
    ? modelClient({
        ...opts,
        onAudit: event => audit.record(event),
      })
    : null
  audit.record({
    phase: 'replay',
    kind: 'start',
    data: {
      webBackend,
      origin: site.host,
      widths,
      model: opts.model ?? null,
      executionContext: resolvedExecutionContext ?? null,
      executionContextHash: envHash,
    },
  })

  function write() {
    writeFileSync(join(opts.out, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  }

  async function runCase(executor: WebExecutor, testCase: PlanCase, id: string, width: number, signal: AbortSignal) {
    signal.throwIfAborted()
    const row: ReportRow & {
      requests: unknown[]
      startup: unknown[]
      actions: Array<Record<string, unknown>>
      checks: NonNullable<ReportRow['checks']>
      errors: string[]
      consoleErrors: string[]
      screenshots: string[]
    } = {
      id,
      scenario: testCase.scenario,
      started: false,
      startup: [],
      requests: [],
      actions: [],
      checks: [],
      errors: [],
      consoleErrors: [],
      screenshots: [],
    }
    const session = await executor.open({ width, site, row })
    async function capture(suffix: string) {
      const file = id + '-' + suffix + '.png'
      await session.screenshot(join(opts.out, file))
      row.screenshots.push(file)
    }
    let observation: Observation | undefined
    try {
      const url = new URL(testCase.path || '', site.host)
      if (url.origin !== site.host || !testCase.steps?.length || !testCase.checks?.length) throw Error('Invalid case')
      await session.goto(url.href)
      const before = await session.text()
      await capture('before')
      row.started = true
      for (const step of testCase.steps) {
        signal.throwIfAborted()
        if (headed || opts.recordVideo) await wait(900, undefined, { signal })
        row.actions.push(await session.perform(step))
        if (row.actions.length < testCase.steps.length) await capture(String(row.actions.length))
      }
      await session.settle()
      const after = await session.text()
      const fields = await session.readFields(testCase.checks)
      row.path = session.path()
      observation = {
        intent: plan.intent,
        before,
        after,
        path: row.path,
        requests: row.requests.filter((r): r is string => typeof r === 'string'),
        fields,
      }
      await capture('after')
      if (headed) await wait(3000, undefined, { signal })
    } catch (e) {
      signal.throwIfAborted()
      const err = e as Error & { code?: string }
      if (err.code) row.errorCode = err.code
      row.errors.push(err.message)
      await capture('error').catch(() => {})
    } finally {
      await session.close()
      if (signal.aborted) {
        row.status = 'BLOCKED'
        row.errors.push('ENV_BLOCKED Replay cancelled')
        report.verified = false
        report.results.push(row)
        write()
      }
    }
    if (observation && !row.errors.length) {
      for (const check of testCase.checks) {
        try {
          row.checks.push(await evaluate(check, observation, judge))
        } catch (e) {
          row.errors.push(e instanceof Error ? e.message : String(e))
        }
      }
    }
    row.status = row.errors.length
      ? 'BLOCKED'
      : row.checks.some(c => c.status === 'FAIL')
        ? 'FAIL'
        : row.checks.some(c => c.status === 'REVIEW')
          ? 'REVIEW'
          : 'PASS'
    if (previous) row.previous = previous.results?.find(t => t.id === id)?.status
    signal.throwIfAborted()
    report.results.push(row)
    if (!opts.quiet) console.log(id, row.status, row.errors[0]?.split('\n')[0] ?? '')
    write()
  }

  await withEnvironment(
    {
      startCommand: opts.startCmd,
      readyUrl: opts.readyUrl ?? (opts.startCmd ? opts.local : undefined),
      readyTimeoutMs: opts.readyTimeout === undefined ? undefined : Number(opts.readyTimeout),
      beforeHook: opts.beforeHook,
      afterHook: opts.afterHook,
      storageState: opts.storageState,
      signal: opts.signal,
    },
    async ({ storageState, signal }) => {
      const createExecutor = webBackend === 'ego' ? createEgoExecutor : createPlaywrightExecutor
      const executor = await createExecutor({
        headed,
        bypass: site.bypass,
        witness: opts.witness,
        height,
        storageState,
        signal,
        uploadRoot: opts.uploadRoot,
        videoDir: opts.recordVideo ? opts.out : undefined,
        settleMs: opts.recordVideo ? 1000 : undefined,
      })
      report.browser = executor.version
      try {
        if (webBackend === 'ego' && previous && previous.browser !== report.browser)
          throw Object.assign(Error('ENV_BLOCKED Incompatible baseline browser version'), { code: 'ENV_BLOCKED' })
        for (const [index, testCase] of plan.cases.entries()) {
          for (const width of widths) await runCase(executor, testCase, index + 1 + '-' + width, width, signal)
        }
      } finally {
        await executor.close()
      }
    },
  ).catch((error: Error & { code?: string }) => {
    opts.signal?.throwIfAborted()
    // Keep shell logs on the operator's terminal, outside shareable reports.
    const reason =
      error.code === 'ENV_BLOCKED' ? error.message.split('\n')[0] : 'ENV_BLOCKED Browser setup or teardown failed'
    report.results.push({
      id: 'environment',
      scenario: 'Replay environment',
      status: 'BLOCKED',
      errorCode: 'ENV_BLOCKED',
      started: false,
      startup: [],
      requests: [],
      actions: [],
      checks: [],
      errors: [reason],
      consoleErrors: [],
      screenshots: [],
    })
    if (!opts.quiet) console.error(error.message)
  })
  report.verified = report.results.every(row => row.status === 'PASS')
  report.recovered = report.results.filter(row => row.previous === 'FAIL' && row.status === 'PASS').map(row => row.id!)
  write()
  return report
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const { values: raw } = parseArgs({
    options: Object.fromEntries(
      [
        'web-backend',
        'plan',
        'out',
        'origin',
        'entries',
        'dist',
        'local',
        'mocks',
        'widths',
        'model',
        'provider',
        'endpoint',
        'reasoning',
        'recheck',
        'storage-state',
        'start-cmd',
        'ready-timeout',
        'ready-url',
        'before-hook',
        'after-hook',
        'upload-root',
      ].map(k => [k, { type: 'string' as const }]),
    ),
  })
  const report = await runWebReplay({
    webBackend: raw['web-backend'] as string | undefined,
    plan: raw.plan as string,
    out: raw.out as string,
    origin: raw.origin as string | undefined,
    entries: raw.entries as string | undefined,
    dist: raw.dist as string | undefined,
    local: raw.local as string | undefined,
    mocks: raw.mocks as string | undefined,
    widths: raw.widths as string | undefined,
    model: raw.model as string | undefined,
    provider: raw.provider as string | undefined,
    endpoint: raw.endpoint as string | undefined,
    reasoning: raw.reasoning as string | undefined,
    recheck: raw.recheck as string | undefined,
    storageState: raw['storage-state'] as string | undefined,
    startCmd: raw['start-cmd'] as string | undefined,
    readyTimeout: raw['ready-timeout'] as string | undefined,
    readyUrl: raw['ready-url'] as string | undefined,
    beforeHook: raw['before-hook'] as string | undefined,
    afterHook: raw['after-hook'] as string | undefined,
    uploadRoot: raw['upload-root'] as string | undefined,
  })
  if (!report.verified) process.exitCode = 1
}
