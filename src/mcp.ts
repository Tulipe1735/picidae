#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { runCli } from './cli.ts'
import { bundleDir, computeOracleHash, readPlan } from './plans.ts'
import { resourceLockKey, SessionScheduler } from './scheduler.ts'
import { assertValidPlan, defaultWebBackend } from './schemas.ts'
import { triageReport } from './triage.ts'
import { bootstrapVerifier, evolveVerifier, verifyCandidatesParallel } from './verifier.ts'

const { values } = parseArgs({
  options: {
    root: { type: 'string' },
    'cu-model': { type: 'string' },
    'cu-endpoint': { type: 'string' },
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

// Isolate CLI progress output from the JSON-RPC stream. No shell or agent-provided flags.
async function invoke(args: string[], signal: AbortSignal) {
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [cli, ...args], {
      cwd: root,
      windowsHide: true,
      signal,
      timeout: 300000,
      maxBuffer: 8388608,
    })
    return stdout
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string }
    if (e.code === 1 && args[0] === 'doctor' && e.stdout) return e.stdout
    throw Error(e.stderr?.trim().slice(0, 2000) || 'Picidae process failed, timed out or was cancelled')
  }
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
    oracleGeneration: plan?.oracleEvolution?.generation ?? 1,
    oracleHash: plan?.oracleEvolution?.oracleHash ?? (plan ? computeOracleHash(plan) : null),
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

const readOnly = { readOnlyHint: true, openWorldHint: false }
server.registerTool(
  'picidae_doctor',
  { description: 'Check local Picidae runtime and backend availability.', inputSchema: {}, annotations: readOnly },
  async (_, extra) => reply(JSON.parse(await invoke(['doctor', '--json'], extra.signal))),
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
    const args = ['tla', '--spec', input(spec), '--controls', input(controls)]
    const plan = join(workspace(), 'plan')
    const summary = JSON.parse(await invoke([...args, '--out', plan], extra.signal))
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

async function run(file: string, args: string[], signal: AbortSignal) {
  const { location } = planAt(file)
  const job = workspace()
  const out = join(job, 'report')
  // Use a clean config directory so project startup commands and saved credentials are not inherited.
  const lifecycle = AbortSignal.any([signal, shutdown.signal, AbortSignal.timeout(300000)])
  lifecycle.throwIfAborted()
  await runCli(['run', '--repo', job, '--plan', location, '--out', out, ...args], { signal: lifecycle, quiet: true })
  lifecycle.throwIfAborted()
  return reportAt(out)
}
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
    const args =
      origin && entries
        ? ['--origin', origin, '--entries', entries.join(',')]
        : dist
          ? ['--dist', input(dist)]
          : ['--local', local as string]
    if (recordVideo) args.push('--record-video')
    if (widths) args.push('--widths', widths.join(','))
    if (concurrency > 1) args.push('--concurrency', String(concurrency))
    return run(plan, ['--target', 'web', '--web-backend', backend, ...args], extra.signal)
  },
)

