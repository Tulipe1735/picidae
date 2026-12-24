import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createAuditLog } from './audit.ts'
import { openCdpWindow } from './cdp.ts'
import { visualLocator } from './grounding.ts'
import type { ModelClientOptions } from './model.ts'
import { modelClient } from './model.ts'
import type { NativeAxMode, NativePlatform, NativeRouting } from './native.ts'
import { nativePlatform, openNativeWindow, parseAxMode } from './native.ts'
import { evaluate } from './oracle.ts'
import { savePlan } from './plans.ts'
import type { ExecutionContext, ReportRow, TraceEntry, VerificationPlan, VerificationReport } from './schemas.ts'
import { executionContextHash, normalizeExecutionContext } from './schemas.ts'

export interface DesktopReplayOptions {
  plan: VerificationPlan
  outDir: string
  platform?: NativePlatform | string
  routing?: NativeRouting | string
  overlay?: boolean
  zoom?: boolean
  pid?: number
  axMode?: NativeAxMode | string
  window?: string
  titlePattern?: string
  processName?: string
  cdpEndpoint?: string
  cdpUrl?: string
  uploadRoot?: string
  cuModel?: string
  cuEndpoint?: string
  cuProtocol?: string
  privacy?: string
  retries?: number
  model?: ModelClientOptions
  executionContext?: ExecutionContext
  signal?: AbortSignal
}

export async function withDesktopSession(
  session: { close(): Promise<void>; cancel?(reason: Error): void },
  signal: AbortSignal | undefined,
  monitor: { closed: boolean },
  work: () => Promise<void>,
) {
  let closing: Promise<void> | undefined
  const close = () =>
    (closing ??= session.close().then(() => {
      monitor.closed = true
    }))
  const abort = () => {
    session.cancel?.(Error('Desktop verification cancelled'))
    void close().catch(() => {})
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    signal?.throwIfAborted()
    await work()
    signal?.throwIfAborted()
  } finally {
    signal?.removeEventListener('abort', abort)
    await close()
  }
}

export async function runDesktopReplay(opts: DesktopReplayOptions): Promise<VerificationReport> {
  const { plan, outDir, signal } = opts
  const platform = (opts.platform || nativePlatform()) as NativePlatform
  const routing = opts.routing || 'tiered'
  const overlay = Boolean(opts.overlay)
  const zoom = Boolean(opts.zoom)
  const pid = Number(opts.pid || 0)
  const axMode = parseAxMode(opts.axMode)
  const titlePattern = opts.titlePattern
  const processName = opts.processName
  const cdpEndpoint = opts.cdpEndpoint
  if (cdpEndpoint && axMode !== 'standard') throw Error('--ax-mode cannot be used with CDP')
  if (axMode !== 'standard' && (!Number.isInteger(pid) || pid <= 0)) {
    throw Error('Enhanced AX requires a positive --pid')
  }
  if (
    !cdpEndpoint &&
    !opts.window &&
    !plan.window &&
    !titlePattern &&
    !processName &&
    !pid &&
    plan.cases.some(c => !c.window)
  ) {
    throw Error('Desktop run requires --window, --title-pattern, --process-name, or --cdp-endpoint')
  }
  mkdirSync(outDir, { recursive: true })
  const audit = createAuditLog(join(outDir, 'audit.jsonl'))
  const executionContext = normalizeExecutionContext({
    ...plan.executionContext,
    ...opts.executionContext,
    mode: cdpEndpoint ? 'cdp' : 'desktop',
    allowUpload: Boolean(opts.uploadRoot),
  })
  const envHash = executionContextHash(executionContext)
  audit.record({
    phase: 'replay',
    kind: 'desktop_start',
    data: {
      target: cdpEndpoint ? 'cdp' : 'desktop',
      platform,
      routing,
      zoom,
      executionContext: executionContext ?? null,
      executionContextHash: envHash,
    },
  })
  const locate =
    !cdpEndpoint && opts.cuModel
      ? visualLocator({
          model: opts.cuModel,
          endpoint: opts.cuEndpoint,
          privacy: opts.privacy || 'local-only',
          protocol: opts.cuProtocol || 'auto',
          zoom,
          retries: opts.retries,
          onAudit: event => audit.record(event),
        })
      : null
  const judge = opts.model?.model
    ? modelClient({
        ...opts.model,
        onAudit: event => audit.record(event),
      })
    : null
  const started = new Date().toISOString()
  const results: ReportRow[] = []
  for (const [index, testCase] of plan.cases.entries()) {
    signal?.throwIfAborted()
    const title = opts.window || testCase.window || plan.window
    const trace: TraceEntry[] = []
    const monitor = { sessionId: randomUUID(), closed: false, routing: cdpEndpoint ? 'cdp' : routing }
    const row: ReportRow & { checks: NonNullable<ReportRow['checks']>; errors: string[] } = {
      id: 'desktop-' + (index + 1),
      scenario: testCase.scenario,
      backend: cdpEndpoint ? 'cdp' : platform,
      trace,
      monitor,
      checks: [],
      errors: [],
      screenshots: [],
    }
    const start = performance.now()
    const session = cdpEndpoint
      ? await openCdpWindow({
          endpoint: cdpEndpoint,
          title,
          titlePattern,
          platform,
          url: opts.cdpUrl,
          uploadRoot: opts.uploadRoot,
          takeoverGuard: true,
        })
      : openNativeWindow({ pid, title, titlePattern, processName, locate, routing, platform, axMode, overlay, trace })
    try {
      await withDesktopSession(session, signal, monitor, async () => {
        const before = await session.read()
        for (const step of testCase.steps) {
          signal?.throwIfAborted()
          const action = await session.perform(step)
          if (cdpEndpoint) trace.push(action as TraceEntry)
        }
        signal?.throwIfAborted()
        const after = await session.read()
        row.observation = { intent: plan.intent, before: before.text, after: after.text, fields: after.fields }
        for (const check of testCase.checks) row.checks.push(await evaluate(check, row.observation, judge))
      })
    } catch (error) {
      signal?.throwIfAborted()
      row.errors.push(error instanceof Error ? error.message : String(error))
    }
    row.elapsedMs = Math.round(performance.now() - start)
    const uncertain = trace.some(t => t.track === 'ax' && t.delivery === 'uncertain')
    row.status = uncertain
      ? 'REVIEW'
      : row.errors.length
        ? 'BLOCKED'
        : row.checks.some(c => c.status === 'FAIL')
          ? 'FAIL'
          : row.checks.some(c => c.status === 'REVIEW')
            ? 'REVIEW'
            : 'PASS'
    results.push(row)
    if (row.errors.length || uncertain) break
  }
  const report: VerificationReport = {
    intent: plan.intent,
    intentId: plan.intentId || null,
    intentHash: plan.intentHash || null,
    executionContext: executionContext ?? null,
    executionContextHash: envHash,
    target: cdpEndpoint ? 'cdp' : 'desktop',
    platform: cdpEndpoint ? 'cdp' : platform,
    privacyAudit: locate?.privacyAudit ? { ...locate.privacyAudit } : null,
    started,
    results,
    verified: results.every(r => r.status === 'PASS'),
  }
  savePlan(outDir, plan)
  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  return report
}
