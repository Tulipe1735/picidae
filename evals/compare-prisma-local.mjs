import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { createPlaywrightExecutor } from '../src/executor.mjs'
import { modelClient } from '../src/model.mjs'
import { makeSite } from '../src/site.mjs'
import { repository, sha } from '../src/source.mjs'
import { mulberry32 } from './compare-b0.mjs'
import { shuffleArms } from './compare-p0.mjs'
import { buildControlledContext, classifyRefusalReason, extractSharedStage0,
  FACTORIAL_ARMS, runFactorialArm, summarize2x2Arm } from './compare-2x2.mjs'

const root = resolve(import.meta.dirname, '..')
const { values: opts } = parseArgs({ options: Object.fromEntries([
  'repo', 'provider', 'endpoint', 'model', 'judge-model', 'arms', 'seed', 'width', 'proof', 'out',
].map(k => [k, { type: 'string' }])) })
const upstream = resolve(opts.repo || join(root, '../prisma-examples/orm/nextjs'))
const mutants = JSON.parse(readFileSync(join(root, 'evals/prisma-mutants.json')))
const host = '127.0.0.1'
const pgPackage = '@embedded-postgres/linux-x64@16.16.0-beta.19'
const read = file => readFileSync(file, 'utf8')
const save = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
const remove = file => rmSync(file, { recursive: true, force: true })
if (!opts.out || (!opts.model && !opts.proof)) {
  throw Error('Provide --out runs/exp-prisma-NAME.json and either --model MODEL or --proof PLAN')
}
const out = resolve(opts.out)
assert.match(basename(out), /^exp-prisma-[\w-]+\.json$/)
assert(!existsSync(out), 'Choose a new --out file')
mkdirSync(dirname(out), { recursive: true })
const git = (...args) => execFileSync('git', ['-C', upstream, ...args])
const revision = git('rev-parse', 'HEAD').toString().trim()
const work = mkdtempSync(join(tmpdir(), 'prisma-local-'))
const app = join(work, 'nextjs')
const dist = join(app, '.next')
const bin = name => join(app, 'node_modules/.bin', name)
const pgBin = name => join(work, 'node_modules/@embedded-postgres/linux-x64/native/bin', name)
const data = join(work, 'pgdata')
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', CIRCLE_NODE_TOTAL: '2',
  NEXT_FONT_GOOGLE_MOCKED_RESPONSES: join(work, 'fonts.cjs') }
const run = (file, args) => execFileSync(file, args, { cwd: app, env, encoding: 'utf8', timeout: 180000 })
let client, local, server, pgStarted = false

async function port() {
  const socket = createServer().listen(0, host)
  await once(socket, 'listening')
  const number = socket.address().port
  socket.close()
  await once(socket, 'close')
  return number
}

async function setup() {
  mkdirSync(app)
  execFileSync('tar', ['-x', '-C', app], { input: git('archive', revision, '.') })
  run('git', ['init', '-q'])
  run('git', ['add', '.'])
  run('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', revision])
  execFileSync('cp', ['-a', join(upstream, 'node_modules'), app])
  // Use Next's packaged Latin Geist fonts without editing app/layout.tsx or fetching CSS.
  const fonts = join(app, 'node_modules/next/dist/client/components/react-dev-overlay/font')
  const css = {}
  for (const family of ['Geist', 'Geist Mono']) {
    const file = join(fonts, family.toLowerCase().replace(' ', '-') + '-latin.woff2')
    css['https://fonts.googleapis.com/css2?family=' + family.replace(' ', '+') + ':wght@100..900&display=swap'] =
      "/* latin */\n@font-face {\nfont-family: '" + family + "';\nfont-weight: 100 900;\nsrc: url(" + file + ") format('woff2');\n}"
  }
  writeFileSync(env.NEXT_FONT_GOOGLE_MOCKED_RESPONSES, 'module.exports = ' + JSON.stringify(css))
  execFileSync('npm', ['install', '--prefer-offline', '--no-audit', '--no-fund', '--ignore-scripts', pgPackage], { cwd: work })
  run(process.execPath, [join(work, 'node_modules/@embedded-postgres/linux-x64/scripts/hydrate-symlinks.js')])
  const password = randomBytes(20).toString('hex')
  const pwFile = join(work, 'password')
  writeFileSync(pwFile, password, { mode: 0o600 })
  const dbPort = await port()
  env.DATABASE_URL = `postgresql://postgres:${password}@${host}:${dbPort}/postgres`
  run(pgBin('initdb'), ['-D', data, '-U', 'postgres', '--auth=scram-sha-256', '--pwfile=' + pwFile, '--locale=C', '-E', 'UTF8'])
  run(pgBin('pg_ctl'), ['-D', data, '-l', join(work, 'postgres.log'), '-o', `-h ${host} -p ${dbPort} -k ${work} -c shared_buffers=16MB`, '-w', 'start'])
  pgStarted = true
  const { Client } = createRequire(join(app, 'package.json'))('pg')
  client = new Client({ connectionString: env.DATABASE_URL })
  await client.connect()
  local = 'http://' + host + ':' + await port()
  run(bin('prisma'), ['generate'])
  run(bin('prisma'), ['db', 'push'])
  await reset()
  const users = (await client.query('SELECT * FROM "User" ORDER BY id')).rows
  const posts = await readPosts()
  assert.deepEqual(users.map(u => u.name), ['Alice', 'Bob'])
  assert.equal(posts.length, 3)
  return { revision, snapshot: repository(app).snapshot, local, node: process.version,
    next: JSON.parse(read(join(app, 'node_modules/next/package.json'))).version,
    prisma: JSON.parse(read(join(app, 'node_modules/@prisma/client/package.json'))).version,
    pgPackage, database: run(pgBin('postgres'), ['--version']).trim(), users, posts }
}

