import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { openNativeWindow } from '../../src/native.ts'
import { visualLocator } from '../../src/grounding.ts'
import { evaluate } from '../../src/oracle.ts'

const { values } = parseArgs({ options: {
  scenario: { type: 'string', default: 'win-tiered' },
  model: { type: 'string', default: 'codex/gpt-6.1-terra' },
  endpoint: { type: 'string' }, overlay: { type: 'boolean' }, demo: { type: 'boolean' },
} })
const { scenario, demo } = values
const overlay = Boolean(values.overlay || demo)
if (!['win-tiered', 'win-canvas-tiered', 'win-canvas-restore', 'win-canvas-takeover', 'win-canvas-hide'].includes(scenario)) {
  throw Error('Unknown Windows scenario')
}
const canvas = scenario.startsWith('win-canvas-')
const perturb = scenario.split('-').at(-1)
const abortReason = { takeover: 'User takeover', hide: 'Window disappeared' }[perturb]
const plan = JSON.parse(readFileSync(new URL('plan.json', import.meta.url)))
const { steps, checks } = plan.cases[0]
const convert = (flag, path) => process.platform === 'linux'
  ? execFileSync('wslpath', [flag, path], { encoding: 'utf8' }).trim() : path
const fixture = spawn('python.exe', ['-B', convert('-w', fileURLToPath(new URL('win32_fixture.py', import.meta.url))),
  '--mode', canvas ? 'canvas' : 'uia', ...(demo ? ['--demo'] : [])], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
fixture.stdin.on('error', () => {})
const closed = new Promise(resolve => fixture.once('close', resolve))
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]()
const send = command => fixture.stdin.writable && fixture.stdin.write(command + '\n')
async function next() {
  const { value, done } = await lines.next()
  if (done) throw Error('Fixture closed')
  return JSON.parse(value)
}
async function status() {
  send('status')
  return next()
}

const trace = []
const typing = []
const report = { scenario, overlay, demo: Boolean(demo), model: canvas ? values.model : null, trace, typing, passed: false }
const vision = visualLocator(values)
let session
let vlmCalls = 0
let interruptedAt
async function locate(input) {
  const first = ++vlmCalls === 1
  const frames = overlay && !abortReason ? (await status()).renderedFrames : 0
  const start = performance.now()
  const event = trace.at(-1)
  const inference = vision(input).finally(() => { event.requestMs = Math.round(performance.now() - start) })
  async function change() {
    if (first && perturb !== 'tiered') {
      await delay(160)
      interruptedAt = performance.now()
      send(perturb)
      if (perturb === 'restore') await delay(440)
    }
  }
  const [point] = await Promise.all([inference, change()])
  if (overlay && !abortReason) event.overlayFramesDuringInference = (await status()).renderedFrames - frames
  if (!demo && !abortReason && !(first && perturb === 'restore')) {
    send('type')
    await delay(120)
  }
  return point
}

function ensure(ok, reason) {
  if (!ok) throw Error(reason)
}

const start = performance.now()
try {
  const { pid, title, state, phrase, foregroundTypist } = await next()
  report.foregroundTypist = foregroundTypist
  if (abortReason) report.trigger = perturb === 'hide' ? 'withdraw' : foregroundTypist ? 'focus' : 'NotifyWinEvent'
  session = openNativeWindow({ pid, title, platform: 'win32', overlay, trace, locate })
  async function observe() {
    const result = await session.read()
    ensure(result.hasA11y === !canvas, 'Unexpected UIA tree')
    return canvas ? JSON.parse(readFileSync(convert('-u', state))) : result
  }
  const before = await observe()
  if (demo) {
    console.log('Type in CU Typist. Activating the CU target cancels the action.')
    await delay(2500)
  }
  let expected = ''
  for (const step of steps) {
    if (!canvas && !demo) {
      send('type')
      await delay(120)
    }
    try {
      await session.perform(step)
      ensure(!abortReason, 'Expected interruption')
    } catch (error) {
      if (!abortReason || error.message !== abortReason || !interruptedAt) throw error
      report.interrupted = error.message
      report.abortMs = Math.round(performance.now() - interruptedAt)
      ensure(!trace.some(e => e.decision === 'dispatched'), 'Dispatch after interruption')
      break
    }
    if (demo) await delay(1550)
    else {
      const during = await status()
      ensure(during.editFocused && during.typed.length > expected.length &&
        during.typed.length < expected.length + phrase.length, 'Typist input did not overlap dispatch')
      expected += phrase
      typing.push({ op: step.op, charsAtDispatchReturn: during.typed.length, expected: expected.length })
      for (let i = 0; i < 30 && (await status()).typed.length < expected.length; i++) await delay(60)
      ensure((await status()).typed === expected, 'Typist text changed')
    }
  }
  if (!abortReason) {
    const { fields, text } = await observe()
    report.observation = { intent: plan.intent, before: before.text, after: text, fields }
    report.verdicts = await Promise.all(checks.map(check => evaluate(check, report.observation)))
    ensure(report.verdicts.every(v => v.status === 'PASS'), 'Oracle failed')
    const sent = trace.filter(e => e.decision === 'dispatched')
    ensure(sent.length === steps.length && sent.every(e => canvas
      ? e.track === 'win32_pixel' && (demo || e.pointerUnchanged) && e.delivery === 'confirmed_visual'
      : e.track === 'uia' && e.observed === 0), 'Unexpected delivery')
    ensure(canvas ? trace.filter(e => e.decision === 'fallback').length === steps.length : !vlmCalls, 'Unexpected route')
    if (perturb === 'restore') ensure(trace.some(e => e.decision === 'stale' &&
      e.revision >= e.frame.revision + 2), 'Missed A → B → A')
  }
  if (overlay) await delay(1100)
  report.monitor = await status()
  const m = report.monitor
  if (!demo) {
    ensure(m.pointerChanges === 0, 'Global pointer changed')
    if (!abortReason || report.trigger === 'NotifyWinEvent') ensure(m.foregroundChanges === 0 && m.editFocused, 'Lost focus')
    if (!abortReason) ensure(!m.foreignActivations && !m.targetForegroundEvent, 'Transient foreground change')
  }
  if (overlay) {
    ensure(m.overlaySamples > 0 && m.renderedFrames > 10 && m.overlayStyles && !m.overlayForeground && m.overlayCoversTarget, 'Overlay verification failed')
    if (canvas && !abortReason && perturb === 'tiered') ensure(trace.filter(e => e.tier === 2).every(e =>
      e.overlayFramesDuringInference > 0 && e.maxNoiseMad === 0 && e.decision === 'dispatched'), 'Overlay contaminated capture')
  }
  report.passed = true
} catch (error) {
  report.error = error.message
  report.monitor ??= await status().catch(() => null)
  console.error(error)
  process.exitCode = 1
} finally {
  await session?.close()
  fixture.stdin.end('close\n')
  await closed
  report.summary = {
    elapsedMs: Math.round(performance.now() - start), vlmCalls,
    observedFrames: trace.reduce((n, e) => n + (e.observed || 0), 0),
    staleRetries: trace.filter(e => e.decision === 'stale').length,
    inputTokens: trace.reduce((n, e) => n + (e.point?.input_tokens || 0), 0),
  }
  const path = new URL('../../results/cu/' + scenario.replace(/^win-/, 'win32-') + (overlay ? '-overlay' : '') + '.json', import.meta.url)
  if (!demo) writeFileSync(process.env.PICIDAE_WINDOWS_REPORT || path, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
}
