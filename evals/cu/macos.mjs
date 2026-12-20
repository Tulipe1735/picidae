// AppKit 双窗口回放。焦点切换和输入负载均由测试进程自己发起。
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { findRustNativeBinary, openNativeWindow } from '../../src/native.ts'
import { evaluate } from '../../src/oracle.ts'
import { assessTrial } from './macos/evidence.mjs'

const { values } = parseArgs({
  options: {
    scenario: { type: 'string', default: 'm5' },
    typing: { type: 'string', default: 'local' },
    trigger: { type: 'string' },
    out: { type: 'string' },
  },
})
if (process.platform !== 'darwin') throw Error('AppKit requires macOS')
const takeover = values.scenario === 'm4'
const human = values.typing === 'human'
const trigger = takeover ? (values.trigger ?? 'focus') : undefined
if (
  !['m4', 'm5'].includes(values.scenario) ||
  !['local', 'human'].includes(values.typing) ||
  (takeover && human) ||
  (takeover ? !['focus', 'focusB', 'closeA'].includes(trigger) : values.trigger !== undefined)
) {
  throw Error('Use --scenario m4 [--trigger focus|focusB|closeA] or --scenario m5 [--typing local|human]')
}
const bin = findRustNativeBinary('macos')
if (!bin) throw Error('Build picidae-native first')
const caps = JSON.parse(execFileSync(bin, ['capabilities'], { encoding: 'utf8' }))
if (!caps.platforms.includes('macos') || !caps.semantic || !caps.accessibility) {
  throw Error('The native worker needs macOS Accessibility permission')
}
const root = fileURLToPath(new URL('../..', import.meta.url))
const runs = join(root, 'runs')
mkdirSync(runs, { recursive: true })
const out = values.out ? resolve(values.out) : mkdtempSync(join(runs, 'appkit-'))
if (values.out) mkdirSync(out, { mode: 0o700 })
const exe = join(out, 'Fixture')
const log = join(out, 'actions.jsonl')
const plan = JSON.parse(readFileSync(new URL('./plan.json', import.meta.url), 'utf8'))
const { steps, checks } = plan.cases[0]
const expected = takeover ? '' : human ? 'picidae 1234 sample 5678' : 'abcdefgh12345678ijklmnop23456789qrstuvwx34567890'
const trace = []
const report = {
  scenario: values.scenario,
  trigger,
  typing: takeover ? 'none' : values.typing,
  backend: 'macos',
  caps,
  arch: process.arch,
  os: execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim(),
  expected,
  trace,
  passed: false,
}
const fixtures = []
const check = (ok, reason) => {
  if (!ok) throw Error(reason)
}

