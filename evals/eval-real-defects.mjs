// Run from the project root. --ids selects comma-separated blocks. --cache is optional.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { parseArgs } from 'node:util'
import { repository, sha } from '../src/source.mjs'
import { modelClient } from '../src/model.mjs'
import { makeSite } from '../src/site.mjs'
import { createPlaywrightExecutor } from '../src/executor.mjs'
import { extractSharedStage0, buildControlledContext, runFactorialArm } from './compare-2x2.mjs'

const { values: opts } = parseArgs({ options: {
  ...Object.fromEntries(['ids', 'cache', 'mall', 'model', 'out', 'endpoint'].map(k => [k, { type: 'string' }])),
  'omit-overview': { type: 'boolean' },
} })
const suite = JSON.parse(readFileSync('evals/real-defects-benchmark.json'))
const ids = opts.ids?.split(',')
for (const id of ids || []) {
  if (!suite.some(item => item.id === id)) throw Error('Unknown case ' + id)
}
const out = opts.out || 'runs/exp-real-defects-live.json'
const model = opts.model || 'codex/gpt-6.2-sol'
const call = modelClient({ provider: 'openai', model, endpoint: opts.endpoint })
const mall = resolve(opts.mall || '../online-mall/web')
const report = { model, started: new Date().toISOString(), blocks: [] }
const run = (cwd, bin, ...args) => execFileSync(bin, args, { cwd, maxBuffer: 64 * 1024 ** 2 })
const git = (cwd, ...args) => run(cwd, 'git', ...args).toString().trim()
function index(root) {
  git(root, 'init', '-q')
  git(root, 'add', '-f', ...['src', 'apps', 'packages'].filter(p => existsSync(join(root, p))))
  git(root, '-c', 'user.name=Historical', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'snapshot')
}
function build(root) {
  execFileSync(join(root, 'node_modules/.bin/vite'), ['build', '--logLevel', 'error'], {
    cwd: root, env: { ...process.env, VITE_MALL_CHANNEL_KEY: 'pk_browser_demo' },
  })
  return join(root, 'dist')
}
function setup(item, work) {
  const buggy = join(work, 'parent')
  const fixed = join(work, 'fixed')
  mkdirSync(buggy)
  mkdirSync(fixed)
  if (item.mode === 'generation') {
    // Read the exact parent blobs, not current HEAD or a reverse-applied patch.
    for (const name of item.files) {
      const cache = opts.cache && join(opts.cache, item.parent, name)
      const encoded = name.split('/').map(encodeURIComponent).join('/')
      const blob = cache && existsSync(cache) ? readFileSync(cache) : Buffer.from(
        JSON.parse(run(work, 'gh', 'api', `repos/${item.repo}/contents/${encoded}?ref=${item.parent}`)).content, 'base64')
      mkdirSync(dirname(join(buggy, name)), { recursive: true })
      writeFileSync(join(buggy, name), blob)
    }
    index(buggy)
    return { buggy }
  }
  if (item.app) {
    const archive = item.app + '.zip'
    const zip = opts.cache && existsSync(join(opts.cache, archive)) ? join(opts.cache, archive) : join(work, archive)
    if (!existsSync(zip)) run(work, 'curl', '-fsSL', '--retry', '2',
      `https://huggingface.co/datasets/${item.repo}/resolve/${item.revision}/web_applications_zip/${archive}`, '-o', zip)
    if (sha(readFileSync(zip)) !== item.sha256) throw Error('Unexpected archive digest')
    run(work, 'python3', '-m', 'zipfile', '-e', zip, work)
    run(work, 'cp', '-a', item.app + '/.', buggy)
    index(buggy)
    run(buggy, 'npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund')
    run(work, 'cp', '-a', buggy + '/.', fixed)
    const file = join(fixed, item.files[0])
    let body = readFileSync(file, 'utf8')
    for (const [from, to] of [item.repair.extra, item.repair.message, [item.repair.find, item.repair.replace]].filter(Boolean)) {
      if (body.split(from).length !== 2) throw Error('Repair anchor not unique')
      body = body.replace(from, to)
    }
    writeFileSync(file, body)
    return { buggy, cleanSite: makeSite({ dist: build(fixed) }), buggySite: makeSite({ dist: build(buggy) }) }
  }
  if (git(mall, 'rev-parse', item.fixed + '^') !== item.parent) throw Error('Unexpected parent')
  for (const [root, ref] of [[buggy, item.parent], [fixed, item.fixed]]) {
    execFileSync('tar', ['-xf', '-', '-C', root], { input: run(mall, 'git', 'archive', ref) })
    if (root === buggy) index(root)
    run(work, 'cp', '-a', join(mall, 'node_modules'), root)
  }
  const mocks = join(work, 'mock.json')
  const restore = item.id === 'mall-restore'
  const spec = JSON.parse(readFileSync(`evals/mocks/online-mall-${restore ? 'signed-in' : 'auth'}.json`))
  const me = (spec.routes || spec).find(r => r.path === '/api/merchant/me').json
  if (restore && !opts['omit-overview']) spec.routes.push({
    method: 'GET', path: '/api/merchant/reports/overview', status: 200,
    json: { shop_id: me.shop_id, currency_code: 'CNY', as_of: '2026-12-11T00:00:00Z',
      range: { from: '2026-12-05', to: '2026-12-11', timezone: 'Asia/Shanghai' },
      trading: null, order_status: null, aftersale: null, catalog: null, reviews: null },
  })
  if (item.id === 'mall-permission') me.permissions = ['review.reply']
  if (item.id === 'mall-legacy') {
    delete me.shops[0].avatar_url
    delete me.shops[0].version
  }
  writeFileSync(mocks, JSON.stringify(spec))
  return { buggy, cleanSite: makeSite({ dist: build(fixed), mocks }), buggySite: makeSite({ dist: build(buggy), mocks }) }
}

