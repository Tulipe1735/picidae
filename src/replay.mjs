import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import { modelClient } from './model.mjs'
import { makeSite } from './site.mjs'
import { evaluate } from './oracle.mjs'
import { createPlaywrightExecutor } from './executor.mjs'

const { values: opts } = parseArgs({ options: Object.fromEntries(
  ['plan', 'out', 'origin', 'entries', 'dist', 'local', 'mocks', 'widths', 'model', 'provider', 'endpoint', 'reasoning', 'recheck'].map(k => [k, { type: 'string' }])
) })
if (!opts.out || !opts.plan) throw Error('Provide --plan FILE --out NEW_DIR and --dist DIR, --local URL, or --origin URL --entries PATHS')
const raw = readFileSync(opts.plan)
const plan = JSON.parse(raw)
if (plan.version !== 1 || !plan.cases?.length || !plan.intent) throw Error('Invalid or empty plan')
const judge = opts.model ? modelClient(opts) : null
const site = makeSite({ ...opts, entries: opts.entries?.split(','), hashes: JSON.parse(process.env.ENTRY_HASHES || '{}') })
const widths = (opts.widths || '1440,390').split(',').map(Number)
if (widths.some(w => !Number.isInteger(w) || w < 240 || w > 4096) || new Set(widths).size !== widths.length) {
  throw Error('Invalid viewport widths')
}
const report = {
  intent: plan.intent,
  planHash: createHash('sha256').update(raw).digest('hex'),
  mocksHash: site.mocksHash,
  origin: site.host,
  widths,
  model: opts.model || null,
  started: new Date().toISOString(),
  assets: site.assets,
  results: [],
}
const previous = opts.recheck && JSON.parse(readFileSync(opts.recheck))
if (previous && (previous.planHash !== report.planHash || (previous.mocksHash ?? null) !== report.mocksHash ||
    previous.origin !== report.origin || previous.model !== report.model ||
    String(previous.widths) !== String(widths) ||
    previous.results.length !== plan.cases.length * widths.length)) throw Error('Incompatible baseline')
mkdirSync(opts.out)
writeFileSync(join(opts.out, 'plan.json'), raw)

const executor = await createPlaywrightExecutor({ bypass: site.bypass })
report.browser = executor.version

function write() {
  writeFileSync(join(opts.out, 'report.json'), JSON.stringify(report, null, 2) + '\n')
}

async function run(test, id, width) {
  const row = { id, scenario: test.scenario, started: false, startup: [], requests: [], actions: [], checks: [], errors: [], screenshots: [] }
  const session = await executor.open({ width, site, row })
  async function capture(suffix) {
    const file = id + '-' + suffix + '.png'
    await session.screenshot(join(opts.out, file))
    row.screenshots.push(file)
  }
  let observation
  try {
    const url = new URL(test.path, site.host)
    if (url.origin !== site.host || !test.steps?.length || !test.checks?.length) throw Error('Invalid case')
    await session.goto(url.href)
    const before = await session.text()
    await capture('before')
    row.started = true
    for (const step of test.steps) {
      row.actions.push(await session.perform(step))
      if (row.actions.length < test.steps.length) await capture(String(row.actions.length))
    }
    await session.settle()
    const after = await session.text()
    const fields = await session.readFields(test.checks)
    row.path = session.path()
    observation = { intent: plan.intent, before, after, path: row.path, requests: row.requests, fields }
    await capture('after')
  } catch (e) {
    row.errors.push(e.message)
    await capture('error').catch(() => {})
  } finally {
    await session.close()
  }
  if (observation && !row.errors.length) {
    for (const check of test.checks) {
      try { row.checks.push(await evaluate(check, observation, judge)) }
      catch (e) { row.errors.push(e.message) }
    }
  }
  row.status = row.errors.length ? 'BLOCKED' : row.checks.some(c => c.status === 'FAIL') ? 'FAIL'
    : row.checks.some(c => c.status === 'REVIEW') ? 'REVIEW' : 'PASS'
  if (previous) row.previous = previous.results.find(t => t.id === id).status
  report.results.push(row)
  console.log(id, row.status, row.errors[0]?.split('\n')[0] ?? '')
  write()
}

try {
  for (const [index, test] of plan.cases.entries()) {
    for (const width of widths) await run(test, (index + 1) + '-' + width, width)
  }
} finally {
  await executor.close()
}
report.verified = report.results.every(row => row.status === 'PASS')
report.recovered = report.results.filter(row => row.previous === 'FAIL' && row.status === 'PASS').map(row => row.id)
write()
if (!report.verified) process.exitCode = 1
