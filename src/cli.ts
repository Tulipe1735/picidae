#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ParseArgsConfig } from 'node:util'
import { parseArgs } from 'node:util'
import { generate } from './agent.ts'
import { openCdpWindow } from './cdp.ts'
import { egoCommand } from './ego-bridge.ts'
import { findChromeExecutable } from './executor.ts'
import { visualLocator } from './grounding.ts'
import type { HealResult } from './heal.ts'
import { healPlan } from './heal.ts'
import type { IntentEntry } from './intents.ts'
import { buildGrillingBrief, parseIntentCatalog, reconcileIntents } from './intents.ts'
import { modelClient } from './model.ts'
import { findRustNativeBinary, nativePlatform, openNativeWindow, parseAxMode } from './native.ts'
import { evaluate } from './oracle.ts'
import { runWebReplay } from './replay.ts'
import { renderHtmlReport } from './report_html.ts'
import type { PicidaeConfig, ReportRow, TraceEntry, VerificationPlan, VerificationReport } from './schemas.ts'
import { assertValidConfig } from './schemas.ts'
import { repository } from './source.ts'
import { triageReport } from './triage.ts'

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
  Run \`peck sync\` to reconcile intent.md, verification/plans/*.json, and git diff.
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
  const platform = nativePlatform()
  const activeRust = findRustNativeBinary(platform)
  let rustCapabilities: unknown = null
  let nativeIssue: string | null = 'Rust binary missing (run `npm run native:build`)'
  if (activeRust) {
    nativeIssue = 'Rust binary did not report valid capabilities'
    const res = spawnSync(activeRust, ['capabilities'], { encoding: 'utf8', timeout: 3000 })
    if (res.status === 0 && res.stdout.trim()) {
      try {
        const caps = JSON.parse(res.stdout)
        rustCapabilities = caps
        if (!Array.isArray(caps?.platforms) || !caps.platforms.includes(platform)) {
          nativeIssue = `Rust binary does not support ${platform}`
        } else if (platform === 'macos' && caps.semantic !== true) {
          nativeIssue = 'macOS AX actions unavailable'
        } else if (platform === 'macos' && caps.accessibility !== true) {
          nativeIssue = 'macOS Accessibility permission required for the native worker'
        } else {
          nativeIssue = null
        }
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
      ok: nativeIssue === null,
      issue: nativeIssue,
      linuxBinary: platform === 'x11' ? activeRust : null,
      macosBinary: platform === 'macos' ? activeRust : null,
      win32Binary: platform !== 'win32' && process.env.PICIDAE_NATIVE_BIN ? null : findRustNativeBinary('win32'),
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

async function runDesktopPlan({
  plan,
  opts,
  config,
}: {
  plan: VerificationPlan
  opts: Record<string, any>
  config: PicidaeConfig
}): Promise<VerificationReport> {
  const platform = opts.platform || config.desktop?.platform || nativePlatform()
  const routing = opts.routing || config.desktop?.routing || 'tiered'
  const overlay = Boolean(opts.overlay ?? config.desktop?.overlay)
  const pid = Number(opts.pid || 0)
  const title = opts.window || plan.window || plan.cases[0]?.window
  const titlePattern = opts['title-pattern'] || config.desktop?.titlePattern
  const processName = opts['process-name'] || config.desktop?.processName
  const cdpEndpoint = opts['cdp-endpoint'] || config.desktop?.cdpEndpoint
  const axMode = parseAxMode(opts['ax-mode'])
  if (axMode !== 'standard') {
    if (cdpEndpoint) throw Error('--ax-mode swiftui/electron cannot be used with CDP')
    if (!pid || !/^[0-9]+$/.test(opts.pid))
      throw Error('--ax-mode swiftui/electron requires an explicit positive --pid')
  }
  if (!cdpEndpoint && !pid && !title && !titlePattern && !processName) {
    throw Error('Desktop run requires --pid, --window, --title-pattern, --process-name, or --cdp-endpoint')
  }
  const locate =
    !cdpEndpoint && opts['cu-model']
      ? visualLocator({
          model: opts['cu-model'],
          endpoint: opts['cu-endpoint'],
          privacy: opts.privacy || config.privacy || 'local-only',
          protocol: opts['cu-protocol'] || 'auto',
        })
      : null
  const judge = opts.model ? modelClient(opts) : null
  const trace: TraceEntry[] = []
  const session = cdpEndpoint
    ? await openCdpWindow({
        endpoint: cdpEndpoint,
        platform,
        title,
        titlePattern,
        url: opts['cdp-url'],
        uploadRoot: opts['upload-root'] || config.web?.uploadRoot,
        takeoverGuard: true,
      })
    : openNativeWindow({ pid, title, titlePattern, processName, locate, routing, platform, axMode, overlay, trace })
  const started = new Date().toISOString()
  const results: ReportRow[] = []
  try {
    for (const [index, testCase] of plan.cases.entries()) {
      const start = performance.now()
      const row: ReportRow & { checks: NonNullable<ReportRow['checks']>; errors: string[] } = {
        id: `desktop-${index + 1}`,
        scenario: testCase.scenario,
        backend: platform,
        trace: [],
        checks: [],
        errors: [],
        screenshots: [],
      }
      const beforeOffset = trace.length
      try {
        const before = await session.read()
        for (const step of testCase.steps) {
          const receipt = await session.perform(step)
          if (cdpEndpoint)
            trace.push({ op: step.op, target: step.target, track: 'cdp', decision: receipt.decision as string })
        }
        const after = await session.read()
        row.observation = { intent: plan.intent, before: before.text, after: after.text, fields: after.fields }
        for (const check of testCase.checks) {
          row.checks.push(await evaluate(check, row.observation, judge))
          if ('signal' in session) session.signal.throwIfAborted()
        }
      } catch (error) {
        row.errors.push(error instanceof Error ? error.message : String(error))
        if (error instanceof Error && 'code' in error && error.code === 'ENV_BLOCKED') row.errorCode = error.code
      }
      row.trace = trace.slice(beforeOffset)
      const uncertainAx = row.trace.some(t => t.track === 'ax' && t.delivery === 'uncertain')
      row.elapsedMs = Math.round(performance.now() - start)
      row.status = uncertainAx
        ? 'REVIEW'
        : row.errors.length
          ? 'BLOCKED'
          : row.checks.some(c => c.status === 'FAIL')
            ? 'FAIL'
            : row.checks.some(c => c.status === 'REVIEW')
              ? 'REVIEW'
              : 'PASS'
      results.push(row)
      if (uncertainAx || row.errorCode === 'ENV_BLOCKED' || ('signal' in session && session.signal.aborted)) break
    }
  } finally {
    await session.close()
  }
  return {
    intent: plan.intent,
    intentId: plan.intentId || null,
    intentHash: plan.intentHash || null,
    target: cdpEndpoint ? 'cdp' : 'desktop',
    platform: cdpEndpoint ? 'cdp' : platform,
    privacyAudit: locate?.privacyAudit ? { ...locate.privacyAudit } : null,
    started,
    results,
    verified: results.length === plan.cases.length && results.every(r => r.status === 'PASS'),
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
  return runWebReplay({
    webBackend: opts['web-backend'] ?? config.web?.backend,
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
}

const COMMAND_OPTIONS: Record<string, OptionDefs> = {
  init: {
    repo: { type: 'string' },
    json: { type: 'boolean', default: false },
  },
  doctor: {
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
    privacy: { type: 'string' },
    'storage-state': { type: 'string' },
    'start-cmd': { type: 'string' },
    'ready-url': { type: 'string' },
    'ready-timeout': { type: 'string' },
    'upload-root': { type: 'string' },
    'before-hook': { type: 'string' },
    'after-hook': { type: 'string' },
    overlay: { type: 'boolean', default: false },
    heal: { type: 'boolean', default: false },
    embed: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
    ...MODEL_OPTIONS,
  },
}

function printHelp() {
  console.log(`Picidae CLI (peck)

