#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { buildGrillingBrief, parseIntentCatalog, reconcileIntents } from './intents.mjs'
import { healPlan } from './heal.mjs'
import { triageReport } from './triage.mjs'
import { renderHtmlReport } from './report_html.mjs'
import { generate } from './agent.mjs'
import { modelClient } from './model.mjs'
import { repository } from './source.mjs'
import { openNativeWindow } from './native.mjs'
import { openCdpWindow } from './cdp.mjs'
import { visualLocator } from './grounding.mjs'
import { evaluate } from './oracle.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

export function loadConfig(repoDir) {
  for (const name of ['picidae.config.json', 'av.config.json']) {
    const file = join(repoDir, name)
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
  }
  return {}
}

export function initProject(repoDir) {
  const configPath = join(repoDir, 'picidae.config.json')
  const verDir = join(repoDir, 'verification')
  const plansDir = join(verDir, 'plans')
  const intentPath = join(verDir, 'intent.md')
  mkdirSync(plansDir, { recursive: true })
  const created = []
  if (!existsSync(configPath)) {
    writeFileSync(configPath, JSON.stringify({
      intentFile: 'verification/intent.md',
      plansDir: 'verification/plans',
      target: 'web',
      web: { localUrl: 'http://127.0.0.1:3000', startCommand: '', storageState: '' },
      desktop: { platform: process.platform === 'win32' ? 'win32' : 'x11', overlay: false, routing: 'tiered' },
      privacy: 'local-only',
    }, null, 2) + '\n')
    created.push(configPath)
  }
  if (!existsSync(intentPath)) {
    writeFileSync(intentPath, `# Verification Intents

<!--
  Use stable i18n-style keys: ## [domain.feature.case] Title
  Run \`peck grill\` to discover uncovered UI surfaces and draft intents without implementation bias.
  Run \`peck sync\` to reconcile intent.md, verification/plans/*.json, and git diff.
-->

## [example.preview] Fill and preview
- target: web
- route: /

Fill "Title" with "Sample" and click "Preview". Show "Ready Sample".
`)
    created.push(intentPath)
  }
  return { configPath, intentPath, plansDir, created }
}

function resolvePaths(opts) {
  const repoDir = resolve(opts.repo || process.cwd())
  const config = loadConfig(repoDir)
  const intentFile = resolve(repoDir, opts.intents || config.intentFile || 'verification/intent.md')
  const plansDir = resolve(repoDir, opts.plans || config.plansDir || 'verification/plans')
  return { repoDir, config, intentFile, plansDir }
}

function findIntentEntry(intentFile, plan) {
  if (!intentFile || !existsSync(intentFile) || !plan) return null
  const catalog = parseIntentCatalog(readFileSync(intentFile, 'utf8'))
  if (plan.intentId) return catalog.find(e => e.id === plan.intentId) || null
  return null
}

async function runDesktopPlan({ plan, opts, config }) {
  const platform = opts.platform || config.desktop?.platform || (process.platform === 'win32' ? 'win32' : 'x11')
  const routing = opts.routing || config.desktop?.routing || 'tiered'
  const overlay = Boolean(opts.overlay ?? config.desktop?.overlay)
  const pid = Number(opts.pid || 0)
  const title = opts.window || plan.window || plan.cases[0]?.window
  const titlePattern = opts['title-pattern'] || config.desktop?.titlePattern
  const processName = opts['process-name'] || config.desktop?.processName
  const cdpEndpoint = opts['cdp-endpoint'] || config.desktop?.cdpEndpoint
  if (!cdpEndpoint && !title && !titlePattern && !processName) {
    throw Error('Desktop run requires --window, --title-pattern, --process-name, or --cdp-endpoint')
  }
  const locate = (!cdpEndpoint && opts['cu-model']) ? visualLocator({
    model: opts['cu-model'],
    endpoint: opts['cu-endpoint'],
    privacy: opts.privacy || config.privacy || 'local-only',
    protocol: opts['cu-protocol'] || 'auto',
  }) : null
  const judge = opts.model ? modelClient(opts) : null
  const trace = []
  const session = cdpEndpoint
    ? await openCdpWindow({
      endpoint: cdpEndpoint,
      title,
      titlePattern,
      url: opts['cdp-url'],
      uploadRoot: opts['upload-root'] || config.web?.uploadRoot,
    })
    : openNativeWindow({ pid, title, titlePattern, processName, locate, routing, platform, overlay, trace })
  const started = new Date().toISOString()
  const results = []
  try {
    for (const [index, testCase] of plan.cases.entries()) {
      const start = performance.now()
      const row = {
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
          await session.perform(step)
        }
        const after = await session.read()
        row.observation = { intent: plan.intent, before: before.text, after: after.text, fields: after.fields }
        for (const check of testCase.checks) {
          row.checks.push(await evaluate(check, row.observation, judge))
        }
      } catch (error) {
        row.errors.push(error.message)
      }
      row.trace = trace.slice(beforeOffset)
      row.elapsedMs = Math.round(performance.now() - start)
      row.status = row.errors.length ? 'BLOCKED' : row.checks.some(c => c.status === 'FAIL') ? 'FAIL'
        : row.checks.some(c => c.status === 'REVIEW') ? 'REVIEW' : 'PASS'
      results.push(row)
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
    privacyAudit: locate?.privacyAudit || null,
    started,
    results,
    verified: results.every(r => r.status === 'PASS'),
  }
}

