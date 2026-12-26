#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { guestSession, runDesktopReplay } from './desktop-replay.ts'
import { runDoctor } from './doctor.ts'
import { modelClient } from './model.ts'
import { bundleDir, computeOracleHash, readPlan } from './plans.ts'
import { runWebReplay } from './replay.ts'
import { renderHtmlReport } from './report_html.ts'
import { resourceLockKey, SessionScheduler } from './scheduler.ts'
import { assertValidPlan, defaultWebBackend, type VerificationPlan, type VerificationReport } from './schemas.ts'
import { triageReport } from './triage.ts'
import { startVerification, verifyTaskResult } from './verification-loop.ts'
import { exploreIssue } from './verifier.ts'

const { values } = parseArgs({
  options: {
    'verdict-only': { type: 'boolean' },
    'verifier-model': { type: 'string' },
    'verifier-provider': { type: 'string' },
    'verifier-endpoint': { type: 'string' },
    root: { type: 'string' },
    'cu-model': { type: 'string' },
    'cu-endpoint': { type: 'string' },
    'vm-session': { type: 'string' },
    'vm-browser-port': { type: 'string' },
    'vm-program': { type: 'string' },
    'vm-active': { type: 'boolean' },
    'vm-port': { type: 'string' },
    'vm-snapshot': { type: 'string' },
    'allow-desktop': { type: 'boolean' },
    'allow-origin': { type: 'string', multiple: true },
  },
})
const allowedOrigins = values['allow-origin'] ?? []
for (const origin of allowedOrigins) {
  if (!origin.startsWith('https://') || new URL(origin).origin !== origin)
    throw Error('Expected an HTTPS origin without a path')
}
const root = realpathSync(values.root ?? process.cwd())
if (!statSync(root).isDirectory()) throw Error('Expected a project directory')
const cli = fileURLToPath(new URL('./cli.ts', import.meta.url))
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const server = new McpServer({ name: 'picidae', version })
const path = z.string().min(1).describe('Existing path relative to the configured project root, or absolute inside it')

function inside(file: string) {
  const rel = relative(root, file)
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw Error('Path outside project root')
  return file
}
function input(file: string) {
  return inside(realpathSync(inside(resolve(root, file))))
}
function workspace() {
  let dir = root
  for (const name of ['runs', 'mcp']) {
    const next = join(dir, name)
    if (!existsSync(next)) mkdirSync(next)
    dir = input(next)
  }
  return mkdtempSync(join(dir, 'job-'))
}
function planAt(file: string) {
  const location = input(file)
  const dir = bundleDir(location)
  if (dir) for (const name of ['oracle.spec', 'bindings.json']) input(join(dir, name))
  const plan = readPlan(location)
  assertValidPlan(plan)
  for (const c of plan.cases) {
    if (!c.steps?.length || !c.checks?.length) throw Error('Each case needs steps and checks')
    if (c.steps.some(s => s.op === 'upload')) throw Error('Upload steps are disabled over MCP')
  }
  return { location, plan }
}

function reply(data: Record<string, unknown>) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data }
}

// Isolate TLA compilation stdout from the JSON-RPC stream.
async function invokeTla(args: string[], signal: AbortSignal) {
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [cli, 'tla', ...args], {
      cwd: root,
      windowsHide: true,
      signal,
      timeout: 300000,
      maxBuffer: 8388608,
    })
    return stdout
  } catch (error) {
    const e = error as { stderr?: string }
    throw Error(e.stderr?.trim().slice(0, 2000) || 'Picidae TLA process failed, timed out or was cancelled')
  }
}

function writeReportArtifacts(outDir: string, report: VerificationReport, plan: VerificationPlan) {
  const triage = triageReport(report, { plan })
  writeFileSync(join(outDir, 'triage.json'), JSON.stringify(triage, null, 2) + '\n')
  writeFileSync(join(outDir, 'report.html'), renderHtmlReport({ report, triage, plan, reportDir: outDir }))
}