const readPosts = async () => (await client.query('SELECT * FROM "Post" ORDER BY id')).rows
let seedHash
async function reset() {
  await client.query('TRUNCATE TABLE "Post", "User" RESTART IDENTITY')
  if (opts.proof || !seedHash) {
    run(bin('tsx'), ['prisma/seed.ts'])
    if (!opts.proof) await client.query('CREATE TEMP TABLE users AS TABLE "User"; CREATE TEMP TABLE posts AS TABLE "Post"')
  } else {
    // Regenerate the same serial keys, so the next submitted post always has id 4.
    await client.query(`
      INSERT INTO "User" (email, name) SELECT email, name FROM users ORDER BY id;
      INSERT INTO "Post" (title, content, published, "authorId")
        SELECT title, content, published, "authorId" FROM posts ORDER BY id`)
  }
  const rows = await readPosts()
  const hash = sha(JSON.stringify([(await client.query('SELECT * FROM "User" ORDER BY id')).rows, rows]))
  seedHash ??= hash
  assert.equal(hash, seedHash)
  return rows.length
}

// Snapshot production output before serving. Next's on-disk route cache is writable.
function build(name) {
  console.log('Building', name)
  run(bin('next'), ['build', '--no-lint'])
  const snapshot = join(work, name)
  cpSync(dist, snapshot, { recursive: true, filter: file => file !== join(dist, 'cache') })
  return snapshot
}

function apply(mutant) {
  const { file, find, replace } = mutant.patch
  const path = join(app, file)
  const original = read(path)
  assert.equal(original.split(find).length, 2, mutant.id)
  writeFileSync(path, original.replace(find, replace))
  return () => writeFileSync(path, original)
}

function buildMutant(mutant) {
  const restore = apply(mutant)
  try { return build(mutant.id) } finally { restore() }
}

async function stop() {
  const child = server
  if (!child) return
  server = null
  if (child.exitCode !== null || child.signalCode) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
  try { await exited } finally { clearTimeout(timer) }
}

async function start(snapshot) {
  assert(!server)
  const seedPosts = await reset()
  for (const entry of readdirSync(dist)) {
    if (entry !== 'cache') remove(join(dist, entry))
  }
  cpSync(snapshot, dist, { recursive: true })
  server = spawn(bin('next'), ['start', '-H', host, '-p', new URL(local).port],
    { cwd: app, env, stdio: ['ignore', 'ignore', 'inherit'] })
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error('next start exited')
    const response = await fetch(local + '/posts', { signal: AbortSignal.timeout(5000) }).catch(() => null)
    if (response) {
      const html = await response.text()
      assert.equal(response.status, 200)
      for (const post of await readPosts()) assert(html.includes(post.title))
      return { seedPosts, build: read(join(dist, 'BUILD_ID')).trim() }
    }
    await wait(100)
  }
  throw Error('Next.js startup timed out')
}