function runWebPlan({ planPath, outDir, opts, config }) {
  const args = [join(HERE, 'replay.mjs'), '--plan', planPath, '--out', outDir]
  const local = opts.local || config.web?.localUrl
  if (opts.dist) args.push('--dist', opts.dist)
  else if (opts.origin) {
    args.push('--origin', opts.origin)
    if (opts.entries) args.push('--entries', opts.entries)
  } else if (local) args.push('--local', local)
  if (opts.mocks) args.push('--mocks', opts.mocks)
  if (opts.widths) args.push('--widths', opts.widths)
  if (opts.model) args.push('--model', opts.model)
  if (opts.provider) args.push('--provider', opts.provider)
  if (opts.endpoint) args.push('--endpoint', opts.endpoint)
  const storageState = opts['storage-state'] || config.web?.storageState
  if (storageState) args.push('--storage-state', storageState)
  const startCmd = opts['start-cmd'] || config.web?.startCommand
  if (startCmd) args.push('--start-cmd', startCmd)
  if (opts['ready-url'] || config.web?.readyUrl) args.push('--ready-url', opts['ready-url'] || config.web.readyUrl)
  if (opts['ready-timeout'] || config.web?.readyTimeout) args.push('--ready-timeout', String(opts['ready-timeout'] || config.web.readyTimeout))
  if (opts['upload-root'] || config.web?.uploadRoot) args.push('--upload-root', opts['upload-root'] || config.web.uploadRoot)
  if (opts['before-hook']) args.push('--before-hook', opts['before-hook'])
  if (opts['after-hook']) args.push('--after-hook', opts['after-hook'])

  const res = spawnSync(process.execPath, args, { stdio: 'inherit' })
  const reportFile = join(outDir, 'report.json')
  if (!existsSync(reportFile)) {
    throw Error(`Web replay exited (${res.status}) without writing report.json`)
  }
  return JSON.parse(readFileSync(reportFile, 'utf8'))
}

function printHelp() {
  console.log(`Picidae CLI (peck)

Usage:
  peck init [--repo DIR]
  peck grill [--repo DIR] [--spec FILE] [--intents FILE] [--plans DIR] [--json]
  peck sync [--repo DIR] [--intents FILE] [--plans DIR] [--base REF] [--generate] [--heal] [--model MODEL] [--json]
  peck heal --plan FILE [--repo DIR] [--intents FILE] [--write] [--model MODEL] [--json]
  peck run --plan FILE --out DIR [--target web|desktop] [--local URL|--dist DIR|--window TITLE|--cdp-endpoint URL] [--heal] [--embed]
  peck report --in REPORT_OR_DIR [--out report.html] [--plan FILE] [--intents FILE] [--embed] [--json]
`)
}

