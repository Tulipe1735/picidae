import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { windowPerformer } from '../../src/native.ts'
import { evaluate } from '../../src/oracle.ts'
import { openWorker } from './worker.mjs'

const [gtk, pid, scenario, backend, index, legacy] = process.argv.slice(2)
const home = process.env.HOME
assert(
  process.env.XAUTHORITY?.includes('/xvfb-run.') && process.env.DBUS_SESSION_BUS_ADDRESS && home.includes('/cu-perf-'),
)
const takeover = scenario === 'takeover-preempt'
const canvas = takeover || scenario === 'tier2-canvas-restore'
const noise = scenario === 'tier2-noise-gate'
const globalClick = backend === 'global-xdotool'
const title = canvas ? 'CU Canvas' : 'CU Target'
const xdo = (...args) => execFileSync('xdotool', args, { encoding: 'utf8', timeout: 5000 }).trim()
const asyncXdo = (...args) => promisify(execFile)('xdotool', args, { timeout: 5000 })
function find(id, name) {
  const window = xdo('search', '--sync', '--all', '--onlyvisible', '--pid', id, '--name', '^' + name + '$')
  assert.match(window, /^\d+$/)
  return window
}
const human = find(gtk, 'CU Typist')
const target = find(pid, title)
xdo('windowmove', target, '80', '100', 'windowmove', human, '670', '100', 'windowactivate', '--sync', human)
await delay(200)
assert.equal(xdo('getwindowfocus'), human)
const monitor = spawn('/usr/bin/python3', ['focus.py', human, target], { stdio: ['ignore', 'pipe', 'inherit'] })
const events = createInterface({ input: monitor.stdout })
assert.deepEqual(await once(events, 'line'), ['ready'])
let activation
let losses = 0
events.on('line', line => {
  const [kind, stamp] = line.split(' ')
  if (kind === 'loss') losses++
  else activation ??= BigInt(stamp)
})
const plan = JSON.parse(readFileSync('../cu/plan.json'))
const { steps, checks } = plan.cases[0]
const marker = process.env.PICIDAE_TRIAL_MARKER
if (marker) {
  assert.match(marker, /^P[0-9a-f]{8}$/)
  steps[0].value = checks[0].expected = marker
  checks[1].expected = 'Ready ' + marker
}
const phrase = 'abcdefghijklmnopqrstuvwx'.repeat(2)
const typed = () => (existsSync(home + '/typed') ? readFileSync(home + '/typed', 'utf8') : '')
const canvasState = () => JSON.parse(readFileSync(home + '/canvas_state.json'))
const trace = []
const row = { scenario, backend, runIndex: Number(index), timestamp: new Date().toISOString(), trace }
let worker
let activationJob
let aborted
let locateCount = 0
async function locate({ op, width, height, png, signal }) {
  const first = ++locateCount === 1
  assert.equal(png.toString('ascii', 1, 4), 'PNG')
  if (takeover) {
    const interrupted = new Promise((_, reject) => {
      signal.addEventListener(
        'abort',
        () => {
          aborted = process.hrtime.bigint()
          reject(signal.reason)
        },
        { once: true },
      )
    })
    // Both workers exit autonomously on takeover.
    activationJob = delay(80).then(() => {
      row.peakRssKb = worker.rss()
      return asyncXdo('windowactivate', '--sync', target)
    })
    return interrupted
  }
  const think = delay(250)
  if (canvas && first) {
    xdo('windowsize', '--sync', target, '490', '180')
    await delay(120)
    xdo('windowsize', '--sync', target, String(width), String(height))
  }
  await think
  return { status: 'visible', x: 150, y: canvas ? (op === 'fill' ? 56 : 112) : op === 'fill' ? 28 : 72 }
}