async function proof(metadata, clean) {
  const mutant = mutants.find(m => m.id.startsWith('PM03'))
  const bad = buildMutant(mutant)
  const plan = resolve(opts.proof)
  assert.equal(JSON.parse(read(plan)).snapshot, metadata.snapshot)
  const runs = []
  const base = basename(dirname(plan))
  assert.match(base, /^prisma-recheck-[\w-]*generate$/, 'Expected runs/prisma-recheck-[NAME-]generate/plan.json')
  const prefix = join(root, 'runs', base.slice(0, -'generate'.length))
  for (const [label, snapshot] of [['clean', clean], ['fault', bad], ['fixed', clean]]) {
    try {
      const audit = await start(snapshot)
      const dir = prefix + label
      assert(!existsSync(dir), 'Choose a new proof prefix')
      const args = [join(root, 'src/replay.mjs'), '--local', local, '--widths', '1440', '--plan', plan, '--out', dir]
      if (label === 'fixed') args.push('--recheck', prefix + 'fault/report.json')
      const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', timeout: 120000 })
      const report = JSON.parse(read(join(dir, 'report.json')))
      const rows = (await readPosts()).slice(3)
      const detail = await fetch(local + '/posts/4')
      const body = await detail.text()
      const list = await (await fetch(local + '/posts')).text()
      const row = report.results[0]
      runs.push({ label, ...audit, report: relative(root, join(dir, 'report.json')),
        status: row.status, requests: row.requests, planHash: report.planHash, recovered: report.recovered,
        rows, detailStatus: detail.status, detailMatches: rows.length === 1 && body.includes(rows[0].title) && body.includes(rows[0].content),
        listMatches: rows.length === 1 && list.includes(rows[0].title) })
      save(out, { metadata, mutant: mutant.id, runs })
      if (result.error) throw result.error
      assert.equal(result.status, label === 'fault' ? 1 : 0)
      assert.equal(report.results.length, 1)
      assert.equal(report.planHash, sha(readFileSync(plan)))
      assert.equal(detail.status, 200)
      assert.equal(row.status, label === 'fault' ? 'FAIL' : 'PASS')
      assert.deepEqual(row.requests, ['POST /posts/new'])
      assert.equal(rows[0]?.title, label === 'fault' ? 'Untitled Draft' : 'Harbor Notes')
      assert(runs.at(-1).detailMatches && runs.at(-1).listMatches)
      if (label === 'fixed') assert.deepEqual(report.recovered, ['1-1440'])
    } finally { await stop() }
  }
}

async function main() {
  try {
    const metadata = await setup()
    console.log(metadata.database, metadata.local, metadata.snapshot)
    const clean = build('clean')
    if (opts.proof) await proof(metadata, clean)
    else await compare(metadata, clean)
  } finally {
    try { await stop() } finally {
      try { await client?.end() } finally {
        if (pgStarted) run(pgBin('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'])
        remove(work)
      }
    }
  }
}

// No Link on the original form. Isolate explicit browser fetch probes from all trials.
async function probe(executor, clean) {
  const site = makeSite({ local })
  const row = { started: false, requests: [], startup: [], errors: [] }
  const attach = site.attach
  let page, session
  site.attach = async (context, log) => {
    await attach(context, log)
    page = context.pages()[0]
  }
  try {
    await start(clean)
    session = await executor.open({ width: 1440, site, row })
    await session.goto(local + '/posts/new')
    row.started = true
    const probes = []
    for (const [path, headers] of [
      ['/posts?_rsc=audit', {}],
      ['/posts', { 'next-router-prefetch': '1' }],
      ['/posts?_rsc=flight', { rsc: '1', 'next-router-prefetch': '1' }],
      ['/posts', {}],
    ]) {
      const response = await page.evaluate(async ([path, headers]) => {
        const r = await fetch(path, { headers })
        return { status: r.status, type: r.headers.get('content-type'), bytes: (await r.arrayBuffer()).byteLength }
      }, [path, headers])
      probes.push({ path, headers, ...response, requests: [...row.requests] })
      assert.equal(response.status, 200)
      assert.deepEqual(row.requests, probes.length === 4 ? ['GET /posts'] : [])
    }
    assert.match(probes[2].type, /text\/x-component/)
    assert.deepEqual(row.errors, [])
    return probes
  } finally {
    try { await session?.close() } finally { await stop() }
  }
}

// Supply the unchanged factorial runner with two local sites on one port. The executor
// opens a pristine production snapshot for each replay and records independent evidence.
function auditedExecutor(browser, snapshots, audit) {
  return {
    async open({ width, site, row }) {
      const [variant, snapshot] = snapshots.get(site)
      const entry = { variant, actions: [], rscGets: 0 }
      audit.push(entry)
      let session
      try {
        Object.assign(entry, await start(snapshot))
        const observed = { ...site, async attach(context, log) {
          context.on('request', req => {
            if (req.method() === 'GET' && new URL(req.url()).searchParams.has('_rsc')) entry.rscGets++
          })
          context.on('response', response => {
            const req = response.request()
            if (req.method() !== 'POST') return
            entry.actions.push({ path: new URL(req.url()).pathname, nextAction: !!req.headers()['next-action'],
              status: response.status(), redirect: response.headers()['x-action-redirect'] ?? null })
          })
          await site.attach(context, log)
        } }
        session = await browser.open({ width, site: observed, row })
      } catch (error) {
        await stop()
        throw error
      }
      return { ...session, async close() {
        try {
          await session.close()
          Object.assign(entry, { requests: row.requests, startup: row.startup, path: row.path,
            inserted: (await readPosts()).slice(3) })
        } finally { await stop() }
      } }
    },
  }
}