function reportAt(file: string) {
  const location = input(file)
  const json = statSync(location).isDirectory() ? input(join(location, 'report.json')) : location
  const report = JSON.parse(readFileSync(json, 'utf8'))
  if (!Array.isArray(report.results) || !report.results.length) throw Error('Expected a Picidae report with results')
  const dir = dirname(json)
  const planFile = join(dir, 'oracle.spec')
  const plan = existsSync(planFile) ? planAt(dir).plan : undefined
  const { overall, counts, items } = triageReport(report, { plan })
  const html = join(dir, 'report.html')
  return reply({
    overall,
    counts,
    oracleHash: plan?.oracleHash ?? (plan ? computeOracleHash(plan) : null),
    backend: report.webBackend ?? report.target ?? null,
    origin: report.origin ?? null,
    spaces: report.results.flatMap((row: { monitor?: { space?: number } }) =>
      row.monitor?.space == null ? [] : [row.monitor.space],
    ),
    sessions: report.results.flatMap(
      (row: { backend?: string; monitor?: { sessionId?: string; closed?: boolean; routing?: string } }) =>
        row.monitor?.sessionId
          ? [
              {
                id: row.monitor.sessionId,
                backend: row.backend,
                routing: row.monitor.routing,
                closed: row.monitor.closed,
              },
            ]
          : [],
    ),
    report: json,
    videos: report.results.flatMap((row: { video?: string }) => (row.video ? [input(join(dir, row.video))] : [])),
    html: existsSync(html) ? input(html) : undefined,
    issues: items
      .filter(i => i.category !== 'PASS')
      .slice(0, 20)
      .map(({ id, category, headline, nextAction, failureStep, agentHandoff }) => ({
        id,
        category,
        headline,
        nextAction,
        failureStep,
        verifierFeedback: agentHandoff,
      })),
  })
}

const shutdown = new AbortController()
const stop = () => {
  shutdown.abort(Error('MCP server shutting down'))
  process.stdin.pause()
}
process.stdin.once('end', stop)
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
server.server.onclose = stop

const readOnly = { readOnlyHint: true, openWorldHint: false }
server.registerTool(
  'picidae_doctor',
  { description: 'Check local Picidae runtime and backend availability.', inputSchema: {}, annotations: readOnly },
  async () => reply(runDoctor()),
)
server.registerTool(
  'picidae_validate',
  {
    description: 'Validate a replay plan directory or legacy JSON file without executing it.',
    inputSchema: { plan: path },
    annotations: readOnly,
  },
  async ({ plan: file }) => {
    const { location, plan } = planAt(file)
    return reply({
      plan: location,
      intent: plan.intent,
      cases: plan.cases.length,
      meaningChecks: plan.cases.flatMap(c => c.checks).filter(c => c.kind === 'meaning').length,
    })
  },
)
server.registerTool(
  'picidae_tla',
  {
    description:
      'Check a finite oracle.tla.ts with controls.json and generate a frozen replay plan. Returns its path, state count, traces and invariants.',
    inputSchema: { spec: path, controls: path },
    annotations: { destructiveHint: false, openWorldHint: false },
  },
  async ({ spec, controls }, extra) => {
    const plan = join(workspace(), 'plan')
    const summary = JSON.parse(
      await invokeTla(['--spec', input(spec), '--controls', input(controls), '--out', plan], extra.signal),
    )
    planAt(plan)
    return reply({ ...summary, plan })
  },
)
server.registerTool(
  'picidae_report',
  {
    description: 'Read a Picidae report directory or report.json and summarize up to 20 non-passing results.',
    inputSchema: { report: path },
    annotations: readOnly,
  },
  async ({ report }) => reportAt(report),
)