async function launch(role) {
  const args = ['--role', role]
  if (role === 'typist' && human) args.push('--phrase', expected)
  const child = spawn(exe, args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const closed = new Promise(resolve => child.once('close', resolve))
  fixtures.push({ child, closed })
  child.stdin.on('error', () => {})
  async function request(command, params = {}) {
    if (command) child.stdin.write(JSON.stringify({ command, ...params }) + '\n')
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    try {
      const { value, done } = await lines.next()
      check(!done, role + ' fixture closed')
      const row = JSON.parse(value)
      check(!row.error, row.error)
      check(row.role === role && row.pid === child.pid, 'Unexpected fixture identity')
      return row
    } finally {
      clearTimeout(timer)
    }
  }
  check((await request()).ready, 'Fixture did not start')
  return { pid: child.pid, request, status: () => request('status') }
}

async function waitFor(read, ok, message, ms = 3500) {
  const end = performance.now() + ms
  do {
    const state = await read()
    if (ok(state)) return state
    await delay(25)
  } while (performance.now() < end)
  throw Error(message)
}

let session, target, typist
const snapshot = async () => ({ target: await target.status(), typist: await typist.status() })
try {
  execFileSync('xcrun', ['swiftc', '-swift-version', '6', join(root, 'evals/cu/macos/Fixture.swift'), '-o', exe], {
    stdio: 'inherit',
  })
  target = await launch('target')
  report.initialB = await waitFor(
    target.status,
    r => r.active && r.keyWindow === 'Picidae B' && r.B.firstResponder,
    'B did not become the key document',
  )
  typist = await launch('typist')
  await waitFor(
    typist.status,
    r => r.active && (human || r.firstResponder) && r.keyWindow === 'Picidae Typist',
    'Typist did not become the foreground editor',
  )
  await waitFor(target.status, r => !r.active, 'Target remained active')
  const opts = { pid: target.pid, title: 'Picidae A', platform: 'macos', routing: 'semantic', trace }
  // 只给这一轮新启动的 Rust 子进程传入独立日志路径。
  const prior = process.env.PICIDAE_AX_AUDIT
  try {
    process.env.PICIDAE_AX_AUDIT = log
    session = openNativeWindow(opts)
  } finally {
    if (prior === undefined) delete process.env.PICIDAE_AX_AUDIT
    else process.env.PICIDAE_AX_AUDIT = prior
  }
  const before = await session.read()
  report.before = before
  check(before.hasA11y && before.fields.Title === '' && before.text.includes('Waiting'), 'Missing initial AX state')
  if (human) {
    console.log('Click Start in Picidae Typist and type the displayed phrase. No Return needed.')
    await waitFor(
      typist.status,
      r => r.started && r.active && r.firstResponder,
      'Waiting for manual start timed out',
      180000,
    )
  }
  report.baseline = await snapshot()
  check(!report.baseline.target.active && report.baseline.typist.active, 'Unexpected foreground')
  if (takeover) {
    await session.perform(steps[0])
    const filled = await target.status()
    check(filled.A.text === 'Sample' && filled.B.text === '', 'Incorrect fill before takeover')
    report.triggerNs = filled.atNs
    await target.request(trigger)
    if (trigger !== 'closeA') {
      const title = trigger === 'focusB' ? 'Picidae B' : 'Picidae A'
      await waitFor(target.status, r => r.active && r.keyWindow === title, 'Target did not take focus')
      // 快速切回后旧会话仍不得继续。用真正的第二步验证中断锁存。
      await typist.request('focus')
      await waitFor(typist.status, r => r.active && r.firstResponder, 'Typist did not regain focus')
    }
    await waitFor(() => session.signal.aborted, Boolean, 'No idle interruption from AX observer')
    try {
      await session.perform(steps[1])
    } catch (e) {
      report.interrupted = e.message
    }
  } else {
    // 键入与执行使用独立任务，AXPress 阻塞时打字仍在继续。
    let count = 0
    let typingError
    let stopTyping = false
    const input = (async () => {
      if (human) return
      for (const char of expected) {
        if (stopTyping) break
        const row = await typist.request('type', { text: char })
        count = row.text.length
        await delay(27)
      }
    })().catch(error => {
      typingError = error
    })
    async function until(length) {
      await waitFor(
        async () => {
          if (typingError) throw typingError
          if (!human) return count
          const row = await typist.status()
          if (row.changes.length) check(row.active && row.firstResponder, 'Manual input lost focus')
          // 只使用已落盘到观察时间线的编辑事件，不能用输入法组合中的字符串提前触发。
          return row.composing ? 0 : (row.changes.at(-1)?.length ?? 0)
        },
        n => n >= length,
        'Typing timed out',
        human ? 120000 : 8000,
      )
    }
    try {
      await until(4)
      await session.perform(steps[0])
      await until(Math.floor(expected.length / 2))
      await session.perform(steps[1])
      await until(expected.length)
    } finally {
      stopTyping = true
      await input
    }
    const after = await session.read()
    report.observation = { intent: plan.intent, before: before.text, after: after.text, fields: after.fields }
    report.verdicts = await Promise.all(checks.map(c => evaluate(c, report.observation)))
  }
  await delay(250)
  report.final = await snapshot()
} catch (error) {
  report.error = error.message
  if (target && typist) report.final = await snapshot().catch(() => null)
} finally {
  await session?.close().catch(() => {})
  await Promise.all(
    fixtures.map(async ({ child, closed }) => {
      child.stdin.end()
      const timer = setTimeout(() => child.kill('SIGKILL'), 1500)
      await closed
      clearTimeout(timer)
    }),
  )
  report.audit = []
  try {
    if (existsSync(log))
      report.audit = readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line))
  } catch {
    report.error ??= 'Incomplete AX audit file'
  }
  if (report.final && report.baseline) {
    report.metrics = assessTrial({ ...report, takeover })
    report.passed =
      !report.error && report.metrics.passed && (takeover || report.verdicts?.every(v => v.status === 'PASS') === true)
  }
  // 不把真人可能误输的私人文字写到试验归档。
  for (const s of [report.baseline, report.final]) {
    if (s?.typist) {
      s.typist.chars = s.typist.text.length
      delete s.typist.text
    }
  }
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  console.log(
    JSON.stringify({
      out,
      scenario: report.scenario,
      trigger,
      passed: report.passed,
      error: report.error,
      metrics: report.metrics,
    }),
  )
  if (!report.passed) process.exitCode = 1
}
