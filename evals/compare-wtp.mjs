// Serial, paired WebTestPilot experiment. The local forwarding server counts actual
// BAML HTTP attempts (including parser and retries), without logging request bodies.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { buildMallSnapshot } from './compare-p0.mjs'
import { classify2x2Trial } from './compare-2x2.mjs'
import { makeSite } from '../src/site.mjs'

const root = resolve(import.meta.dirname, '..')
const web = resolve(root, '../online-mall/web')
const wtp = resolve(root, '../WebTestPilot/webtestpilot')
const source = 'runs/exp-2x2-gpt62sol-r2.json'
const read = path => JSON.parse(readFileSync(resolve(root, path)))
const hash = path => createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex')
const reference = read(source)
const model = reference.model
const smoke = process.argv.includes('--smoke')
const ids = smoke ? ['RM08'] : ['RM01','RM02','RM03','RM04','RM05','RM06','RM07','RM08','RM09','RM11','RM12','RM22']
const file = resolve(root, 'runs/exp-wtp-' + (smoke ? 'smoke' : 'vs-ours') + '.json')
const mutantFile = 'evals/mall-mutants-24.json'
const mutants = read(mutantFile).filter(m => ids.includes(m.id.slice(0,4)))
const rev = dir => execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim()
const report = {startedAt:new Date(), model, source, referenceHash:hash(source), mutantsHash:hash(mutantFile),
  webRev:rev(web), wtpRev:rev(wtp), mode:'playwright-code-gen', inferMissingSteps:true, ids, pairs:[]}

// Recalculate all table cells from raw paired results without starting a browser.
function audit(saved) {
  for (const key of ['model','source','referenceHash','mutantsHash','ids','mode','inferMissingSteps']) {
    assert.deepEqual(saved[key], report[key], key)
  }
  assert.equal(reference.judgeModel, model)
  assert.equal(reference.retrievalMode, 'pinned')
  assert.deepEqual(saved.pairs.map(p=>p.id), mutants.map(m=>m.id))
  const totals = () => ({discriminating:0, false_pass_weak:0, false_pass_inverted:0,
    broken_test:0, cleanNonPass:0, errors:0, replays:0, setupCalls:0, runtimeCalls:0,
    setupMs:0, runtimeMs:0})
  const W = totals(), D = totals()
  const stages = {}
  for (const [index,p] of saved.pairs.entries()) {
    const m = mutants[index]
    const ref = reference.blocks.find(b=>b.mutant===p.id).results.D
    assert.equal(p.intent, m.intent)
    assert.equal(p.path, ref.artifact.path)
    assert.equal(p.mocks, m.mocks)
    assert.equal(ref.genError, null)
    for (const [key, value] of Object.entries(p.D)) assert.deepEqual(value, ref[key])
    assert.equal(classify2x2Trial(ref), ref.outcome)
    D[ref.outcome]++
    D.cleanNonPass += Number(ref.cleanVerdict !== 'PASS')
    D.replays += 2
    D.setupCalls += ref.genCalls
    D.runtimeCalls += ref.judgeCalls
    D.setupMs += ref.genMs
    D.runtimeMs += ref.totalMs - ref.genMs
    assert.equal(p.outcome, classify2x2Trial({cleanVerdict:p.clean.verdict,buggyVerdict:p.buggy.verdict}))
    W[p.outcome]++
    W.cleanNonPass += Number(p.clean.verdict !== 'PASS')
    for (const row of [p.clean,p.buggy]) {
      assert.equal(row.browser, reference.browser)
      assert.equal(row.mocksHash, m.mocks ? hash(m.mocks) : null)
      assert.equal(row.verdict, row.error ? 'ERROR' : row.reports.length ? 'FAIL' : 'PASS')
      W.errors += Number(row.verdict === 'ERROR')
      W.replays += row.replays
      W.setupMs += row.parseMs
      W.runtimeMs += row.ms - row.parseMs
      for (const {stage} of row.calls) {
        stages[stage] = (stages[stage] || 0) + 1
        if (stage === 'parse' || stage === 'infer') W.setupCalls++
        else W.runtimeCalls++
      }
    }
    console.log(p.id.slice(0,4), p.clean.verdict, p.buggy.verdict, p.outcome,
      p.clean.calls.length+p.buggy.calls.length, p.clean.ms+p.buggy.ms)
  }
  for (const totals of [W,D]) {
    totals.callsPerReplay = (totals.setupCalls+totals.runtimeCalls)/totals.replays
    totals.msPerReplay = (totals.setupMs+totals.runtimeMs)/totals.replays
  }
  console.log({W,D,stages})
}

if (process.argv.includes('--audit')) {
  audit(read(file))
  process.exit(0)
}

