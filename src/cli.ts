#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ParseArgsConfig } from 'node:util'
import { parseArgs } from 'node:util'
import { generate } from './agent.ts'
import { createAuditLog } from './audit.ts'
import { openCdpWindow } from './cdp.ts'
import { egoCommand } from './ego-bridge.ts'
import { findChromeExecutable } from './executor.ts'
import { runGenerate } from './generate.ts'
import { visualLocator } from './grounding.ts'
import type { IntentEntry } from './intents.ts'
import { buildGrillingBrief, parseIntentCatalog, reconcileIntents } from './intents.ts'
import type { ModelClientOptions } from './model.ts'
import { modelClient } from './model.ts'
import { findRustNativeBinary, nativePlatform, openNativeWindow, parseAxMode } from './native.ts'
import { evaluate } from './oracle.ts'
import { bundleDir, persistRepair, readPlan, reportPlan, savePlan } from './plans.ts'
import { healPlan } from './repair.ts'
import { runWebReplay } from './replay.ts'
import { renderHtmlReport } from './report_html.ts'
import type {
  ExecutionContext,
  PicidaeConfig,
  ReportRow,
  TraceEntry,
  VerificationPlan,
  VerificationReport,
} from './schemas.ts'
import { assertValidConfig, assertValidPlan, executionContextHash, normalizeExecutionContext } from './schemas.ts'
import { repository } from './source.ts'
import { triageReport } from './triage.ts'
import { bootstrapVerifier, evolveVerifier, verifyCandidatesParallel } from './verifier.ts'

const PACKAGE_VERSION: string = (() => {
  try {
    const pkgPath = join(dirname(realpathSync(new URL(import.meta.url))), '..', 'package.json')
    return (JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string }).version ?? '0.1.0'
  } catch {
    return '0.1.0'
  }
})()

function parseOptionalInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const n = Number(value)
  if (!Number.isInteger(n)) throw Error(`Expected integer value, got: ${String(value)}`)
  return n
}

function modelOptsFromCli(opts: Record<string, any>, onAudit?: ModelClientOptions['onAudit']): ModelClientOptions {
  return {
    model: opts.model,
    provider: opts.provider,
    endpoint: opts.endpoint,
    reasoning: opts.reasoning,
    retries: parseOptionalInt(opts.retries),
    retryWindowMs: parseOptionalInt(opts['retry-window-ms']),
    maxOutputRetries: parseOptionalInt(opts['max-output-retries']),
    ...(onAudit ? { onAudit } : {}),
  }
}

function buildExecutionContext(
  base: ExecutionContext | undefined,
  constraints: string[] | undefined,
  overrides: Partial<ExecutionContext> = {},
): ExecutionContext | undefined {
  return normalizeExecutionContext({
    ...base,
    ...overrides,
    ...(constraints?.length ? { constraints: [...(base?.constraints ?? []), ...constraints] } : {}),
  })
}

export function loadConfig(repoDir: string): PicidaeConfig {
  for (const name of ['picidae.config.json', 'av.config.json']) {
    const file = join(repoDir, name)
    if (existsSync(file)) {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      assertValidConfig(parsed)
      return parsed
    }
  }
  return {}
}

export function initProject(repoDir: string) {
  const configPath = join(repoDir, 'picidae.config.json')
  const verDir = join(repoDir, 'verification')
  const plansDir = join(verDir, 'plans')
  const intentPath = join(verDir, 'intent.md')
  mkdirSync(plansDir, { recursive: true })
  const created: string[] = []
  if (!existsSync(configPath)) {
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          intentFile: 'verification/intent.md',
          plansDir: 'verification/plans',
          target: 'web',
          web: { localUrl: 'http://127.0.0.1:3000', startCommand: '', storageState: '' },
          desktop: { platform: nativePlatform(), overlay: false, routing: 'tiered' },
          privacy: 'local-only',
        },
        null,
        2,
      ) + '\n',
    )
    created.push(configPath)
  }
  if (!existsSync(intentPath)) {
    writeFileSync(
      intentPath,
      `# Verification Intents

<!--
  Use stable i18n-style keys: ## [domain.feature.case] Title
  Run \`peck grill\` to discover uncovered UI surfaces and draft intents without implementation bias.
  Run \`peck sync\` to reconcile intent.md, verification/plans/*/, and git diff.
-->

## [example.preview] Fill and preview
- target: web
- route: /

Fill "Title" with "Sample" and click "Preview". Show "Ready Sample".
`,
    )
    created.push(intentPath)
  }
  return { configPath, intentPath, plansDir, created }
}