server.registerTool(
  'picidae_bootstrap',
  {
    description:
      'Initialize Generation 1 of a Monotonic RSI Patch-Blind Verifier: enforces the Discriminative Gate (fails on buggy baseline) and stamps lineage metadata into oracle.spec.',
    inputSchema: {
      plan: path,
      issueId: z.string().min(1).optional(),
      dist: path.optional(),
      local: z.string().url().optional(),
      origin: z.string().url().optional(),
      entries: z
        .array(z.string().regex(/^\/(?!\/)[^,?#\\\s]*$/))
        .min(1)
        .optional(),
      widths: z.array(z.number().int().min(240).max(4096)).min(1).max(10).optional(),
      backend: z.enum(['ego', 'playwright']).default(defaultWebBackend),
      allowUnverified: z.boolean().default(false),
    },
  },
  async ({ plan, issueId, dist, local, origin, entries, widths, backend, allowUnverified }, extra) => {
    if ([dist, local, origin].filter(Boolean).length !== 1) throw Error('Choose exactly one of dist, local or origin')
    if (origin && !allowedOrigins.includes(origin)) throw Error('HTTPS origin not enabled by --allow-origin')
    if (Boolean(origin) !== Boolean(entries)) throw Error('Provide entries only and always with origin')
    const { location } = planAt(plan)
    const outDir = join(workspace(), 'rsi-verifier')
    const lifecycle = AbortSignal.any([extra.signal, shutdown.signal, AbortSignal.timeout(300000)])
    const result = await bootstrapVerifier({
      plan: location,
      outDir,
      issueId,
      allowUnverified,
      replay: {
        webBackend: backend,
        dist: dist ? input(dist) : undefined,
        local,
        origin,
        entries: entries?.join(','),
        widths: widths?.join(','),
        signal: lifecycle,
        quiet: true,
      },
    })
    return reply({
      plan: result.planDir,
      generation: result.generation,
      oracleHash: result.oracleHash,
      discriminativeGatePassed: result.discriminativeGatePassed,
      failedCheckCount: result.failedCheckCount,
      baselineReport: result.baselineReportPath,
      baselineOverall: result.baselineTriage.overall,
    })
  },
)

server.registerTool(
  'picidae_evolve',
  {
    description:
      'Monotonically evolve an existing Patch-Blind verifier (O_t -> O_{t+1}) by appending newly discovered checks from Pass-Then-Probe or Differential Co-Evolution without deleting or weakening prior checks.',
    inputSchema: {
      plan: path,
      reason: z.enum(['pass_then_probe', 'differential_refinement', 'sharpen_rubric']),
      caseIndex: z.number().int().min(0).default(0),
      addedChecks: z
        .array(
          z.object({
            kind: z.enum([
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
              'invariant',
              'visual',
              'noConsoleError',
              'consoleContains',
            ]),
            target: z.string().default(''),
            expected: z.string().default(''),
            basis: z.string().optional(),
            atStep: z.number().int().min(1).optional(),
            atPath: z.string().min(1).optional(),
          }),
        )
        .min(1),
      counterexampleCandidateIds: z.array(z.string().min(1)).optional(),
      summary: z.string().optional(),
    },
  },
  async ({ plan, reason, caseIndex, addedChecks, counterexampleCandidateIds, summary }) => {
    const { location } = planAt(plan)
    const result = await evolveVerifier({
      planDir: location,
      reason,
      caseIndex,
      addedChecks,
      counterexampleCandidateIds,
      summary,
    })
    return reply({
      plan: result.planDir,
      generation: result.generation,
      parentOracleHash: result.parentOracleHash,
      oracleHash: result.oracleHash,
      addedCheckCount: result.addedCheckCount,
      entry: result.entry,
    })
  },
)

server.registerTool(
  'picidae_verify_candidates',
  {
    description:
      'Verify multiple candidate patches in parallel against the current Monotonic RSI oracle generation O_t (Best-of-N Verifier-in-the-Loop). Asserts oracleHash integrity during evaluation and returns ranked verdicts with Coding Agent feedback.',
    inputSchema: {
      plan: path,
      candidates: z
        .array(
          z.object({
            id: z.string().min(1),
            dist: path.optional(),
            local: z.string().url().optional(),
            origin: z.string().url().optional(),
            entries: z
              .array(z.string().regex(/^\/(?!\/)[^,?#\\\s]*$/))
              .min(1)
              .optional(),
          }),
        )
        .min(1)
        .max(16),
      widths: z.array(z.number().int().min(240).max(4096)).min(1).max(10).optional(),
      concurrency: z.number().int().min(1).max(16).optional(),
      backend: z.enum(['ego', 'playwright']).default(defaultWebBackend),
    },
  },
  async ({ plan, candidates, widths, concurrency, backend }, extra) => {
    const { location } = planAt(plan)
    const normalized = candidates.map(c => {
      if ([c.dist, c.local, c.origin].filter(Boolean).length !== 1) {
        throw Error(`Candidate ${c.id}: choose exactly one of dist, local or origin`)
      }
      if (c.origin && !allowedOrigins.includes(c.origin)) {
        throw Error(`Candidate ${c.id}: HTTPS origin not enabled by --allow-origin`)
      }
      if (Boolean(c.origin) !== Boolean(c.entries)) {
        throw Error(`Candidate ${c.id}: provide entries only and always with origin`)
      }
      return {
        id: c.id,
        dist: c.dist ? input(c.dist) : undefined,
        local: c.local,
        origin: c.origin,
        entries: c.entries?.join(','),
      }
    })
    const outDir = join(workspace(), 'candidates')
    const lifecycle = AbortSignal.any([extra.signal, shutdown.signal, AbortSignal.timeout(300000)])
    const summary = await verifyCandidatesParallel({
      planDir: location,
      outDir,
      candidates: normalized,
      concurrency,
      signal: lifecycle,
      replay: {
        webBackend: backend,
        widths: widths?.join(','),
        quiet: true,
      },
    })
    return reply(summary as unknown as Record<string, unknown>)
  },
)
const shutdown = new AbortController()
const stop = () => {
  shutdown.abort(Error('MCP server shutting down'))
  process.stdin.pause()
}
process.stdin.once('end', stop)
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
server.server.onclose = stop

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
      const effectiveWindow = window ?? parsedPlan.window ?? parsedPlan.cases.find(c => c.window)?.window
      const lockKey = resourceLockKey({
        target: 'desktop',
        window: effectiveWindow,
        pid,
        processName,
        cdpEndpoint,
      })
      const args = ['--target', 'desktop']
      if (window) args.push('--window=' + window)
      if (cdpEndpoint) {
        if (pid || processName || routing || overlay || axMode) throw Error('Native options cannot be used with CDP')
        if (!window) throw Error('CDP requires a window title for takeover protection')
        args.push('--cdp-endpoint=' + cdpEndpoint)
        if (cdpUrl) args.push('--cdp-url=' + cdpUrl)
      } else {
        if (cdpUrl) throw Error('cdpUrl requires cdpEndpoint')
        if (pid) args.push('--pid=' + pid)
        if (processName) args.push('--process-name=' + processName)
        if (routing) args.push('--routing=' + routing)
        if (overlay) args.push('--overlay')
        if (axMode) args.push('--ax-mode=' + axMode)
        if (values['cu-model'] && routing !== 'semantic') {
          args.push('--cu-model=' + values['cu-model'])
          if (values['cu-endpoint']) args.push('--cu-endpoint=' + values['cu-endpoint'])
        }
      }
      const lifecycle = AbortSignal.any([extra.signal, shutdown.signal, AbortSignal.timeout(300000)])
      return desktopScheduler.withResource(lockKey, () => run(plan, args, lifecycle), lifecycle)
    },
  )
}
await server.connect(new StdioServerTransport())