Usage:
  peck init [--repo DIR] [--json]
  peck doctor [--json]
  peck grill [--repo DIR] [--spec FILE] [--intents FILE] [--plans DIR] [--json]
  peck sync [--repo DIR] [--intents FILE] [--plans DIR] [--base REF] [--generate] [--heal] [--model MODEL] [--json]
  peck heal --plan FILE [--repo DIR] [--intents FILE] [--write] [--model MODEL] [--json]
  peck run --plan FILE --out DIR [--target web|desktop] [--web-backend ego|playwright] [--recheck FILE] [--local URL|--dist DIR|--window TITLE|--cdp-endpoint URL] [--heal] [--embed] [--json]
  peck run --plan FILE --out DIR --platform macos --pid PID --window TITLE [--ax-mode standard|swiftui|electron]
    swiftui allows in-app field focus. electron requests AXManualAccessibility. Neither requests app activation.
  peck report --in REPORT_OR_DIR [--out report.html] [--plan FILE] [--intents FILE] [--embed] [--json]
`)
}

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<number> {
  const [command, ...rest] = argv
  if (!command || command === '--help' || command === '-h') {
    printHelp()
    return 0
  }
  const optionSchema = COMMAND_OPTIONS[command]
  if (!optionSchema) throw Error(`Unknown command: ${command}`)

  const { values: opts } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: optionSchema,
  }) as { values: Record<string, any> }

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
      console.log(`Native:   ${result.checks.nativeRust.issue ?? 'Rust binary ready'}`)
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
        const dest = item.file || join(plansDir, `${entry.id}.json`)
        writeFileSync(dest, JSON.stringify(plan, null, 2) + '\n')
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
        const plan = JSON.parse(readFileSync(item.file, 'utf8')) as VerificationPlan
        const result = await healPlan({ plan, repoDir, intentEntry: entries.get(item.id) || null, call })
        if (result.changes.length) {
          writeFileSync(item.file, JSON.stringify(result.plan, null, 2) + '\n')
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
    const plan = JSON.parse(readFileSync(planPath, 'utf8')) as VerificationPlan
    const intentEntry = findIntentEntry(intentFile, plan)
    const call = opts.model ? modelClient(opts) : null
    const result = await healPlan({ plan, repoDir, intentEntry, call })
    if (opts.write && result.changes.length) {
      writeFileSync(planPath, JSON.stringify(result.plan, null, 2) + '\n')
    }
    console.log(
      JSON.stringify(
        {
          plan: planPath,
          written: Boolean(opts.write && result.changes.length),
          healed: result.healed,
          partial: result.partial,
          checksUnchanged: result.checksUnchanged,
          checksHash: result.checksHash,
          changes: result.changes,
          unresolved: result.unresolved,
        },
        null,
        2,
      ),
    )
    return result.unresolved.length ? 1 : 0
  }

  if (command === 'report') {
    if (!opts.in) throw Error('Provide --in REPORT_FILE_OR_DIR')
    const input = resolve(opts.in)
    const isDir = statSync(input).isDirectory()
    const reportPath = isDir ? join(input, 'report.json') : input
    const reportDir = isDir ? input : dirname(input)
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as VerificationReport
    const planPath = opts.plan
      ? resolve(opts.plan)
      : existsSync(join(reportDir, 'plan.json'))
        ? join(reportDir, 'plan.json')
        : null
    const plan = planPath ? (JSON.parse(readFileSync(planPath, 'utf8')) as VerificationPlan) : null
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
    let plan = JSON.parse(readFileSync(planPath, 'utf8')) as VerificationPlan
    const intentEntry = findIntentEntry(intentFile, plan)
    const target =
      opts.target ||
      (opts['cdp-endpoint'] || opts.pid || opts.window || opts['title-pattern'] || opts['process-name'] || plan.window
        ? 'desktop'
        : config.target || 'web')
    if (target !== 'desktop' && parseAxMode(opts['ax-mode']) !== 'standard') {
      throw Error('--ax-mode swiftui/electron requires a native desktop target and an explicit positive --pid')
    }
    const outDir = resolve(opts.out)
    let report =
      target === 'desktop'
        ? await runDesktopPlan({ plan, opts, config })
        : await runWebPlan({ planPath, outDir, opts, config })
    if (target === 'desktop') {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(outDir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n')
      writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
    }
    let triage = triageReport(report, { plan, intentEntry })
    let healResult: HealResult | null = null

    // 桌面重跑会再次执行整份计划。已派发、接管或结果未知时禁止自动重放。
    const canReplay =
      target !== 'desktop' ||
      (!triage.counts.ENV_BLOCKED &&
        !triage.counts.NEEDS_REVIEW &&
        !report.results?.some(row => row.trace?.some(t => t.decision === 'dispatched' || t.delivery === 'uncertain')))
    if (opts.heal && triage.overall === 'PLAN_STALE' && canReplay) {
      const call = opts.model ? modelClient(opts) : null
      healResult = await healPlan({ plan, repoDir, intentEntry, call })
      if (healResult.changes.length) {
        plan = healResult.plan
        writeFileSync(planPath, JSON.stringify(plan, null, 2) + '\n')
        const rerunDir = join(outDir, 'healed-rerun')
        report =
          target === 'desktop'
            ? await runDesktopPlan({ plan, opts, config })
            : await runWebPlan({ planPath, outDir: rerunDir, opts, config })
        if (target === 'desktop') {
          mkdirSync(rerunDir, { recursive: true })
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
  runCli()
    .then(code => {
      process.exitCode = code
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err))
      process.exitCode = 1
    })
}
