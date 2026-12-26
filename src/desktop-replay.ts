import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { activeProbes } from './active-probes.ts'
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
import type { Binding } from './task-program.ts'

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

// Read-only first pass. Active probes require an isolated VM session.
const inspectGuest = `
import json, os, pathlib, re, subprocess
from PIL import Image
os.environ['DISPLAY'] = ':0'
def xprop(*args):
    return subprocess.check_output(['/usr/bin/xprop', *args], text=True, errors='replace', timeout=3)
windows = []
for wid in re.findall(r'0x[0-9a-f]+', xprop('-root','_NET_CLIENT_LIST_STACKING'))[-24:]:
    windows.append(xprop('-id',wid,'WM_CLASS','_NET_WM_NAME','_NET_WM_STATE')[:600])
home = pathlib.Path.home()
files = []
for p in sorted((home/'Desktop').iterdir())[:60] + [home/'.local/share/evolution/calendar/system/calendar.ics']:
    if p.is_symlink() or not p.is_file() or not p.resolve().is_relative_to(home):
        continue
    item = dict(path=str(p.relative_to(home)), bytes=p.stat().st_size)
    if p.suffix.lower() in ('.ics','.txt','.csv','.md','.json'):
        with p.open(errors='replace') as f:
            item['excerpt'] = f.read(6000)
    if p.suffix.lower() in ('.gif','.png','.jpg','.jpeg'):
        with Image.open(p) as im:
            item['size'] = im.size
            if im.format == 'GIF':
                item['frames'] = im.n_frames
                if im.n_frames <= 400:
                    duration = 0
                    for i in range(im.n_frames):
                        im.seek(i)
                        duration += im.info.get('duration',0)
                    item['duration_ms'] = duration
    files.append(item)
print(json.dumps(dict(windows=windows, files=files),ensure_ascii=False))
`

export function guestSession(port: number, signal?: AbortSignal, active = false, browserPort?: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid VM port')
  const request = async (route: string, init?: RequestInit) => {
    const timeout = AbortSignal.timeout(30000)
    const response = await fetch(`http://127.0.0.1:${port}/${route}`, {
      ...init,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok) throw Error(`Guest ${route} HTTP ${response.status}`)
    return response
  }
  const execute = async (script: string, args: string[]) => {
    const response = await request('execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: ['/usr/bin/python3', '-I', '-c', script, ...args], shell: false }),
    })
    const data = await response.json()
    if (data.returncode !== 0) throw Error('Guest probe failed: ' + String(data.error).slice(-400))
    return String(data.output)
  }
  let evidence = ''
  const session = {
    async perform(op: 'inspect') {
      if (op !== 'inspect') throw Error('Unsupported VM probe')
      const data = { output: await execute(inspectGuest, []) }
      const { windows, files } = JSON.parse(data.output)
      if (!Array.isArray(windows) || !Array.isArray(files)) throw Error('Invalid guest observation')
      evidence = JSON.stringify({ windows, files })
    },
    async settle() {},
    async text() {
      return evidence
    },
    async screenshot(path: string) {
      const bytes = Buffer.from(await (await request('screenshot')).arrayBuffer())
      if (bytes.length < 32 || bytes.readUInt32BE() !== 0x89504e47) throw Error('Invalid guest screenshot')
      writeFileSync(path, bytes)
    },
  }
  return {
    ...session,
    ...(active && {
      interact: (intent: string, bindings: Binding[], dir: string) =>
        activeProbes(intent, evidence, bindings, dir, execute, session.screenshot, browserPort, signal),
    }),
  }
}