async function compare(metadata, clean) {
  const arms = (opts.arms || 'A,B,C,D').split(',')
  assert.equal(arms.length, new Set(arms).size)
  assert(arms.every(a => Object.hasOwn(FACTORIAL_ARMS, a)))
  const width = Number(opts.width || 1440)
  const seed = Number(opts.seed ?? 42)
  const rng = mulberry32(seed)
  const provider = opts.provider || 'openai'
  const call = modelClient({ ...opts, provider })
  const judgeModel = opts['judge-model'] || opts.model
  const judge = modelClient({ ...opts, provider, model: judgeModel })
  // Keep compilation out of the browser's memory budget. No writes occur between builds.
  const builds = new Map(mutants.map(m => [m.id, buildMutant(m)]))
  const browser = await createPlaywrightExecutor({ bypass: host })
  const blocks = []
  const startedAt = new Date().toISOString()
  try {
    const prefetchAudit = await probe(browser, clean)
    for (const mutant of mutants) {
      const order = shuffleArms(arms, rng)
      let goals, stage0Error, analystCalls = 0
      try {
        goals = await extractSharedStage0({ intent: mutant.intent, call: (...args) => { analystCalls++; return call(...args) } })
        if (goals.blocked) stage0Error = 'Needs clarification: ' + goals.blocked
      } catch (error) { stage0Error = error.message.slice(0, 300) }
      const task = goals?.tasks?.[0]
      const restore = apply(mutant)
      const bad = builds.get(mutant.id)
      let source, contextMeta
      try {
        const context = buildControlledContext({ repo: repository(app), repoRoot: app, mutant,
          keywords: goals?.keywords || [], trigger: task?.trigger || mutant.intent, retrievalMode: 'pinned' })
        source = context.source
        contextMeta = context.contextMeta
        assert(contextMeta.mutatedLineVisible)
        assert(source.some(line => line.startsWith(contextMeta.mutatedLineRef + ' ') && line.includes(mutant.patch.replace.trim())))
      } finally { restore() }
      const cleanSite = makeSite({ local })
      const buggySite = makeSite({ local })
      const snapshots = new Map([[cleanSite, ['clean', clean]], [buggySite, ['buggy', bad]]])
      const block = { mutant: mutant.id, bugType: mutant.bugType, order, analystCalls, task, contextMeta, results: {} }
      for (const arm of order) {
        const audit = []
        const refusalKind = classifyRefusalReason(stage0Error)
        const row = stage0Error
          ? { arm, ...FACTORIAL_ARMS[arm], genCalls: analystCalls, judgeCalls: 0, genMs: 0, totalMs: 0,
              blockedStage: 'analyst', genError: stage0Error, refusalKind, outcome: refusalKind, oracleCoverage: 0,
              cleanVerdict: 'BLOCKED', buggyVerdict: 'BLOCKED', artifact: null }
          : await runFactorialArm(arm, { intent: mutant.intent, task, source, call, judge,
              executor: auditedExecutor(browser, snapshots, audit), cleanSite, buggySite, width })
        // Do not let the base runner classify an infrastructure exception as refusal.
        if (row.genError && !row.blockedStage) throw Error(row.genError)
        assert.deepEqual(audit.map(a => a.variant), row.genError ? [] : ['clean', 'buggy'])
        block.results[arm] = { ...row, audit }
        console.log(mutant.id, arm, row.outcome, row.cleanVerdict, row.buggyVerdict, row.genError || '')
      }
      remove(bad)
      blocks.push(block)
      const summary = Object.fromEntries(arms.map(a => [a, summarize2x2Arm(blocks.map(b => b.results[a]))]))
      const rows = blocks.flatMap(b => Object.values(b.results))
      const audits = rows.flatMap(r => r.audit)
      const totals = summarize2x2Arm(rows)
      assert.equal(totals.browserReplays, audits.length)
      save(out, { experiment: 'prisma-local-2x2', startedAt, updatedAt: new Date().toISOString(), metadata, model: opts.model,
        provider, judgeModel, retrievalMode: 'pinned', seed, width, browser: browser.version, totalMutants: mutants.length,
        completedBlocks: blocks.length, mutatedLineVisibleBlocks: blocks.filter(b => b.contextMeta.mutatedLineVisible).length,
        totalGenerationTrials: rows.length, executedPairs: totals.executedPairs, totalActualBrowserReplays: audits.length,
        serverActionResponses: audits.flatMap(a => a.actions).filter(a => a.nextAction).length,
        auditedPosts: audits.flatMap(a => a.requests).filter(req => req === 'POST /posts/new').length,
        prefetchAudit, summary, totals, blocks })
      console.log('Completed', blocks.length, 'blocks,', audits.length, 'replays')
    }
  } finally { await browser.close() }
}

await main()