export async function runCli(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv
  if (!command || command === '--help' || command === '-h') {
    printHelp()
    return 0
  }
  const { values: opts } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      repo: { type: 'string' },
      intents: { type: 'string' },
      plans: { type: 'string' },
      spec: { type: 'string' },
      base: { type: 'string' },
      plan: { type: 'string' },
      out: { type: 'string' },
      in: { type: 'string' },
      target: { type: 'string' },
      local: { type: 'string' },
      dist: { type: 'string' },
      origin: { type: 'string' },
      entries: { type: 'string' },
      mocks: { type: 'string' },
      widths: { type: 'string' },
      window: { type: 'string' },
      'title-pattern': { type: 'string' },
      'process-name': { type: 'string' },
      'cdp-endpoint': { type: 'string' },
      'cdp-url': { type: 'string' },
      pid: { type: 'string' },
      platform: { type: 'string' },
      routing: { type: 'string' },
      model: { type: 'string' },
      provider: { type: 'string' },
      endpoint: { type: 'string' },
      reasoning: { type: 'string' },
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
      generate: { type: 'boolean', default: false },
      write: { type: 'boolean', default: false },
      embed: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  })

  if (command === 'init') {
    const repoDir = resolve(opts.repo || process.cwd())
    const result = initProject(repoDir)
    console.log(opts.json ? JSON.stringify(result, null, 2) : `Initialized in ${repoDir}\nCreated: ${result.created.join(', ') || '(already initialized)'}`)
    return 0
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
    const actionsTaken = []
    if (opts.generate) {
      if (!opts.model) throw Error('--generate requires --model')
      const call = modelClient(opts)
      const repo = repository(repoDir)
      const entries = new Map(parseIntentCatalog(readFileSync(intentFile, 'utf8')).map(e => [e.id, e]))
      mkdirSync(plansDir, { recursive: true })
      for (const item of state.items) {
        if (!['MISSING_PLAN', 'INTENT_EVOLVED'].includes(item.status)) continue
        const entry = entries.get(item.id)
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
        : new Map()
      const call = opts.model ? modelClient(opts) : null
      for (const item of state.items) {
        if (item.status !== 'PLAN_STALE') continue
        const plan = JSON.parse(readFileSync(item.file, 'utf8'))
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
    const plan = JSON.parse(readFileSync(planPath, 'utf8'))
    const intentEntry = findIntentEntry(intentFile, plan)
    const call = opts.model ? modelClient(opts) : null
    const result = await healPlan({ plan, repoDir, intentEntry, call })
    if (opts.write && result.changes.length) {
      writeFileSync(planPath, JSON.stringify(result.plan, null, 2) + '\n')
    }
    console.log(JSON.stringify({
      plan: planPath,
      written: Boolean(opts.write && result.changes.length),
      healed: result.healed,
      partial: result.partial,
      checksUnchanged: result.checksUnchanged,
      checksHash: result.checksHash,
      changes: result.changes,
      unresolved: result.unresolved,
    }, null, 2))
    return result.unresolved.length ? 1 : 0
  }

  if (command === 'report') {
    if (!opts.in) throw Error('Provide --in REPORT_FILE_OR_DIR')
    const input = resolve(opts.in)
    const isDir = statSync(input).isDirectory()
    const reportPath = isDir ? join(input, 'report.json') : input
    const reportDir = isDir ? input : dirname(input)
    const report = JSON.parse(readFileSync(reportPath, 'utf8'))
    const planPath = opts.plan ? resolve(opts.plan) : (existsSync(join(reportDir, 'plan.json')) ? join(reportDir, 'plan.json') : null)
    const plan = planPath ? JSON.parse(readFileSync(planPath, 'utf8')) : null
    const intentEntry = opts.intents ? findIntentEntry(resolve(opts.intents), plan) : null
    const triage = triageReport(report, { plan, intentEntry })
    const outHtml = resolve(opts.out || join(reportDir, 'report.html'))
    writeFileSync(join(dirname(outHtml), 'triage.json'), JSON.stringify(triage, null, 2) + '\n')
    writeFileSync(outHtml, renderHtmlReport({ report, triage, plan, reportDir, embedImages: opts.embed }))
    console.log(opts.json ? JSON.stringify({ triage, html: outHtml }, null, 2) : `Overall: ${triage.overall}\nReport: ${outHtml}`)
    return triage.overall === 'PASS' ? 0 : 1
  }

  if (command === 'run') {
    if (!opts.plan || !opts.out) throw Error('Provide --plan FILE --out NEW_DIR')
    const { repoDir, config, intentFile } = resolvePaths(opts)
    const planPath = resolve(opts.plan)
    let plan = JSON.parse(readFileSync(planPath, 'utf8'))
    const intentEntry = findIntentEntry(intentFile, plan)
    const target = opts.target || (opts['cdp-endpoint'] || opts.window || opts['title-pattern'] || opts['process-name'] || plan.window ? 'desktop' : (config.target || 'web'))
    const outDir = resolve(opts.out)
    let report = target === 'desktop'
      ? await runDesktopPlan({ plan, opts, config })
      : runWebPlan({ planPath, outDir, opts, config })
    if (target === 'desktop') {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(outDir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n')
      writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
    }
    let triage = triageReport(report, { plan, intentEntry })
    let healResult = null

    if (opts.heal && triage.overall === 'PLAN_STALE') {
      const call = opts.model ? modelClient(opts) : null
      healResult = await healPlan({ plan, repoDir, intentEntry, call })
      if (healResult.changes.length) {
        plan = healResult.plan
        writeFileSync(planPath, JSON.stringify(plan, null, 2) + '\n')
        const rerunDir = join(outDir, 'healed-rerun')
        report = target === 'desktop'
          ? await runDesktopPlan({ plan, opts, config })
          : runWebPlan({ planPath, outDir: rerunDir, opts, config })
        if (target === 'desktop') {
          mkdirSync(rerunDir, { recursive: true })
          writeFileSync(join(rerunDir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
        }
        triage = triageReport(report, { plan, intentEntry })
      }
    }

    writeFileSync(join(outDir, 'triage.json'), JSON.stringify(triage, null, 2) + '\n')
    const htmlPath = join(outDir, 'report.html')
    writeFileSync(htmlPath, renderHtmlReport({ report, triage, plan, healResult, reportDir: outDir, embedImages: opts.embed }))
    console.log(opts.json
      ? JSON.stringify({ overall: triage.overall, healed: Boolean(healResult?.changes?.length), html: htmlPath, triage }, null, 2)
      : `Overall: ${triage.overall}${healResult?.changes?.length ? ` (auto-healed ${healResult.changes.length} step(s))` : ''}\nReport: ${htmlPath}`)
    return triage.overall === 'PASS' ? 0 : 1
  }

  throw Error(`Unknown command: ${command}`)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  runCli().then(code => { process.exitCode = code }).catch(err => {
    console.error(err.message)
    process.exitCode = 1
  })
}