async function listen(handler) {
  const server = createServer((req, res) => handler(req, res).catch(e => {
    console.error(e.message)
    res.writeHead(502).end()
  }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { origin: 'http://127.0.0.1:' + server.address().port, close: () => server.close() }
}

// Reuse the original site implementation for matching, response defaults, storage,
// SPA fallback and startup/request bookkeeping. Translate only the loopback origin.
async function serve(dist, mocks) {
  const site = makeSite({dist, mocks})
  const log = {started:false, requests:[], startup:[], errors:[]}
  let route, init
  await site.attach({
    route: (_, fn) => { route = fn },
    routeWebSocket() {},
    addInitScript: (fn, seed) => { init = '(' + fn + ')(' + JSON.stringify(seed) + ')' },
  }, log)
  const server = await listen(async (req,res) => {
    const data = (await buffer(req)).toString()
    await route({
      request: () => ({method:()=>req.method, url:()=>site.host + req.url, postData:()=>data,
        resourceType:()=>req.headers['x-wtp-type']}),
      abort: () => res.destroy(),
      fulfill: async ({status=200, headers={}, contentType, body, json}) => {
        if (json !== undefined) { body = JSON.stringify(json); contentType = 'application/json' }
        if (contentType) res.setHeader('content-type', contentType)
        res.writeHead(status, headers).end(body)
      }
    })
  })
  return {...server, init, log, hash:site.mocksHash}
}

function stage(payload) {
  const text = payload.messages.flatMap(m => typeof m.content === 'string' ? [m.content] :
    m.content.map(p => p.text || '')).join(' ')
  for (const [key, name] of [
    ['semantic intent extraction','parse'],['semantic intent understanding','infer'],
    ['given two page screenshots','samePage'],['given a page screenshot','abstract'],
    ['precondition assertion','pre'],['postcondition assertion','post'],
    ['using Playwright','action'],['Extract structured data','extract']
  ]) if (text.includes(key)) return name
  return 'other'
}

async function run(dist, mutant, path, steps) {
  const site = await serve(dist, mutant.mocks ? resolve(root, mutant.mocks) : undefined)
  const calls = []
  const proxy = await listen(async (req,res) => {
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end()
    const body = await buffer(req)
    const call = {stage:stage(JSON.parse(body))}
    calls.push(call)
    site.log.started = true
    const t = Date.now()
    const response = await fetch('http://127.0.0.1:3425/v1/chat/completions', {
      method:'POST', body, headers:{'Content-Type':'application/json',Authorization:'Bearer magpie'},
      signal:AbortSignal.timeout(120000)
    })
    const result = await response.text()
    call.ms = Date.now() - t
    call.status = response.status
    console.log(' ', call.stage, call.status, call.ms)
    res.writeHead(response.status, {'content-type':'application/json'}).end(result)
  })
  try {
    const proc = spawn(resolve(wtp,'.venv/bin/python'), [resolve(root,'evals/run_wtp_bridge.py')], {
      cwd:wtp, env:{...process.env, BAML_LOG:'off', OPENAI_API_KEY:'magpie',
        OPENAI_BASE_URL:proxy.origin+'/v1', OPENAI_MODEL_NAME:model}
    })
    let stdout = '', stderr = ''
    proc.stdout.on('data', s => { stdout += s })
    proc.stderr.on('data', s => { stderr = (stderr + s).slice(-700) })
    proc.stdin.end(JSON.stringify({origin:site.origin, init:site.init, path, intent:mutant.intent, steps}))
    const [code] = await once(proc,'close')
    if (code) throw Error('Bridge exit ' + code + ' ' + stderr)
    const row = JSON.parse(stdout)
    console.log(row.verdict, row.error || row.reports, row.ms, row.finalPath, site.log.requests)
    return {...row, calls, mocksHash:site.hash, network:site.log}
  } finally { site.close(); proxy.close() }
}

const cleanBuild = buildMallSnapshot(web)
try {
  for (const m of mutants) {
    const arm = reference.blocks.find(b=>b.mutant===m.id).results.D
    const path = arm.artifact.path
    console.log(m.id, path)
    const pair = {id:m.id, bugType:m.bugType, path, mocks:m.mocks, intent:m.intent,
      D:{outcome:arm.outcome,cleanVerdict:arm.cleanVerdict,buggyVerdict:arm.buggyVerdict,
        genCalls:arm.genCalls, judgeCalls:arm.judgeCalls, genMs:arm.genMs,totalMs:arm.totalMs,
        buggyChecks:arm.buggyChecks}}
    report.pairs.push(pair)
    const build = buildMallSnapshot(web,m.patch)
    try {
      pair.clean = await run(cleanBuild.distDir,m,path)
      writeFileSync(file,JSON.stringify(report,null,2)+'\n')
      if (!smoke) {
        pair.buggy = await run(build.distDir,m,path,pair.clean.steps)
        pair.outcome = classify2x2Trial({cleanVerdict:pair.clean.verdict,buggyVerdict:pair.buggy.verdict})
      }
      writeFileSync(file,JSON.stringify(report,null,2)+'\n')
    } finally { rmSync(build.temp,{recursive:true,force:true}) }
  }
} finally { rmSync(cleanBuild.temp,{recursive:true,force:true}) }
