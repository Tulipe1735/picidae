// macOS 双窗口回放。焦点切换和输入负载均由测试进程自己发起。
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { inspectForeground, observeLoss, requireTypist, verifyLossCancellation } from './macos/foreground.mjs'
import { classifyInterference } from './macos/interference.mjs'
import { parseOptions } from './macos/options.mjs'
import { typeUntilTakeover, interruptStartup, startupProof } from './macos/preemption.mjs'
import { typeDuringActions } from './macos/typing.mjs'
import { fileURLToPath } from 'node:url'
import { findRustNativeBinary, openNativeWindow } from '../../src/native.ts'
import { evaluate } from '../../src/oracle.ts'
import { runDiscovery, scoreDiscovery } from './macos/discovery.mjs'
import { makeLocator, visualEvidence, assessRejection } from './macos/vision.mjs'
import { assessTrial } from './macos/evidence.mjs'

if (process.platform !== 'darwin') throw Error('The AX trials require macOS')
const {
  values,
  framework,
  electron,
  electronAX,
  probe,
  control,
  takeover,
  discovery,
  visualTrial,
  phase,
  routing,
  locator,
  delayMs,
  fault,
  negative,
  human,
  composition,
  sustained,
  stress,
  axMode,
  trigger,
} = parseOptions(process.argv.slice(2))
const bin = findRustNativeBinary('macos')
if (!bin) throw Error('Build picidae-native first')
const caps = JSON.parse(execFileSync(bin, ['capabilities'], { encoding: 'utf8' }))
const root = fileURLToPath(new URL('../..', import.meta.url))
const runs = join(root, 'runs')
mkdirSync(runs, { recursive: true })
const electronBin =
  values.electron || process.env.ELECTRON || join(runs, 'electron-macos/Electron.app/Contents/MacOS/Electron')
if (electron && !existsSync(electronBin))
  throw Error('Run bash evals/cu/macos/setup-electron.sh or specify --electron PATH')
const out = values.out ? resolve(values.out) : mkdtempSync(join(runs, framework + '-'))
if (values.out) mkdirSync(out, { mode: 0o700 })
const exe = process.env.PICIDAE_FROZEN_FIXTURE || join(out, 'Fixture')
const log = join(out, 'actions.jsonl')
const streamLog = join(out, 'stream.jsonl')
const plan = JSON.parse(readFileSync(new URL('./plan.json', import.meta.url), 'utf8'))
const { steps, checks } = plan.cases[0]
const typingTakeover = values.typing === 'takeover'
const startup = fault === 'stream-start'
const startMarker = join(out, 'start.ns')
let stopInput
const burst = values.typing === 'burst'
const quietControl = control && !sustained
const expected =
  takeover || visualTrial || discovery || probe || quietControl
    ? ''
    : composition
      ? 'abcd你efgh'
      : values.typing === 'ime'
        ? '你好世界今天一起测试输入法保持完整'
        : human
          ? 'picidae 1234 sample 5678'
          : 'abcdefgh12345678ijklmnop23456789qrstuvwx34567890'.repeat(burst ? 30 : stress || sustained ? 10 : 1)
