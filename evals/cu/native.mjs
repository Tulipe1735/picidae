import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs, promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { visualLocator } from '../../src/grounding.mjs'
import { openNativeWindow } from '../../src/native.mjs'
import { evaluate } from '../../src/oracle.mjs'

if (!process.env.XAUTHORITY?.includes('/xvfb-run.') || !process.env.DBUS_SESSION_BUS_ADDRESS) {
  throw Error('Run this fixture through bash evals/cu/native.sh')
}
const humanPid = Number(process.argv[2])
const pid = Number(process.argv[3])
const { values } = parseArgs({ args: process.argv.slice(4), options: {
  model: { type: 'string' },
  endpoint: { type: 'string' },
  routing: { type: 'string' },
  scenario: { type: 'string', default: 'tiered' },
} })
const { scenario } = values
const canvas = scenario.startsWith('canvas-')
const mode = scenario.replace(/^canvas-/, '')
const title = canvas ? 'CU Canvas' : 'CU Target'
const modes = canvas ? ['tiered', 'restore', 'takeover'] : ['tiered', 'stable', 'noise', 'resize', 'restore', 'takeover']
if (!modes.includes(mode)) {
  throw Error('Unknown native scenario: ' + scenario)
}
const routing = values.routing || (canvas || mode === 'tiered' ? 'tiered' : 'vision')
const changesSize = ['resize', 'restore'].includes(mode)
if ((canvas || routing === 'vision') && !values.model) {
  throw Error('Use --model when running vision routing or inference-time perturbations')
}

const xdo = (...args) => execFileSync('xdotool', args, { encoding: 'utf8', timeout: 5000 }).trim()
const find = (pid, title) => {
  const id = xdo('search', '--sync', '--all', '--onlyvisible', '--pid', String(pid), '--name', '^' + title + '$')
  if (!/^\d+$/.test(id)) throw Error('Ambiguous fixture window')
  return id
}
const human = find(humanPid, 'CU Typist')
const target = find(pid, title)
xdo('windowactivate', '--sync', human)
await delay(180)

const phrase = 'abcdefghijklmnopqrstuvwx'
const typed = () => existsSync(process.env.HOME + '/typed') ? readFileSync(process.env.HOME + '/typed', 'utf8') : ''
const plan = JSON.parse(readFileSync(new URL('plan.json', import.meta.url)))
const { steps, checks } = plan.cases[0]
const trace = []
const actions = []
let typing
let firstVision = true
const vision = values.model && visualLocator(values)

async function locate(input) {
  const first = firstVision
  firstVision = false
  const start = performance.now()
  const inference = vision(input).finally(() => {
    trace.at(-1).requestMs = Math.round(performance.now() - start)
  })
  async function perturb() {
    if (!first) return
    if (mode === 'takeover') xdo('windowactivate', '--sync', target)
    if (changesSize) xdo('windowsize', target, '490', '180')
    if (mode === 'restore') {
      await delay(250)
      xdo('windowsize', target, String(input.width), String(input.height))
      await delay(150)
    }
  }
  const [point] = await Promise.all([inference, perturb()])
  if (mode !== 'takeover' && !(changesSize && first) && !typing) {
    typing = promisify(execFile)('xdotool', ['type', '--delay', '100', phrase])
    await delay(120)
  }
  return point
}

const session = openNativeWindow({ pid, title, locate: vision && locate, routing, trace })
async function observeTarget() {
  const state = await session.read()
  if (state.hasA11y !== !canvas) throw Error('Unexpected fixture accessibility tree')
  return canvas ? JSON.parse(readFileSync(process.env.HOME + '/canvas_state.json')) : state
}
const report = {
  backend: canvas ? 'x11-pixel' : 'x11-atspi',
  routing,
  model: values.model ?? null,
  scenario,
  trace,
  actions,
  passed: false,
}
const runStart = performance.now()
try {
  const before = await observeTarget()
  for (const step of steps) {
    if (!canvas && routing !== 'vision') {
      typing = promisify(execFile)('xdotool', ['type', '--delay', '100', phrase])
      await delay(120)
    }
    await session.perform(step)
    const during = typed()
    const focusDuring = xdo('getwindowfocus') === human
    await typing
    typing = null
    const expected = phrase.repeat(actions.length + 1)
    const preserved = focusDuring && xdo('getwindowfocus') === human && !existsSync(process.env.HOME + '/misclick') &&
      during.length > expected.length - phrase.length && during.length < expected.length && typed() === expected
    actions.push({ op: step.op, during, typed: typed(), focusDuring, preserved })
    if (!preserved) throw Error('Foreground input disrupted')
  }
  const { text, fields } = await observeTarget()
  report.observation = { intent: plan.intent, before: before.text, after: text, fields }
  report.verdicts = await Promise.all(checks.map(c => evaluate(c, report.observation)))
  report.passed = report.verdicts.every(v => v.status === 'PASS')
} catch (error) {
  report.blocked = error.message
} finally {
  await session.close()
  const tier2Events = trace.filter(e => e.tier === 2)
  report.summary = {
    elapsedMs: Math.round(performance.now() - runStart),
    tier1Steps: trace.filter(e => e.tier === 1 && e.decision === 'dispatched').length,
    tier2Steps: tier2Events.filter(e => e.decision === 'dispatched').length,
    vlmCalls: tier2Events.filter(e => e.requestMs !== undefined || e.modelMs !== undefined).length,
    staleRetries: tier2Events.filter(e => e.decision === 'stale').length,
    observedFrames: trace.reduce((sum, e) => sum + (e.observed || 0), 0),
    totalRequestMs: trace.reduce((sum, e) => sum + (e.requestMs || 0), 0),
    totalInputTokens: trace.reduce((sum, e) => sum + (e.point?.input_tokens || 0), 0),
    userCharsPreserved: actions.every(a => a.preserved) ? `${typed().length}/${phrase.length * actions.length}` : 'disrupted',
  }
  writeFileSync(process.env.HOME + '/result.json', JSON.stringify(report, null, 2) + '\n')
}

const attempts = trace.filter(e => e.tier === 2)
const dispatched = trace.filter(e => e.decision === 'dispatched')
if (canvas && routing === 'tiered' && trace.filter(e => e.tier === 1 &&
    e.decision === 'fallback' && e.reason === 'No AT-SPI accessibility tree').length !== (mode === 'takeover' ? 1 : 2)) {
  process.exitCode = 1
}
if (mode === 'takeover') {
  if (report.blocked !== 'User takeover' || dispatched.length || report.summary.vlmCalls !== 1) process.exitCode = 1
} else if (!report.passed ||
    (canvas && dispatched.some(e => e.track !== 'x11_pixel' || !e.pointerUnchanged || e.delivery !== 'confirmed_visual')) ||
    (scenario === 'tiered' && report.summary.vlmCalls !== 0) ||
    (scenario === 'noise' && (report.summary.staleRetries !== 0 || !trace.some(e => (e.maxNoiseMad || 0) > 0))) ||
    (changesSize && attempts[0]?.decision !== 'stale') ||
    (mode === 'restore' && attempts[0]?.revision !== 3)) {
  process.exitCode = 1
}