export function runDoctor() {
  const nodeMajor = Number(process.versions.node.split('.')[0])
  const chrome = findChromeExecutable()
  const { bin } = egoCommand()
  const probe = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 5000, windowsHide: true })
  const egoVersion = probe.status === 0 ? (probe.stdout + probe.stderr).match(/ego-browser ([\d.]+)/)?.[1] : null
  let gitVersion: string | null = null
  try {
    gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    gitVersion = null
  }
  const rustLinux = findRustNativeBinary('x11')
  const rustWin32 = findRustNativeBinary('win32')
  let rustCapabilities: unknown = null
  const activeRust = findRustNativeBinary(nativePlatform())
  if (activeRust) {
    const res = spawnSync(activeRust, ['capabilities'], { encoding: 'utf8', timeout: 3000 })
    if (res.status === 0 && res.stdout.trim()) {
      try {
        rustCapabilities = JSON.parse(res.stdout)
      } catch {
        rustCapabilities = res.stdout.trim()
      }
    }
  }
  let rustcVersion: string | null = null
  for (const rustcBin of ['rustc', join(homedir(), '.cargo', 'bin', 'rustc')]) {
    try {
      rustcVersion = execFileSync(rustcBin, ['--version'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
      if (rustcVersion) break
    } catch {
      // try next candidate
    }
  }
  const checks = {
    node: {
      ok: nodeMajor >= 22,
      version: process.versions.node,
      typescript: (process.features as any)?.typescript ?? null,
    },
    git: { ok: Boolean(gitVersion), version: gitVersion },
    ego: { ok: Boolean(egoVersion), version: egoVersion ?? null, executablePath: bin },
    chrome: {
      ok: Boolean(chrome) || process.platform === 'win32',
      executablePath: chrome ?? (process.platform === 'win32' ? 'channel:chrome' : null),
    },
    nativeRust: {
      ok: Boolean(activeRust),
      linuxBinary: rustLinux,
      win32Binary: rustWin32,
      macosBinary: findRustNativeBinary('macos'),
      capabilities: rustCapabilities,
      rustc: rustcVersion,
    },
  }
  return {
    ok: checks.node.ok && checks.git.ok && (checks.ego.ok || checks.chrome.ok),
    platform: process.platform,
    checks,
  }
}

function resolvePaths(opts: Record<string, any>) {
  const repoDir = resolve(opts.repo || process.cwd())
  const config = loadConfig(repoDir)
  const intentFile = resolve(repoDir, opts.intents || config.intentFile || 'verification/intent.md')
  const plansDir = resolve(repoDir, opts.plans || config.plansDir || 'verification/plans')
  return { repoDir, config, intentFile, plansDir }
}

function findIntentEntry(intentFile: string | undefined, plan: VerificationPlan | null): IntentEntry | null {
  if (!intentFile || !existsSync(intentFile) || !plan) return null
  const catalog = parseIntentCatalog(readFileSync(intentFile, 'utf8'))
  if (plan.intentId) return catalog.find(e => e.id === plan.intentId) || null
  return null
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

async function runDesktopPlan({
  plan,
  outDir,
  opts,
  config,
}: {
  plan: VerificationPlan
  outDir: string
  opts: Record<string, any>
  config: PicidaeConfig
}): Promise<VerificationReport> {
  const platform = opts.platform || config.desktop?.platform || nativePlatform()
  const routing = opts.routing || config.desktop?.routing || 'tiered'
  const overlay = Boolean(opts.overlay ?? config.desktop?.overlay)
  const zoom = Boolean(opts['cu-zoom'] ?? config.desktop?.zoom)
  const pid = Number(opts.pid || 0)
  const axMode = parseAxMode(opts['ax-mode'])
  const titlePattern = opts['title-pattern'] || config.desktop?.titlePattern
  const processName = opts['process-name'] || config.desktop?.processName
  const cdpEndpoint = opts['cdp-endpoint'] || config.desktop?.cdpEndpoint
  if (cdpEndpoint && axMode !== 'standard') throw Error('--ax-mode cannot be used with CDP')
  if (axMode !== 'standard' && !/^[1-9]\d*$/.test(opts.pid || '')) throw Error('Enhanced AX requires a positive --pid')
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
  const executionContext = buildExecutionContext(
    plan.executionContext ?? config.executionContext,
    opts['env-constraint'],
    {
      mode: cdpEndpoint ? 'cdp' : 'desktop',
      allowUpload: Boolean(opts['upload-root'] || config.web?.uploadRoot),
    },
  )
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
    !cdpEndpoint && opts['cu-model']
      ? visualLocator({
          model: opts['cu-model'],
          endpoint: opts['cu-endpoint'],
          privacy: opts.privacy || config.privacy || 'local-only',
          protocol: opts['cu-protocol'] || 'auto',
          zoom,
          retries: parseOptionalInt(opts.retries),
          onAudit: event => audit.record(event),
        })
      : null
  const judge = opts.model ? modelClient(modelOptsFromCli(opts, event => audit.record(event))) : null
  const started = new Date().toISOString()
  const results: ReportRow[] = []
  const signal: AbortSignal | undefined = opts.signal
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
          url: opts['cdp-url'],
          uploadRoot: opts['upload-root'] || config.web?.uploadRoot,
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
  return {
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
}

async function runWebPlan({
  planPath,
  outDir,
  opts,
  config,
}: {
  planPath: string
  outDir: string
  opts: Record<string, any>
  config: PicidaeConfig
}): Promise<VerificationReport> {
  const local = !opts.dist && !opts.origin ? opts.local || config.web?.localUrl : undefined
  const executionContext = buildExecutionContext(config.executionContext, opts['env-constraint'])
  return runWebReplay({
    webBackend: opts['web-backend'] ?? (opts.headed ? 'playwright' : config.web?.backend),
    headed: opts.headed,
    recordVideo: opts['record-video'],
    concurrency: parseOptionalInt(opts.concurrency),
    signal: opts.signal,
    quiet: opts.quiet,
    recheck: opts.recheck,
    plan: planPath,
    out: outDir,
    dist: opts.dist,
    origin: opts.origin,
    entries: opts.entries,
    local,
    mocks: opts.mocks,
    widths: opts.widths,
    model: opts.model,
    provider: opts.provider,
    endpoint: opts.endpoint,
    reasoning: opts.reasoning,
    retries: parseOptionalInt(opts.retries),
    retryWindowMs: parseOptionalInt(opts['retry-window-ms']),
    maxOutputRetries: parseOptionalInt(opts['max-output-retries']),
    executionContext,
    storageState: opts['storage-state'] || config.web?.storageState || undefined,
    startCmd: opts['start-cmd'] || config.web?.startCommand || undefined,
    readyUrl: opts['ready-url'] || config.web?.readyUrl || undefined,
    readyTimeout: opts['ready-timeout'] ?? config.web?.readyTimeout,
    uploadRoot: opts['upload-root'] || config.web?.uploadRoot || undefined,
    beforeHook: opts['before-hook'],
    afterHook: opts['after-hook'],
  })
}

type OptionDefs = NonNullable<ParseArgsConfig['options']>

const MODEL_OPTIONS: OptionDefs = {
  model: { type: 'string' },
  provider: { type: 'string' },
  endpoint: { type: 'string' },
  reasoning: { type: 'string' },
  retries: { type: 'string' },
  'retry-window-ms': { type: 'string' },
  'max-output-retries': { type: 'string' },
}

const COMMAND_OPTIONS: Record<string, OptionDefs> = {
  init: {
    repo: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
  doctor: {
    json: { type: 'boolean', default: false },
  },
  generate: {
    repo: { type: 'string' },
    intent: { type: 'string' },
    out: { type: 'string' },
    'env-constraint': { type: 'string', multiple: true },
    json: { type: 'boolean', default: false },
    ...MODEL_OPTIONS,
  },
  validate: {
    plan: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
  grill: {
    repo: { type: 'string' },
    intents: { type: 'string' },
    plans: { type: 'string' },
    spec: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
  sync: {
    repo: { type: 'string' },
    intents: { type: 'string' },
    plans: { type: 'string' },
    base: { type: 'string' },
    generate: { type: 'boolean', default: false },
    heal: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    ...MODEL_OPTIONS,
  },
  tla: {
    spec: { type: 'string' },
    controls: { type: 'string' },
    out: { type: 'string' },
    'check-intermediate': { type: 'boolean', default: false },
    'sanity-probe': { type: 'boolean', default: false },
    ...MODEL_OPTIONS,
  },
  property: {
    spec: { type: 'string' },
    out: { type: 'string' },
    seed: { type: 'string' },
    runs: { type: 'string' },
  },
  split: { plan: { type: 'string' }, out: { type: 'string' } },
  heal: {
    repo: { type: 'string' },
    intents: { type: 'string' },
    plan: { type: 'string' },
    write: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    ...MODEL_OPTIONS,
  },
  report: {
    in: { type: 'string' },
    out: { type: 'string' },
    plan: { type: 'string' },
    intents: { type: 'string' },
    embed: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
  run: {
    repo: { type: 'string' },
    intents: { type: 'string' },
    plans: { type: 'string' },
    plan: { type: 'string' },
    out: { type: 'string' },
    target: { type: 'string' },
    local: { type: 'string' },
    dist: { type: 'string' },
    origin: { type: 'string' },
    entries: { type: 'string' },
    mocks: { type: 'string' },
    widths: { type: 'string' },
    'web-backend': { type: 'string' },
    headed: { type: 'boolean', default: false },
    'record-video': { type: 'boolean', default: false },
    recheck: { type: 'string' },
    window: { type: 'string' },
    'title-pattern': { type: 'string' },
    'process-name': { type: 'string' },
    'cdp-endpoint': { type: 'string' },
    'cdp-url': { type: 'string' },
    pid: { type: 'string' },
    platform: { type: 'string' },
    'ax-mode': { type: 'string' },
    routing: { type: 'string' },
    'cu-model': { type: 'string' },
    'cu-endpoint': { type: 'string' },
    'cu-protocol': { type: 'string' },
    'cu-zoom': { type: 'boolean', default: false },
    privacy: { type: 'string' },
    'env-constraint': { type: 'string', multiple: true },
    'storage-state': { type: 'string' },
    'start-cmd': { type: 'string' },
    'ready-url': { type: 'string' },
    'ready-timeout': { type: 'string' },
    'upload-root': { type: 'string' },
    'before-hook': { type: 'string' },
    'after-hook': { type: 'string' },
    overlay: { type: 'boolean', default: false },
    concurrency: { type: 'string' },
    heal: { type: 'boolean', default: false },
    embed: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    ...MODEL_OPTIONS,
  },
  bootstrap: {
    plan: { type: 'string' },
    out: { type: 'string' },
    'issue-id': { type: 'string' },
    'web-backend': { type: 'string' },
    local: { type: 'string' },
    dist: { type: 'string' },
    origin: { type: 'string' },
    entries: { type: 'string' },
    mocks: { type: 'string' },
    widths: { type: 'string' },
    'allow-unverified': { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    ...MODEL_OPTIONS,
  },
  evolve: {
    plan: { type: 'string' },
    checks: { type: 'string' },
    reason: { type: 'string' },
    'case-index': { type: 'string' },
    summary: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
  'verify-candidates': {
    plan: { type: 'string' },
    candidates: { type: 'string' },
    out: { type: 'string' },
    'web-backend': { type: 'string' },
    widths: { type: 'string' },
    concurrency: { type: 'string' },
    json: { type: 'boolean', default: false },
    ...MODEL_OPTIONS,
  },
}

const COMMAND_HELP: Record<string, string> = {
  init: 'picidae init [--repo DIR] [--json]',
  doctor: 'picidae doctor [--json]',
  generate:
    'picidae generate --repo DIR --intent TEXT --out NEW_DIR --model MODEL [--provider ollama|chatml|openai] [--endpoint URL] [--reasoning LEVEL] [--retries N] [--env-constraint TEXT]... [--json]',
  validate: 'picidae validate --plan DIR_OR_FILE [--json]',
  grill: 'picidae grill [--repo DIR] [--spec FILE] [--intents FILE] [--plans DIR] [--json]',
  sync: 'picidae sync [--repo DIR] [--intents FILE] [--plans DIR] [--base REF] [--generate] [--heal] [--model MODEL] [--json]',
  tla: 'picidae tla --controls FILE (--spec oracle.tla.ts | --model MODEL) --out NEW_DIR [--check-intermediate] [--sanity-probe]',
  property: 'picidae property --spec property.json --out NEW_DIR [--seed N] [--runs N]',
  split: 'picidae split --plan FILE --out NEW_DIR',
  heal: 'picidae heal --plan DIR [--repo DIR] [--intents FILE] [--write] [--model MODEL] [--json]',
  run: 'picidae run --plan DIR --out DIR [--target web|desktop] [--web-backend ego|playwright] [--concurrency N] [--headed] [--record-video] [--recheck FILE] [--local URL|--dist DIR|--origin URL --entries PATHS|--window TITLE|--cdp-endpoint URL] [--cu-model MODEL --cu-zoom] [--env-constraint TEXT]... [--heal] [--embed] [--json]',
  bootstrap:
    'picidae bootstrap --plan DIR --out NEW_DIR (--local URL|--dist DIR|--origin URL --entries PATHS) [--issue-id ID] [--web-backend ego|playwright] [--allow-unverified] [--model MODEL] [--json]',
  evolve:
    'picidae evolve --plan RSI_DIR --checks added-checks.json --reason pass_then_probe|differential_refinement|sharpen_rubric [--case-index N] [--summary TEXT] [--json]',
  'verify-candidates':
    'picidae verify-candidates --plan RSI_DIR --candidates candidates.json --out NEW_DIR [--concurrency N] [--web-backend ego|playwright] [--model MODEL] [--json]',
  report: 'picidae report --in REPORT_OR_DIR [--out report.html] [--plan FILE] [--intents FILE] [--embed] [--json]',
}

function printHelp(command?: string) {
  if (command && COMMAND_HELP[command]) {
    console.log(`Usage:\n  ${COMMAND_HELP[command]}\n`)
    return
  }
  console.log(`Picidae CLI (picidae / peck) v${PACKAGE_VERSION}

Usage:
  ${COMMAND_HELP.init}
  ${COMMAND_HELP.doctor}
  ${COMMAND_HELP.generate}
  ${COMMAND_HELP.validate}
  ${COMMAND_HELP.grill}
  ${COMMAND_HELP.sync}
  ${COMMAND_HELP.tla}
  ${COMMAND_HELP.split}
  ${COMMAND_HELP.heal}
  ${COMMAND_HELP.run}
  ${COMMAND_HELP.report}

Global flags:
  -h, --help      Show help (use \`picidae <command> --help\` for command usage)
  -v, --version   Print Picidae version
`)
}

export async function runCli(
  argv: string[] = process.argv.slice(2),
  context: { signal?: AbortSignal; quiet?: boolean } = {},
): Promise<number> {
  const [command, ...rest] = argv
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    printHelp(command === 'help' ? rest[0] : undefined)
    return 0
  }
  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(PACKAGE_VERSION)
    return 0
  }
  const optionSchema = COMMAND_OPTIONS[command]
  if (!optionSchema) throw Error(`Unknown command: ${command}`)
  if (rest.includes('--help') || rest.includes('-h')) {
    printHelp(command)
    return 0
  }

  const { values: opts } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: optionSchema,
  }) as { values: Record<string, any> }

  if (command === 'generate') {
    if (!opts.repo || !opts.intent || !opts.out || !opts.model) {
      throw Error('Provide --repo DIR --intent TEXT --out NEW_DIR --model MODEL')
    }
    const { config } = resolvePaths(opts)
    const executionContext = buildExecutionContext(config.executionContext, opts['env-constraint'])
    const plan = await runGenerate({
      repo: resolve(opts.repo),
      intent: opts.intent,
      out: resolve(opts.out),
      executionContext,
      ...modelOptsFromCli(opts),
      quiet: Boolean(opts.json || context.quiet),
    })
    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            out: resolve(opts.out),
            cases: plan.cases.length,
            executionContextHash: executionContextHash(plan.executionContext),
          },
          null,
          2,
        ),
      )
    }
    return 0
  }

  if (command === 'validate') {
    if (!opts.plan) throw Error('Provide --plan DIR_OR_FILE')
    const planPath = resolve(opts.plan)
    const plan = readPlan(planPath)
    assertValidPlan(plan)
    const steps = plan.cases.reduce((n, c) => n + c.steps.length, 0)
    const checks = plan.cases.reduce((n, c) => n + c.checks.length, 0)
    const semanticChecks = plan.cases.reduce((n, c) => n + c.checks.filter(chk => chk.kind === 'meaning').length, 0)
    const summary = {
      ok: true,
      plan: planPath,
      cases: plan.cases.length,
      steps,
      checks,
      semanticChecks,
      executionContextHash: executionContextHash(plan.executionContext),
    }
    console.log(
      opts.json
        ? JSON.stringify(summary, null, 2)
        : `Valid plan: ${summary.cases} case(s), ${summary.steps} step(s), ${summary.checks} check(s) (${summary.semanticChecks} semantic)`,
    )
    return 0
  }

  if (command === 'init') {
    const repoDir = resolve(opts.repo || process.cwd())
    const result = initProject(repoDir)
    console.log(
      opts.json
        ? JSON.stringify(result, null, 2)
        : `Initialized in ${repoDir}\nCreated: ${result.created.join(', ') || '(already initialized)'}`,
    )
    return 0
  }

  if (command === 'doctor') {
    const result = runDoctor()
    if (opts.json) console.log(JSON.stringify(result, null, 2))
    else {
      console.log(`Platform: ${result.platform}`)
      console.log(`Node:     ${result.checks.node.version} (${result.checks.node.ok ? 'OK' : 'NEED >=22'})`)
      console.log(`Git:      ${result.checks.git.version || 'MISSING'}`)
      console.log(`Ego:      ${result.checks.ego.version ?? 'MISSING (use --web-backend playwright for the baseline)'}`)
      console.log(`Chrome:   ${result.checks.chrome.executablePath || 'MISSING'}`)
      console.log(
        `Native:   ${result.checks.nativeRust.ok ? 'Rust binary ready' : 'Rust binary missing (run `npm run native:build`)'}`,
      )
    }
    return result.ok ? 0 : 1
  }

  if (command === 'grill') {
    const { repoDir, intentFile, plansDir } = resolvePaths(opts)
    const brief = buildGrillingBrief({
      repoDir,
      specFile: opts.spec ? resolve(opts.spec) : null,
      intentFile,
      plansDir,
    })
    console.log(JSON.stringify(brief, null, 2))
    return 0
  }

  if (command === 'tla') {
    if (!opts.controls || !opts.out || !!opts.spec === !!opts.model) {
      throw Error('Provide --controls FILE, --out NEW_DIR and exactly one of --spec or --model')
    }
    if (existsSync(opts.out)) throw Error('Output directory already exists')
    const { draftOracle, explore, probeOracleSanity, summarizeTlaSpec } = await import('./tla.ts')
    const raw = readFileSync(opts.controls, 'utf8')
    const controls = JSON.parse(raw)
    const source = opts.spec ? readFileSync(opts.spec, 'utf8') : await draftOracle(modelClient(opts), controls)
    const { plan, ...summary } = await explore(source, controls, {
      checkIntermediate: Boolean(opts['check-intermediate']),
    })
    const sanity = opts['sanity-probe'] ? await probeOracleSanity(source, controls) : undefined
    const audit = summarizeTlaSpec(source)
    mkdirSync(opts.out)
    writeFileSync(join(opts.out, 'oracle.tla.ts'), source)
    writeFileSync(join(opts.out, 'controls.json'), raw)
    savePlan(opts.out, plan)
    console.log(
      JSON.stringify({
        ...summary,
        auditSummary: audit.summaryLines,
        ...(sanity ? { sanity } : {}),
      }),
    )
    return 0
  }

  if (command === 'property') {
    if (!opts.spec || !opts.out) {
      throw Error('Provide --spec FILE --out NEW_DIR')
    }
    if (existsSync(opts.out)) throw Error('Output directory already exists')
    const { compilePropertyPlan } = await import('./property.ts')
    const raw = readFileSync(opts.spec, 'utf8')
    const spec = JSON.parse(raw)
    if (opts.seed !== undefined) spec.seed = parseOptionalInt(opts.seed)
    if (opts.runs !== undefined) spec.numRuns = parseOptionalInt(opts.runs)
    const { plan, ...summary } = compilePropertyPlan(spec)
    mkdirSync(opts.out)
    writeFileSync(join(opts.out, 'property.spec.json'), raw)
    savePlan(opts.out, plan)
    console.log(JSON.stringify(summary))
    return 0
  }

  if (command === 'split') {
    if (!opts.plan || !opts.out) throw Error('Provide --plan FILE --out NEW_DIR')
    const plan = readPlan(opts.plan)
    mkdirSync(opts.out)
    savePlan(opts.out, plan)
    return 0
  }

  if (command === 'sync') {
    const { repoDir, intentFile, plansDir } = resolvePaths(opts)
    const state = reconcileIntents({ repoDir, intentFile, plansDir, base: opts.base })
    const actionsTaken: Array<Record<string, unknown>> = []
    if (opts.generate) {
      if (!opts.model) throw Error('--generate requires --model')
      const call = modelClient(opts)
      const repo = repository(repoDir)
      const entries = new Map(parseIntentCatalog(readFileSync(intentFile, 'utf8')).map(e => [e.id, e]))
      mkdirSync(plansDir, { recursive: true })
      for (const item of state.items) {
        if (!['MISSING_PLAN', 'INTENT_EVOLVED'].includes(item.status)) continue
        const entry = entries.get(item.id)!
        const plan = await generate({ intent: entry.intent, repo, call, record: () => {} })
        plan.intentId = entry.id
        plan.intentHash = entry.hash
        const dest = (item.file && bundleDir(item.file)) || join(plansDir, entry.id)
        savePlan(dest, plan)
        actionsTaken.push({ id: item.id, action: 'generated', file: dest })
      }
    }
    if (opts.heal) {
      const entries = existsSync(intentFile)
        ? new Map(parseIntentCatalog(readFileSync(intentFile, 'utf8')).map(e => [e.id, e]))
        : new Map<string, IntentEntry>()
      const call = opts.model ? modelClient(opts) : null
      for (const item of state.items) {
        if (item.status !== 'PLAN_STALE' || !item.file) continue
        const plan = readPlan(item.file)
        const result = await healPlan({ plan, repoDir, intentEntry: entries.get(item.id) || null, call })
        if (result.changes.length) {
          persistRepair(item.file, result.bindings)
          actionsTaken.push({ id: item.id, action: 'healed', file: item.file, changes: result.changes.length })
        }
      }
    }
    const output = { ...state, actionsTaken }
    console.log(JSON.stringify(output, null, 2))
    return 0
  }

  if (command === 'heal') {
    if (!opts.plan) throw Error('Provide --plan FILE')
    const { repoDir, intentFile } = resolvePaths(opts)
    const planPath = resolve(opts.plan)
    const plan = readPlan(planPath)
    const intentEntry = findIntentEntry(intentFile, plan)
    const call = opts.model ? modelClient(opts) : null
    const result = await healPlan({ plan, repoDir, intentEntry, call })
    if (opts.write && result.changes.length) {
      persistRepair(planPath, result.bindings)
    }
    console.log(
      JSON.stringify(
        {
          plan: planPath,
          written: Boolean(opts.write && result.changes.length),
          healed: result.healed,
          partial: result.partial,
          changes: result.changes,
          unresolved: result.unresolved,
        },
        null,
        2,
      ),
    )
    return result.unresolved.length ? 1 : 0
  }

  if (command === 'bootstrap') {
    if (!opts.plan || !opts.out) {
      throw Error('Provide --plan FILE --out NEW_DIR and --dist DIR, --local URL, or --origin URL --entries PATHS')
    }
    const result = await bootstrapVerifier({
      plan: resolve(opts.plan),
      outDir: resolve(opts.out),
      issueId: opts['issue-id'],
      allowUnverified: Boolean(opts['allow-unverified']),
      replay: {
        webBackend: opts['web-backend'],
        local: opts.local,
        dist: opts.dist ? resolve(opts.dist) : undefined,
        origin: opts.origin,
        entries: opts.entries,
        mocks: opts.mocks ? resolve(opts.mocks) : undefined,
        widths: opts.widths,
        ...modelOptsFromCli(opts),
        signal: context.signal,
        quiet: Boolean(opts.json || context.quiet),
      },
    })
    if (!context.quiet) {
      console.log(
        opts.json
          ? JSON.stringify(
              {
                plan: result.planDir,
                generation: result.generation,
                oracleHash: result.oracleHash,
                discriminativeGatePassed: result.discriminativeGatePassed,
                failedCheckCount: result.failedCheckCount,
                baselineReport: result.baselineReportPath,
              },
              null,
              2,
            )
          : `Bootstrapped RSI verifier (Gen ${result.generation}): ${result.planDir}\nOracle hash: ${result.oracleHash} (Discriminative gate: ${result.discriminativeGatePassed ? 'VERIFIED' : 'UNVERIFIED'})`,
      )
    }
    return 0
  }

  if (command === 'evolve') {
    if (!opts.plan || !opts.checks || !opts.reason) {
      throw Error(
        'Provide --plan RSI_DIR --checks FILE.json --reason pass_then_probe|differential_refinement|sharpen_rubric',
      )
    }
    const addedChecks = JSON.parse(readFileSync(resolve(opts.checks), 'utf8'))
    if (!Array.isArray(addedChecks) || !addedChecks.length) throw Error('Expected non-empty JSON array of PlanCheck')
    const result = await evolveVerifier({
      planDir: resolve(opts.plan),
      reason: opts.reason,
      caseIndex: parseOptionalInt(opts['case-index']) ?? 0,
      addedChecks,
      summary: opts.summary,
    })
    if (!context.quiet) {
      console.log(
        opts.json
          ? JSON.stringify(result, null, 2)
          : `Evolved RSI verifier to Gen ${result.generation} (+${result.addedCheckCount} check(s), ${result.parentOracleHash} -> ${result.oracleHash})`,
      )
    }
    return 0
  }

  if (command === 'verify-candidates') {
    if (!opts.plan || !opts.candidates || !opts.out) {
      throw Error('Provide --plan FROZEN_DIR --candidates FILE.json --out NEW_DIR')
    }
    const candidates = JSON.parse(readFileSync(resolve(opts.candidates), 'utf8'))
    if (!Array.isArray(candidates) || !candidates.length) throw Error('Expected non-empty JSON array of candidates')
    const summary = await verifyCandidatesParallel({
      planDir: resolve(opts.plan),
      outDir: resolve(opts.out),
      candidates,
      concurrency: parseOptionalInt(opts.concurrency),
      signal: context.signal,
      replay: {
        webBackend: opts['web-backend'],
        widths: opts.widths,
        ...modelOptsFromCli(opts),
        quiet: Boolean(opts.json || context.quiet),
      },
    })
    if (!context.quiet) {
      console.log(
        opts.json
          ? JSON.stringify(summary, null, 2)
          : `Best candidate: ${summary.bestCandidateId ?? 'NONE'} (${summary.passedCount}/${summary.totalCount} passed, oracleHash=${summary.oracleHash})`,
      )
    }
    return summary.passedCount > 0 ? 0 : 1
  }

  if (command === 'report') {
    if (!opts.in) throw Error('Provide --in REPORT_FILE_OR_DIR')
    const input = resolve(opts.in)
    const isDir = statSync(input).isDirectory()
    const reportPath = isDir ? join(input, 'report.json') : input
    const reportDir = isDir ? input : dirname(input)
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as VerificationReport
    const planPath = opts.plan ? resolve(opts.plan) : reportPlan(reportDir)
    const plan = planPath ? readPlan(planPath) : null
    const intentEntry = opts.intents ? findIntentEntry(resolve(opts.intents), plan) : null
    const triage = triageReport(report, { plan, intentEntry })
    const outHtml = resolve(opts.out || join(reportDir, 'report.html'))
    writeFileSync(join(dirname(outHtml), 'triage.json'), JSON.stringify(triage, null, 2) + '\n')
    writeFileSync(outHtml, renderHtmlReport({ report, triage, plan, reportDir, embedImages: opts.embed }))
    console.log(
      opts.json ? JSON.stringify({ triage, html: outHtml }, null, 2) : `Overall: ${triage.overall}\nReport: ${outHtml}`,
    )
    return triage.overall === 'PASS' ? 0 : 1
  }

  if (command === 'run') {
    if (!opts.plan || !opts.out) throw Error('Provide --plan FILE --out NEW_DIR')
    const { repoDir, config, intentFile } = resolvePaths(opts)
    const planPath = resolve(opts.plan)
    Object.assign(opts, context)
    opts.signal?.throwIfAborted()
    let plan = readPlan(planPath)
    const intentEntry = findIntentEntry(intentFile, plan)
    const target =
      opts.target ||
      (opts['cdp-endpoint'] ||
      opts.window ||
      opts['title-pattern'] ||
      opts['process-name'] ||
      opts.pid ||
      opts['ax-mode'] ||
      plan.window ||
      plan.cases.some(c => c.window)
        ? 'desktop'
        : config.target || 'web')
    if (opts['ax-mode'] && target !== 'desktop') throw Error('--ax-mode requires native desktop')
    if (target === 'desktop' && opts.headed) throw Error('--headed is for Web replay only')
    const outDir = resolve(opts.out)
    let report =
      target === 'desktop'
        ? await runDesktopPlan({ plan, outDir, opts, config })
        : await runWebPlan({ planPath, outDir, opts, config })
    if (target === 'desktop') {
      mkdirSync(outDir, { recursive: true })
      savePlan(outDir, plan)
      writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
    }
    let triage = triageReport(report, { plan, intentEntry })
    let healResult: Awaited<ReturnType<typeof healPlan>> | null = null

    if (
      opts.heal &&
      triage.overall === 'PLAN_STALE' &&
      (target === 'web' || !report.results?.some(row => row.trace?.some(entry => entry.decision === 'dispatched')))
    ) {
      const call = opts.model ? modelClient(opts) : null
      healResult = await healPlan({ plan, repoDir, intentEntry, call })
      if (healResult.changes.length) {
        plan = healResult.plan
        persistRepair(planPath, healResult.bindings)
        const rerunDir = join(outDir, 'healed-rerun')
        report =
          target === 'desktop'
            ? await runDesktopPlan({ plan, outDir: rerunDir, opts, config })
            : await runWebPlan({ planPath, outDir: rerunDir, opts, config })
        if (target === 'desktop') {
          savePlan(rerunDir, plan)
          writeFileSync(join(rerunDir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
        }
        triage = triageReport(report, { plan, intentEntry })
      }
    }

    writeFileSync(join(outDir, 'triage.json'), JSON.stringify(triage, null, 2) + '\n')
    const htmlPath = join(outDir, 'report.html')
    writeFileSync(
      htmlPath,
      renderHtmlReport({ report, triage, plan, healResult, reportDir: outDir, embedImages: opts.embed }),
    )
    if (!opts.quiet)
      console.log(
        opts.json
          ? JSON.stringify(
              { overall: triage.overall, healed: Boolean(healResult?.changes?.length), html: htmlPath, triage },
              null,
              2,
            )
          : `Overall: ${triage.overall}${healResult?.changes?.length ? ` (auto-healed ${healResult.changes.length} step(s))` : ''}\nReport: ${htmlPath}`,
      )
    return triage.overall === 'PASS' ? 0 : 1
  }

  throw Error(`Unknown command: ${command}`)
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  const shutdown = new AbortController()
  const interrupt = (name: NodeJS.Signals) => shutdown.abort(Error('Interrupted by ' + name))
  if (process.argv[2] === 'run') {
    process.once('SIGINT', interrupt)
    process.once('SIGTERM', interrupt)
  }
  runCli(process.argv.slice(2), { signal: shutdown.signal })
    .then(code => {
      process.exitCode = code
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err))
      process.exitCode = 1
    })
}