server.registerTool(
  'picidae_run',
  {
    description:
      'Replay via Picidae. By default Picidae creates and closes an ego-browser Task Space per case. No external browser setup or browser skill needed. Choose dist, local, or an allowed HTTPS origin with entries. Cloud mode fetches frontend assets and blocks API calls. Playwright is an explicit baseline.',
    inputSchema: {
      plan: path,
      recordVideo: z
        .boolean()
        .default(false)
        .describe('Record each case as WebM (Playwright) or MP4 (Ego with ffmpeg)'),
      dist: path.optional(),
      local: z.string().url().optional(),
      origin: z
        .string()
        .url()
        .optional()
        .describe('HTTPS origin enabled by --allow-origin: ' + (allowedOrigins.join(', ') || 'none')),
      entries: z
        .array(z.string().regex(/^\/(?!\/)[^,?#\\\s]*$/))
        .min(1)
        .optional(),
      widths: z.array(z.number().int().min(240).max(4096)).min(1).max(10).optional(),
      concurrency: z.number().int().min(1).max(16).default(1),
      backend: z.enum(['ego', 'playwright']).default(defaultWebBackend),
    },
  },
  async ({ plan, dist, local, origin, entries, widths, concurrency, backend, recordVideo }, extra) => {
    if ([dist, local, origin].filter(Boolean).length !== 1) throw Error('Choose exactly one of dist, local or origin')
    if (origin && !allowedOrigins.includes(origin)) throw Error('HTTPS origin not enabled by --allow-origin')
    if (Boolean(origin) !== Boolean(entries)) throw Error('Provide entries only and always with origin')
    const { location, plan: parsedPlan } = planAt(plan)
    const out = join(workspace(), 'report')
    const lifecycle = AbortSignal.any([extra.signal, shutdown.signal, AbortSignal.timeout(300000)])
    lifecycle.throwIfAborted()
    const report = await runWebReplay({
      plan: location,
      out,
      webBackend: backend,
      dist: dist ? input(dist) : undefined,
      local,
      origin,
      entries: entries?.join(','),
      widths: widths?.join(','),
      concurrency,
      recordVideo,
      signal: lifecycle,
      quiet: true,
    })
    lifecycle.throwIfAborted()
    writeReportArtifacts(out, report, parsedPlan)
    return reportAt(out)
  },
)

const sessions = new Map<string, Awaited<ReturnType<typeof startVerification>>>()
const viewport = z.number().int().min(240).max(4096)
const webTarget = { dist: path.optional(), local: z.string().url().optional() }
function target(dist?: string, local?: string) {
  if (Boolean(dist) === Boolean(local)) throw Error('Choose one of dist or local')
  return dist ? { dist: input(dist) } : { local }
}
const verifierModel = {
  model: values['verifier-model'],
  provider: values['verifier-provider'],
  endpoint: values['verifier-endpoint'],
}
server.registerTool(
  'picidae_initialize',
  {
    description:
      'Before editing, reproduce an issue on the buggy Web build and seal the Patch-Blind verification plan. Supply an existing plan or an issue for model exploration.',
    inputSchema: {
      ...webTarget,
      plan: path.optional(),
      issue: z.string().trim().min(1).optional(),
      screenshots: z.array(path).max(4).optional(),
      width: viewport.default(1440),
      maxRounds: z.number().int().min(1).max(20).default(3),
      backend: z.enum(['ego', 'playwright']).default(defaultWebBackend),
    },
  },
  async ({ dist, local, issue, screenshots, plan, width, maxRounds, backend }, extra) => {
    if (Boolean(plan) === Boolean(issue)) throw Error('Choose one of plan or issue')
    if (plan && screenshots?.length) throw Error('Screenshots require issue exploration')
    const referenceImages = screenshots?.map(file => {
      const image = input(file)
      const stat = statSync(image)
      if (
        !stat.isFile() ||
        stat.size > 10 * 1024 * 1024 ||
        readFileSync(image).subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
      )
        throw Error('Expected a PNG up to 10 MiB')
      return image
    })
    const baseline = target(dist, local)
    const signal = AbortSignal.any([extra.signal, shutdown.signal, AbortSignal.timeout(300000)])
    const dir = workspace()
    const draft = plan
      ? planAt(plan).plan
      : (
          await exploreIssue({
            ...baseline,
            intent: issue!,
            referenceImages,
            width,
            webBackend: backend,
            signal,
            explorer: modelClient(verifierModel),
            outDir: join(dir, 'explore'),
          })
        ).plan
    const loop = await startVerification({
      plan: draft,
      baseline,
      out: join(dir, 'verification'),
      width,
      maxRounds,
      replay: { ...verifierModel, webBackend: backend },
      signal,
    })
    const session = randomUUID()
    sessions.set(session, loop)
    return reply(values['verdict-only'] ? { session, maxRounds } : { session, ...loop.info })
  },
)
server.registerTool(
  'picidae_verify',
  {
    description:
      'Replay one rebuilt Web candidate against the sealed Patch-Blind plan. Repair only on repair, review blocked evidence, and finish on submit or stop. Reuse the same session.',
    inputSchema: { ...webTarget, session: z.string().uuid() },
  },
  async ({ session, dist, local }, extra) => {
    const loop = sessions.get(session)
    if (!loop) throw Error('Unknown or closed verification session')
    const signal = AbortSignal.any([extra.signal, shutdown.signal, AbortSignal.timeout(300000)])
    try {
      const result = await loop.verify(target(dist, local), signal)
      return reply(
        values['verdict-only'] ? { round: result.round, action: result.action, overall: result.overall } : result,
      )
    } finally {
      if (loop.closed) sessions.delete(session)
    }
  },
)

if (values['allow-desktop']) {
  const desktopScheduler = new SessionScheduler()
  server.registerTool(
    'picidae_run_desktop',
    {
      description:
        'Picidae attaches to an existing window per case and releases its own session on completion or cancellation. Window-scoped locks allow distinct windows to run concurrently while serializing calls to the same window. Native uses Windows UI Automation, macOS AX or X11. For Electron/Chromium supply a loopback CDP endpoint and window title. User windows stay open.',
      inputSchema: {
        plan: path,
        window: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Explicit title override. Otherwise use the case or plan window.'),
        pid: z.number().int().positive().max(2147483647).optional(),
        processName: z.string().min(1).optional(),
        routing: z.enum(['tiered', 'semantic', 'vision']).optional(),
        overlay: z.boolean().optional(),
        axMode: z.enum(['standard', 'swiftui', 'electron']).optional(),
        cdpEndpoint: z.string().url().optional(),
        cdpUrl: z.string().min(1).optional(),
      },
    },
    async ({ plan, window, pid, processName, routing, overlay, axMode, cdpEndpoint, cdpUrl }, extra) => {
      const { plan: parsedPlan } = planAt(plan)
      if (cdpEndpoint) {
        if (pid || processName || routing || overlay || axMode) throw Error('Native options cannot be used with CDP')
        if (!window) throw Error('CDP requires a window title for takeover protection')
      } else if (cdpUrl) {
        throw Error('cdpUrl requires cdpEndpoint')
      }
      const keys = parsedPlan.cases.map(c =>
        resourceLockKey({
          target: 'desktop',
          window: window ?? c.window ?? parsedPlan.window,
          pid,
          processName,
          cdpEndpoint,
        }),
      )
      const lifecycle = AbortSignal.any([extra.signal, shutdown.signal, AbortSignal.timeout(300000)])
      return desktopScheduler.withResources(
        keys,
        async () => {
          const out = join(workspace(), 'report')
          lifecycle.throwIfAborted()
          const report = await runDesktopReplay({
            plan: parsedPlan,
            outDir: out,
            window,
            pid,
            processName,
            routing,
            overlay,
            axMode,
            cdpEndpoint,
            cdpUrl,
            cuModel: routing !== 'semantic' ? values['cu-model'] : undefined,
            cuEndpoint: routing !== 'semantic' ? values['cu-endpoint'] : undefined,
            signal: lifecycle,
          })
          lifecycle.throwIfAborted()
          writeReportArtifacts(out, report, parsedPlan)
          return reportAt(out)
        },
        lifecycle,
      )
    },
  )
}
// Bind an opaque session at launch. Tool callers cannot choose a URL, command or local file.
if (values['vm-session']) {
  const snapshot = values['vm-snapshot'] && input(values['vm-snapshot'])
  if (Boolean(snapshot) === Boolean(values['vm-port'])) throw Error('Specify one guest or snapshot')
  server.registerTool(
    'picidae_verify_task_result',
    {
      description: 'Independently inspect a delivered OSWorld task result',
      inputSchema: z.strictObject({ intent: z.string().trim().min(1), session: z.string().min(1) }),
    },
    async ({ intent, session }, { signal }) => {
      try {
        if (session !== values['vm-session']) throw Error('Unknown VM session')
        const source =
          snapshot && existsSync(join(snapshot, 'partial.txt'))
            ? { partial: readFileSync(input(join(snapshot, 'partial.txt')), 'utf8') }
            : snapshot
              ? {
                  async perform() {},
                  async settle() {},
                  async text() {
                    return readFileSync(input(join(snapshot, 'evidence.json')), 'utf8')
                  },
                  async screenshot(path: string) {
                    writeFileSync(path, readFileSync(input(join(snapshot, 'explore-0.png'))))
                  },
                }
              : guestSession(Number(values['vm-port']), signal, values['vm-active'], Number(values['vm-browser-port']))
        const program = values['vm-program']
          ? input(values['vm-program'])
          : join(root, 'task-' + createHash('sha256').update(intent).digest('hex') + '.json')
        if (existsSync(program)) input(program)
        const judge = verifierModel.model
          ? modelClient(verifierModel)
          : async () => {
              throw Error('This program requires a verifier model')
            }
        return reply(await verifyTaskResult(intent, source, judge, workspace(), program))
      } catch (error) {
        return reply({
          verdict: 'ERROR',
          checks: [],
          unmet: [],
          unknown: [intent],
          feedback: 'Verification unavailable',
          error: String(error),
        })
      }
    },
  )
}
await server.connect(new StdioServerTransport())