const trace = []
const report = {
  framework,
  axMode,
  electronAX,
  scenario: values.scenario,
  trigger,
  typingEvidenceVersion: values.scenario === 'm5' ? 2 : undefined,
  typing: typingTakeover
    ? 'takeover'
    : takeover || visualTrial || discovery || probe || quietControl
      ? 'none'
      : values.typing,
  returnMs: Number(values['return-ms'] ?? 0),
  routing,
  locator,
  phase,
  fault,
  delayMs: locator === 'mock' ? delayMs : undefined,
  calls: [],
  version: {
    node: process.version,
    git: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    workerSha256: createHash('sha256').update(readFileSync(bin)).digest('hex'),
    planSha256: createHash('sha256')
      .update(readFileSync(new URL('./plan.json', import.meta.url)))
      .digest('hex'),
    swift: execFileSync('xcrun', ['swiftc', '--version'], { encoding: 'utf8' }).split('\n')[0],
    osBuild: execFileSync('sw_vers', ['-buildVersion'], { encoding: 'utf8' }).trim(),
  },
  backend: 'macos',
  host: { appleTerminal: process.env.TERM_PROGRAM === 'Apple_Terminal', tty: !!process.stdin.isTTY },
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

// 用宿主前后两次采样夹住 Electron 状态响应。休眠导致偏移变化则放弃试次。
function clockPair() {
  const [before, raw, after] = execFileSync(exe, ['--clock'], { encoding: 'utf8' }).trim().split(' ').map(BigInt)
  check(after >= before && after - before < 1_000_000n, 'Clock calibration jitter')
  return { uptime: (before + after) / 2n, raw }
}

function calibrateNode() {
  const left = clockPair()
  const stamp = process.hrtime.bigint()
  const right = clockPair()
  const source = ['uptime', 'raw'].find(k => left[k] <= stamp && stamp <= right[k])
  check(source, 'Unsupported Node clock')
  const offset = left[source] - left.uptime
  const drift = right[source] - right.uptime - offset
  check(drift > -1000000n && drift < 1000000n, 'Node clock changed during sampling')
  return { source, offsetNs: String(offset) }
}

async function launch(role) {
  const useElectron = role === 'electron'
  const args = useElectron
    ? [join(root, 'evals/cu/macos/electron/main.cjs'), '--profile=' + join(out, 'profile')]
    : ['--role', role]
  if (useElectron && discovery) args.push('--catalog')
  if (useElectron && electronAX === 'app') args.push('--enable-ax')
  if (role === 'typist' && human) args.push('--phrase', expected)
  let offset = 0n
  const env = { ...process.env, PICIDAE_FIXTURE_VARIANT: trigger === 'minimize' ? trigger : fault }
  delete env.CU_API_KEY
  const foreground = role === 'typist'
  if (foreground) env.PICIDAE_TARGET_PID = String(target.pid)
  const child = spawn(useElectron ? electronBin : exe, args, {
    env,
    stdio: ['pipe', 'pipe', 'inherit', foreground ? 'pipe' : 'ignore'],
  })
  if (foreground) {
    const broken = () => {
      if (watchInput) cancelInput(Error('Typist focus channel unavailable'))
    }
    const events = createInterface({ input: child.stdio[3] })
    events.on('error', broken).on('close', broken)
    events.on('line', line => {
      try {
        const event = JSON.parse(line)
        if (event.owner === 'other' && event.systemSurface === 'com.apple.UserNotificationCenter') {
          report.notificationProxyNs ??= event.atNs
          cancelInput(Error('System notification interrupted trial'), event)
        }
        if (watchInput && observeLoss(event)) cancelInput(Error('Typist lost foreground during measurement'), event)
      } catch {
        if (watchInput) cancelInput(Error('Invalid Typist event'))
      }
    })
  }
  let startupError
  child.once('error', error => {
    startupError = error
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const closed = new Promise(resolve => child.once('close', resolve))
  fixtures.push({ child, closed })
  child.stdin.on('error', () => {})
  async function request(command, params = {}) {
    if (command) child.stdin.write(JSON.stringify({ command, ...params }) + '\n')
    const timer = setTimeout(() => child.kill('SIGKILL'), command ? 5000 : 15000)
    try {
      const { value, done } = await lines.next()
      if (startupError) throw startupError
      check(!done, role + ' fixture closed')
      const row = JSON.parse(value, (key, v) =>
        useElectron && (key === 'atNs' || key === 'closedAt') && v !== null ? (BigInt(v) - offset).toString() : v,
      )
      check(!row.error, row.error)
      check(row.role === role && row.pid === child.pid, 'Unexpected fixture identity')
      return row
    } finally {
      clearTimeout(timer)
    }
  }
  check((await request()).ready, 'Fixture did not start')
  const status = () => request('status')
  async function calibrate() {
    const first = clockPair()
    const { atNs } = await status()
    const second = clockPair()
    const stamp = BigInt(atNs) + offset
    const within = key => stamp >= first[key] && stamp <= second[key]
    const delta = first.raw - first.uptime
    const drift = second.raw - second.uptime - delta
    check(drift > -1_000_000n && drift < 1_000_000n, 'Clock changed during sampling')
    const next = within('uptime') ? 0n : within('raw') ? delta : null
    check(
      next !== null && (report.clock === undefined || (next - offset < 1_000_000n && offset - next < 1_000_000n)),
      'Electron clock changed or unsupported',
    )
    if (report.clock === undefined) {
      offset = next
      report.clock = { source: offset === 0n ? 'uptime' : 'monotonic_raw', offsetNs: String(offset) }
    }
  }
  if (useElectron) await calibrate()
  return { pid: child.pid, request, status, calibrate }
}

async function waitFor(read, ok, message, ms = 3500, pollMs = 25) {
  const end = performance.now() + ms
  do {
    const state = await read()
    if (ok(state)) return state
    await delay(pollMs)
  } while (performance.now() < end)
  throw Error(message)
}

let session, target, typist
let watchInput = false
let invalidInput
function cancelInput(error, event) {
  if (invalidInput) return
  invalidInput = error
  report.inputStop = { reason: error.message, event }
  session?.cancel(error)
}
const snapshot = async () => ({ target: await target.status(), typist: await typist.status() })
try {
  if (!caps.platforms.includes('macos') || !caps.semantic || !caps.accessibility) {
    report.permissionDenied = !caps.accessibility
    throw Error('The native worker needs macOS Accessibility permission')
  }
  if (routing === 'vision' && !caps.vision) {
    report.permissionDenied = !!caps.screenCaptureKit && !caps.screenCapture
    throw Error('Vision requires macOS 14.2 and screen recording permission')
  }
  const fixture = join(root, 'evals/cu/macos/Fixture.swift')
  const sources = [fixture]
  if (!process.env.PICIDAE_FROZEN_FIXTURE && (discovery || probe)) {
    const main = join(out, 'main.swift')
    writeFileSync(main, readFileSync(fixture))
    sources.splice(
      0,
      1,
      '-D',
      probe ? 'EVENT_LAB' : 'CATALOG',
      main,
      join(root, probe ? 'evals/cu/macos/EventLab.swift' : 'evals/cu/macos/Catalog.swift'),
    )
  }
  if (!process.env.PICIDAE_FROZEN_FIXTURE)
    execFileSync('xcrun', ['swiftc', '-swift-version', '6', ...sources, '-o', exe], {
      stdio: 'inherit',
    })
  report.version.fixtureSha256 = createHash('sha256').update(readFileSync(exe)).digest('hex')
  execFileSync(exe, ['--wait-for-idle'], { stdio: 'inherit' })
  target = await launch(framework === 'appkit' ? 'target' : framework)
  report.initialB = await waitFor(
    target.status,
    r => r.active && r.keyWindow === 'Picidae B' && r.B.firstResponder,
    'B did not become the key document',
  )
  typist = await launch('typist')
  const acquired = await waitFor(
    typist.status,
    r => r.active && (human || r.firstResponder) && r.keyWindow === 'Picidae Typist',
    'Typist did not become the foreground editor',
  )
  report.acquired = acquired.atNs
  watchInput = values.scenario === 'm5' && !human
  await waitFor(target.status, r => !r.active, 'Target remained active')
  // 等初次切到后台的窗口动画结束。此等待在冷读计时及正式输入前。
  await delay(160)
  // AX 启用可能触发应用刷新，基线须覆盖启用和后续两步。
  const beforeSetup = await snapshot()
  report.beforeSetupNs = beforeSetup.typist.atNs
  check(
    beforeSetup.typist.active &&
      beforeSetup.typist.focusLosses === acquired.focusLosses &&
      beforeSetup.typist.editorFocusLosses === acquired.editorFocusLosses &&
      !beforeSetup.target.active,
    'Changed focus before AX setup',
  )
  if (invalidInput) throw invalidInput
  check(
    beforeSetup.typist.text === '' &&
      !beforeSetup.typist.composing &&
      beforeSetup.target.A.text === '' &&
      beforeSetup.target.B.text === '',
    'Non-empty initial editor',
  )
  async function intervene(kind) {
    if (kind === 'loss') {
      await typist.request('switchTestWindow')
      return
    }
    if (typingTakeover) await stopInput()
    const origin = await typist.status()
    requireTypist(origin, report.acquired)
    if (kind === 'slow') {
      report.triggerNs = origin.atNs
      await target.request('armSlow', { typist: typist.pid })
      return
    }
    if (['restore', 'move', 'resize', 'rebuild', 'occlude'].includes(kind)) {
      report.disturbance = await target.request(kind)
      if (kind === 'restore' || kind === 'resize') {
        await delay(260)
        report.restored = await target.request('normal')
      }
      return
    }
    report.triggerNs = origin.atNs
    if (typingTakeover) watchInput = false
    await target.request(trigger, { typist: typist.pid })
    if (trigger === 'focus' || trigger === 'focusB') {
      const title = trigger === 'focusB' ? 'Picidae B' : 'Picidae A'
      await waitFor(target.status, r => r.active && r.keyWindow === title, 'Target did not take focus')
      if (report.returnMs) await delay(report.returnMs)
      await typist.request('focus')
      await waitFor(typist.status, r => r.active && r.firstResponder, 'Typist did not regain focus')
    } else if (trigger === 'hide' || trigger === 'minimize') {
      report.invalidatedAt = (
        await waitFor(target.status, s => (trigger === 'hide' ? s.hidden : s.minimized), 'No independent invalidation')
      ).atNs
    }
    if (!control) await waitFor(() => session.signal.aborted, Boolean, 'No interruption from AX observer')
  }
  if (control) {
    // 保留相同的窗口、切换和观测周期，完全不启动原生 worker 或定位器。
    report.baseline = beforeSetup
    if (sustained) {
      await typeDuringActions({ typist, expected, check, waitFor, cancel: cancelInput, sustained, control })
    } else {
      await delay(2500)
      if (trigger) await intervene('control')
      else await delay(1200)
    }
  } else if (probe) {
    report.baseline = beforeSetup
    check(
      !beforeSetup.target.active && beforeSetup.typist.active && beforeSetup.typist.firstResponder,
      'Unexpected foreground',
    )
    report.probe = (
      await target.request('eventProbe', {
        device: values['event-probe'],
        inspectSymbols: !!values['inspect-skylight'],
      })
    ).probe
    await delay(450)
  } else await runNative()
  async function runNative() {
    if (locator) report.locatorClock = calibrateNode()
    const locate = startup
      ? async () => {
          throw Error('Missed startup interval')
        }
      : makeLocator(report, values, intervene)
    // 定位器已在内存创建请求头，不将认证传给 worker。
    delete process.env.CU_API_KEY
    const opts = { axMode, pid: target.pid, title: 'Picidae A', platform: 'macos', routing, trace, locate }
    // 只给这一轮新启动的 Rust 子进程传入独立日志路径。
    const coldStart = performance.now()
    const priorMarker = process.env.PICIDAE_STREAM_START_MARKER
    const priorStream = process.env.PICIDAE_STREAM_AUDIT
    const prior = process.env.PICIDAE_AX_AUDIT
    try {
      process.env.PICIDAE_AX_AUDIT = log
      process.env.PICIDAE_STREAM_AUDIT = streamLog
      if (startup) process.env.PICIDAE_STREAM_START_MARKER = startMarker
      else delete process.env.PICIDAE_STREAM_START_MARKER
      if (invalidInput) throw invalidInput
      session = openNativeWindow(opts)
    } finally {
      if (priorMarker === undefined) delete process.env.PICIDAE_STREAM_START_MARKER
      else process.env.PICIDAE_STREAM_START_MARKER = priorMarker
      if (priorStream === undefined) delete process.env.PICIDAE_STREAM_AUDIT
      else process.env.PICIDAE_STREAM_AUDIT = priorStream
      if (prior === undefined) delete process.env.PICIDAE_AX_AUDIT
      else process.env.PICIDAE_AX_AUDIT = prior
    }
    await typist.request('watchWorker', { worker: session.workerPid })
    if (fault === 'setup-loss') {
      // 在 Electron 尚未提交业务动作的初始化阶段验证取消，保留增强模式的启动审计。
      report.setupBaseline = beforeSetup.target
      await delay(250)
      await typist.request('switchTestWindow')
      await waitFor(() => session.signal.aborted, Boolean, 'Setup cancellation was not observed')
      throw invalidInput ?? Error('Missing focus-channel interruption')
    }
    if (discovery) {
      report.baseline = beforeSetup
      await runDiscovery(report, session, target, coldStart)
    } else await runWorkflow()
  }
  async function runWorkflow() {
    const before = await waitFor(
      async () => (report.before = await session.read()),
      state => state.hasA11y && state.fields.Title === '' && state.text.includes('Waiting'),
      'Missing initial AX state',
    )
    const setup = await snapshot()
    report.setupFocus = {
      windowLosses: setup.typist.focusLosses - beforeSetup.typist.focusLosses,
      editorLosses: setup.typist.editorFocusLosses - beforeSetup.typist.editorFocusLosses,
      targetEvents: setup.target.focusEvents.length - beforeSetup.target.focusEvents.length,
    }
    check(
      Object.values(report.setupFocus).every(n => n === 0),
      'Changed focus during AX setup',
    )
    if (human) {
      await typist.request('enableStart')
      console.log('Click Start in Picidae Typist and wait for the typing prompt. No Return needed.')
      await waitFor(
        typist.status,
        r => r.started && r.active && r.firstResponder,
        'Waiting for manual start timed out',
        180000,
      )
    }
    report.baseline = await snapshot()
    watchInput = values.scenario === 'm5'
    if (invalidInput) throw invalidInput
    check(
      !report.baseline.target.active && report.baseline.typist.active && report.baseline.typist.firstResponder,
      'Unexpected foreground',
    )
    if (!human) {
      check(
        report.baseline.typist.focusLosses === setup.typist.focusLosses &&
          report.baseline.typist.editorFocusLosses === setup.typist.editorFocusLosses &&
          report.baseline.target.focusEvents.length === setup.target.focusEvents.length,
        'Changed focus before trial',
      )
    }
    check(
      report.baseline.typist.text === '' &&
        !report.baseline.typist.composing &&
        report.baseline.target.A.text === '' &&
        report.baseline.target.B.text === '' &&
        !report.baseline.target.B.changes.length,
      'Unexpected input before trial',
    )
    if (human) await typist.request('readyForTyping')
    if (startup) {
      await interruptStartup(session, steps[0], startMarker, report)
      return
    }
    const observeFill = () =>
      waitFor(
        target.status,
        r => r.A.text === 'Sample' && r.B.text === '' && r.A.previews === 0,
        'Incorrect independent fill before preview',
      )
    if (visualTrial) {
      const click = ['qualified', 'alias', 'labelled'].includes(fault)
        ? { ...steps[1], target: 'Preview #preview' }
        : steps[1]
      if (negative) {
        try {
          const probe =
            fault === 'canvas' ? { op: 'click', target: 'Painted' } : fault === 'ambiguous' ? steps[1] : steps[0]
          await session.perform(probe)
        } catch (error) {
          report.rejection = error.message
        }
      } else {
        await session.perform(steps[0])
        await observeFill()
        await session.perform(click)
      }
    } else if (takeover) {
      if (typingTakeover) {
        watchInput = true
        stopInput = typeUntilTakeover(typist, report, cancelInput)
        await waitFor(
          () => report.issuedCount,
          n => n >= 4,
          'No input before takeover',
        )
      }
      await session.perform(steps[0])
      await observeFill()
      if (phase === 'between') await intervene(phase)
      try {
        await session.perform(steps[1])
      } catch (e) {
        report.interrupted = e.message
        if (phase === 'slow') {
          await waitFor(target.status, s => s.active && s.slowQuery?.length === 2, 'Missing slow AX query')
          await typist.request('focus')
          await waitFor(typist.status, r => r.active && r.firstResponder, 'Typist did not regain focus')
        }
      }
    } else {
      if (composition) {
        for (const text of 'abcd') await typist.request('type', { text })
        check((await typist.request('mark')).composing, 'Marked text not started')
        await session.perform(steps[0])
        await observeFill()
        await session.perform(steps[1])
        check(!(await typist.request('commitText')).composing, 'Marked text not committed')
        for (const text of 'efgh') await typist.request('type', { text })
      } else
        await typeDuringActions({
          human,
          burst,
          accelerate: () => report.calls.some(c => c.op === 'click' && c.returnedModel),
          stress,
          sustained,
          typist,
          session,
          expected,
          steps,
          observeFill,
          cancel: cancelInput,
          check,
          waitFor,
        })
    }
    if (!takeover && !negative) {
      const after = await waitFor(
        () => session.read(),
        r => r.text !== before.text,
        'No updated AX text after preview',
      )
      report.observation = { intent: plan.intent, before: before.text, after: after.text, fields: after.fields }
      report.verdicts = await Promise.all(checks.map(c => evaluate(c, report.observation)))
    }
  }
  // 把停流和进程退出纳入独立前台观察区间，防止漏记收尾时出现的通知。
  if (locator) await session?.close()
  if (stopInput) await stopInput()
  report.settleMs = takeover || locator ? 1000 : 250
  await delay(report.settleMs)
  report.final = await snapshot()
  watchInput = false
  if (invalidInput) throw invalidInput
  if (report.invalidatedAt) report.final.target.invalidatedAt = report.invalidatedAt
  if (electron) await target.calibrate()
  if (report.locatorClock) {
    const end = calibrateNode()
    const drift = BigInt(end.offsetNs) - BigInt(report.locatorClock.offsetNs)
    check(end.source === report.locatorClock.source && drift > -1000000n && drift < 1000000n, 'Node clock drift')
  }
} catch (error) {
  if (stopInput) await stopInput().catch(() => {})
  report.error = (invalidInput ?? error).message
  if (target && typist) {
    // 失败也等待迟到的应用回调并保留终态，避免把焦点瞬间切回误判成正常。
    watchInput = false
    if (locator) await session?.close().catch(() => {})
    await delay(locator ? 1000 : 250)
    report.final = await snapshot().catch(() => null)
  }
} finally {
  await session?.close().catch(() => {})
  if (session) {
    report.workerExit = session.workerExit?.()
    if (report.workerExit?.code === 2) report.error ??= 'Incomplete SCStream shutdown'
    if (report.workerExit?.atNs) {
      if (report.locatorClock)
        report.workerExit.atNs = String(BigInt(report.workerExit.atNs) - BigInt(report.locatorClock.offsetNs))
      else delete report.workerExit.atNs
    }
    if (report.workerExit?.signal || report.workerExit?.code !== 0) report.error ??= 'Unclean worker exit'
  }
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
    report.auditComplete = existsSync(log)
    if (report.auditComplete)
      report.audit = readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line))
  } catch {
    report.auditComplete = false
    report.error ??= 'Incomplete AX audit file'
  }
  if (caps.captureBackend === 'SCStream' && !control && !probe) {
    try {
      report.stream = existsSync(streamLog)
        ? readFileSync(streamLog, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(line => JSON.parse(line))
        : []
      const starts = report.stream.filter(row => row.event === 'start')
      const stops = report.stream.filter(row => row.event === 'stop')
      if (
        (report.calls.length > 0 && starts.length === 0) ||
        (report.calls.length === 0 && !locator && starts.length) ||
        starts.length !== stops.length ||
        starts.some(
          (s, i) =>
            s.code !== 0 ||
            s.windowId !== report.initialB?.A.windowId ||
            stops[i].windowId !== s.windowId ||
            stops[i].stopCode !== 0 ||
            stops[i].error !== 0,
        )
      )
        report.error ??= 'Invalid SCStream lifecycle'
    } catch {
      report.error ??= 'Missing or invalid stream evidence'
    }
  }
  if (!report.auditComplete && !probe && !control) report.error ??= 'Missing dispatch audit'
  if (control) {
    const f = report.final
    const b = report.baseline
    const losses = b && f ? f.typist.focusLosses - b.typist.focusLosses : null
    const expectedLosses = trigger ? 1 : 0
    const events = f && b ? f.target.focusEvents.slice(b.target.focusEvents.length) : []
    const stable = !!(
      f &&
      b &&
      f.typist.active &&
      f.typist.firstResponder &&
      f.typist.text === expected &&
      !f.typist.composing &&
      f.typist.editorFocusLosses === b.typist.editorFocusLosses &&
      !f.target.active &&
      !f.target.A.changes.length &&
      !f.target.B.changes.length &&
      losses === expectedLosses &&
      events.length === 2 * expectedLosses &&
      (!trigger ||
        (events[0].event === 'gain' &&
          events[1].event === 'loss' &&
          events.every(e => e.window === (trigger === 'focusB' ? 'Picidae B' : 'Picidae A'))))
    )
    report.metrics = { focusLosses: losses, passed: stable }
    report.passed = stable && !report.error
  } else if (probe) {
    const f = report.final
    const b = report.baseline
    const key = values['event-probe'] === 'key'
    const attempts = report.probe?.posted.length ?? 0
    const received = doc => (key ? doc?.text === 'x' : doc?.previews === 1)
    report.metrics = {
      attempts,
      targetReceived: received(f?.target.A),
      siblingReceived: received(f?.target.B),
      siblingEdits: f?.target.B.changes.length,
      windowLosses: f && b ? f.typist.focusLosses - b.typist.focusLosses : null,
      editorLosses: f && b ? f.typist.editorFocusLosses - b.typist.editorFocusLosses : null,
    }
    report.passed = !!(
      !report.error &&
      attempts === 2 &&
      b &&
      f &&
      received(f.target.A) &&
      !f.target.B.changes.length &&
      f.typist.active &&
      f.typist.firstResponder &&
      !f.typist.text &&
      !report.metrics.windowLosses &&
      !report.metrics.editorLosses &&
      f.target.focusEvents.length === b.target.focusEvents.length
    )
  } else if (discovery) {
    report.metrics = scoreDiscovery(report)
    report.passed = !report.error && report.metrics.passed
  } else if (startup) {
    report.metrics = startupProof(report)
    report.passed = !report.error && report.metrics.passed
  } else if (report.final && report.baseline) {
    report.metrics = negative ? assessRejection(report) : assessTrial({ ...report, takeover })
    if (locator) visualEvidence(report, report.metrics)
    report.passed =
      !report.error &&
      report.metrics.passed &&
      (negative || takeover || report.verdicts?.every(v => v.status === 'PASS') === true)
  }
  if (human) {
    delete report.before
    delete report.observation
    report.verdicts = report.verdicts?.map(({ kind, status }) => ({ kind, status }))
  }
  report.foreground = inspectForeground(report)
  if (fault === 'loss' || fault === 'setup-loss') {
    report.cancellation = verifyLossCancellation(report)
    // 负对照有意中断输入，禁止把取消成功计为 M5 通过。
    report.passed = false
  }
  if (!report.foreground.verified) {
    report.passed = false
    if (report.metrics) {
      report.metrics.passed = false
      ;(report.metrics.failures ??= []).push(report.foreground.reason)
    }
  }
  report.interference = classifyInterference(report)
  if (!report.interference.strictPassed) report.passed = false
  // 不把真人可能误输的私人文字写到试验归档。
  for (const t of [report.initialB, report.baseline?.target, report.final?.target]) {
    for (const doc of [t?.A, t?.B]) {
      if (!doc) continue
      if (!['', 'Sample'].includes(doc.text)) doc.text = '[redacted]'
      if (!['Waiting', 'Ready Sample', 'Ready '].includes(doc.status)) doc.status = '[redacted]'
    }
  }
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
      framework,
      electronAX,
      scenario: report.scenario,
      trigger,
      passed: report.passed,
      error: report.error,
      metrics: discovery
        ? {
            clean: report.metrics.clean,
            paired: report.metrics.paired,
            rebuilt: report.metrics.rebuilt,
            tasks: report.metrics.tasks.filter(t => !t.ok).map(t => t.target),
            error: report.trees?.cold?.error,
          }
        : report.metrics,
    }),
  )
  if (!report.passed) process.exitCode = 1
}