async function run() {
  const routing = takeover || noise ? 'vision' : 'tiered'
  let before
  let perform
  if (!globalClick) {
    worker = openWorker(backend, legacy, pid, title)
    before = await worker.request('read')
    const cold = performance.now() - worker.start
    row.hasA11y = before.hasA11y
    if (scenario === 'cold-start-read') {
      row.coldStartMs = cold
      row.pass = before.hasA11y && before.fields.Title === '' && before.text.includes('Waiting')
      return
    }
    if (canvas) before = canvasState()
    perform = windowPerformer({ ...worker, routing, locate, trace })
    if (takeover) {
      await assert.rejects(perform(steps[0]), { message: 'User takeover' })
      await activationJob
      assert.equal(xdo('getwindowfocus'), target)
      assert(activation && aborted)
      row.activationNs = String(activation)
      row.abortNs = String(aborted)
      row.preemptMs = Number(aborted - activation) / 1e6
      row.misdispatches = worker.commands.filter(c => c === 'commit' || c === 'act_semantic').length
      row.abortReason = worker.signal.reason.message
      row.pass =
        !row.hasA11y &&
        row.preemptMs >= 0 &&
        row.misdispatches === 0 &&
        locateCount === 1 &&
        JSON.stringify(before) === JSON.stringify(canvasState())
      return
    }
  }
  const typing = asyncXdo('type', '--delay', globalClick || scenario === 'tier1-semantic' ? '14' : '64', phrase)
  await delay(50)
  // GTK rewrites this file on each character. Avoid sampling a truncated file.
  for (let i = 0; i < (marker ? 200 : 10); i++) {
    row.typedBefore = typed().length
    if (row.typedBefore) break
    await delay(2)
  }
  if (globalClick) {
    xdo('mousemove', '--window', target, '150', '28', 'click', '1')
  } else {
    const start = performance.now()
    for (const step of steps) await perform(step)
    row.workflowMs = performance.now() - start
  }
  row.typedDuring = typed().length
  await typing
  await delay(50)
  row.focusPreserved = xdo('getwindowfocus') === human
  row.focusChanges = losses
  row.typed = typed().length
  row.exactText = typed() === phrase
  if (globalClick) {
    row.pass = row.typed > 0 && row.typed < 48 && losses > 0 && !row.focusPreserved
    return
  }
  // XSendEvent acknowledges dispatch before the fixture drains its event queue.
  // Wait for the preview event, regardless of whether its value is correct.
  if (marker && canvas) {
    const start = performance.now()
    while (canvasState().text === 'Waiting' && performance.now() - start < 2000) await delay(20)
    row.previewWaitMs = performance.now() - start
  }
  const after = canvas ? canvasState() : await worker.request('read')
  if (marker) row.observedTitle = after.fields.Title
  row.verdicts = await Promise.all(
    checks.map(check =>
      evaluate(check, { intent: plan.intent, before: before.text, after: after.text, fields: after.fields }),
    ),
  )
  const sent = trace.filter(e => e.decision === 'dispatched')
  row.observedFrames = trace.reduce((s, e) => s + (e.observed ?? 0), 0)
  row.maxNoiseMad = Math.max(...trace.map(e => e.maxNoiseMad ?? 0))
  row.staleRetries = trace.filter(e => e.decision === 'stale').length
  row.pass =
    row.hasA11y === !canvas &&
    row.verdicts.every(v => v.status === 'PASS') &&
    row.typedBefore > 0 &&
    row.typedDuring < 48 &&
    row.exactText &&
    losses === 0 &&
    row.focusPreserved &&
    !existsSync(home + '/misclick') &&
    sent.length === 2 &&
    sent.every(e => e.track === (canvas ? 'x11_pixel' : 'atspi')) &&
    row.staleRetries === Number(canvas) &&
    (canvas
      ? trace.filter(e => e.decision === 'fallback' && e.reason === 'No AT-SPI accessibility tree').length === 2 &&
        trace[1].decision === 'stale' &&
        trace[1].revision === 3 &&
        sent.every(e => e.delivery === 'confirmed_visual' && e.pointerUnchanged)
      : noise
        ? row.maxNoiseMad > 0 && sent.every(e => e.tier === 2 && e.observed > 1)
        : sent.every(e => e.tier === 1 && e.observed === 0))
}
try {
  await run()
} finally {
  if (worker) {
    row.commands = worker.commands
    row.peakRssKb ??= worker.rss()
    await worker.close()
  }
  assert(monitor.kill())
}
writeFileSync(home + '/result.json', JSON.stringify(row))