async function arm(item, key, task, source, sites, browser) {
  let oracle, action
  const trace = []
  async function capture(sys, data, schema) {
    const raw = await call(sys, data, schema)
    try {
      const ans = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?|\x60{3}$/gi, ''))
      if ('scenario' in data) action = ans
      else oracle = ans
    } catch { /* ask() handles malformed responses */ }
    return raw
  }
  // runFactorialArm invokes open only after both validators have accepted the plan.
  // Stop at that boundary for generation-only cases. Never simulate browser observations.
  const executor = { async open(args) {
    if (!browser) throw Error('GENERATION_ONLY')
    const session = await browser.open(args)
    const log = { startup: args.row.startup, requests: args.row.requests }
    trace.push(log)
    return { ...session, async close() {
      log.path = session.path()
      log.actions = args.row.actions.length
      await session.close()
    } }
  } }
  const row = await runFactorialArm(key, { ...sites, intent: item.intent, task, source, call: capture, judge: call, executor })
  const checks = oracle?.checks?.slice() || []
  if (oracle?.network?.policy === 'none') checks.push({ kind: 'noRequest', target: '', expected: '' })
  if (row.genError === 'GENERATION_ONLY' && !browser && row.blockedStage === null) {
    row.artifact = { path: action.path, steps: action.steps, checks }
    row.genError = row.refusalKind = null
    row.outcome = 'generated'
  }
  const accepted = Boolean(row.artifact) || row.blockedStage === 'actor'
  const [kind, expected] = item.gold
  const result = {
    arm: key, branchCalls: row.genCalls - 1, judgeCalls: row.judgeCalls,
    stage: row.blockedStage, error: row.genError, classification: row.outcome,
    artifact: row.artifact, oracleBeforeStop: !row.artifact && accepted ? checks : undefined,
    entryMatch: row.artifact ? row.artifact.path === item.entry : null,
    goldMatch: accepted ? checks.some(c => c.kind === kind && (kind === 'meaning' || c.expected === expected)) : null,
  }
  if (browser) Object.assign(result, { trace, clean: row.cleanVerdict, buggy: row.buggyVerdict,
    cleanChecks: row.cleanChecks, buggyChecks: row.buggyChecks, cleanErrors: row.cleanErrors, buggyErrors: row.buggyErrors })
  return result
}

for (const [i, item] of suite.entries()) {
  if (ids && !ids.includes(item.id)) continue
  const work = mkdtempSync(join(tmpdir(), 'real-defect-'))
  let browser
  const block = { id: item.id, mode: item.mode, order: i % 2 ? ['D', 'A'] : ['A', 'D'], stage0Calls: 0, results: {} }
  report.blocks.push(block)
  try {
    const sites = setup(item, work)
    if (item.mode === 'chrome') {
      browser = await createPlaywrightExecutor()
      report.chrome = browser.version
      block.mocksHash = sites.cleanSite.mocksHash
    }
    const repo = repository(sites.buggy)
    if (item.snapshot && repo.snapshot !== item.snapshot) throw Error('Unexpected parent slice digest')
    const goals = await extractSharedStage0({ intent: item.intent, call: (...args) => { block.stage0Calls++; return call(...args) } })
    if (goals.blocked || goals.tasks.length !== 1) throw Error(goals.blocked || 'Expected exactly one task')
    const task = block.task = goals.tasks[0]
    const { source, contextMeta } = buildControlledContext({
      repo, repoRoot: sites.buggy, keywords: goals.keywords, trigger: task.trigger,
      mutant: { patch: { file: item.files[0], replace: item.anchor }, targetFiles: item.files.slice(1) },
    })
    for (const [path, line] of item.controls || []) {
      const ref = path + ':' + line + ' '
      if (!source.some(s => s.startsWith(ref))) source.push(ref + readFileSync(join(sites.buggy, path), 'utf8').split('\n')[line - 1].trim())
      if (!contextMeta.includedFiles.includes(path)) contextMeta.includedFiles.push(path)
    }
    // Resolve a template using a concrete fixture ID from the shipped application.
    if (item.app === 'WebTestBench_0003') {
      if (!source.some(l => l.includes('/jobs/:id')) || !readFileSync(join(sites.buggy, item.files[2]), 'utf8').includes("id: 'job-1'")) throw Error('Missing route or seed')
      source.unshift('src/App.tsx:1 // route path: /jobs/job-1 (seed job-1 in src/data/initialData.ts)')
    }
    block.contextMeta = { ...contextMeta, snapshot: repo.snapshot, sourceHash: sha(source.join('\n')),
      sourceLines: source.length, sourceChars: source.join('\n').length }
    if (!contextMeta.mutatedLineVisible) throw Error('Missing pinned defect anchor')
    for (const key of block.order) {
      const result = await arm(item, key, task, source, sites, browser)
      block.results[key] = result
      console.log(item.id, key, result.classification, result.error || '', result.clean || '', result.buggy || '')
    }
  } catch (e) {
    block.error = e.message.slice(0, 300)
    console.error(item.id, block.error)
    process.exitCode = 1
  } finally {
    await browser?.close()
    rmSync(work, { recursive: true, force: true })
    writeFileSync(out, JSON.stringify(report, null, 2) + '\n')
  }
}
