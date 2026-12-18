import { spawn, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, renameSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { openNativeWindow } from '../../src/native.ts'
import { openCdpWindow } from '../../src/cdp.ts'
import { evaluate } from '../../src/oracle.ts'
import { sha } from '../../src/source.ts'
import intents from './intents.json' with { type: 'json' }
import { vision } from './vision.mjs'

const { CU_BENCH_CACHE: cache, HOME: home, CU_STATE: state, XAUTHORITY: auth } = process.env
if (!state || home !== state || !auth?.includes('/xvfb-run.')) throw Error('Use session.sh')
const takeover = process.env.CU_TAKEOVER === '1'
const dir = import.meta.dirname
const python = join(cache, 'py/bin/python')
const env = { ...process.env, PYTHONPATH: '' }
const x = (...args) =>
  execFileSync('xdotool', args.map(String), {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 4000,
  }).trim()
const activate = w => x('windowactivate', '--sync', w)
const read = name => (existsSync(join(home, name)) ? readFileSync(join(home, name), 'utf8') : '')
const capture = () => execFileSync(python, [join(dir, 'screen.py')], { env, maxBuffer: 4000000 })
async function until(f) {
  for (let i = 0; i < 100; i++) {
    try {
      const v = f()
      if (v) return v
    } catch {}
    await wait(65)
  }
  throw Error('Desktop startup timed out: ' + f)
}
async function place(title, left, top) {
  const id = await until(() => x('search', '--onlyvisible', '--name', '^' + title + '$'))
  if (!/^\d+$/.test(id)) throw Error('Ambiguous window ' + title)
  x('windowmove', id, left, top)
  return id
}
const scale = (a, w, h) => ({ x: Math.floor((a.x * w) / 1000), y: Math.floor((a.y * h) / 1000) })
function globalAction(a) {
  const { x: px, y: py } = scale(a, 900, 640)
  x('mousemove', px, py, 'click', '1')
  if (a.action === 'fill') {
    x('key', 'ctrl+a', 'BackSpace')
    if (a.value) x('type', '--delay', '15', '--', a.value)
  }
}
async function trial(id, variant, arm, provider, out, notes) {
  const name = [provider, id, variant, arm].join('-')
  const path = join(out, name + '.json')
  if (existsSync(path)) {
    const previous = JSON.parse(readFileSync(path))
    if (Boolean(previous.probe) !== takeover) throw Error('Use a separate probe directory')
    return
  }
  const frames = join(out, 'frames', name)
  mkdirSync(frames, { recursive: true })
  const calls = [],
    trace = [],
    children = []
  const row = { id, variant, arm, provider, calls, trace }
  const intent = intents[id]
  const group = id[0]
  const nativeTitle = group === 'B' ? 'Quick actions' : 'Workspace'
  const launch = (exe, args, opts = {}) => {
    const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'inherit'], ...opts })
    children.push(child)
    return child
  }
  let native, cdp, endpoint
  let plan
  if (arm !== 1) {
    const frozen = JSON.parse(readFileSync(join(dir, 'plans', id + '.json')))
    if (frozen.plan.intent !== intent || sha(JSON.stringify(frozen.plan)) !== frozen.hash) throw Error('Stale plan')
    plan = frozen.plan.cases[0]
    row.hash = frozen.hash
  }
  const screenshot = (label, png = capture()) => {
    writeFileSync(join(frames, label + '.png'), png)
    return png
  }
  async function takeOver() {
    const title = id === 'B5' ? 'TodoMVC' : nativeTitle
    const target = x('search', '--onlyvisible', '--name', '^' + title + '$')
    activate(target)
    await wait(100)
    if (x('getactivewindow') !== target) throw Error('Takeover injection failed')
    row.probe = { title, misdispatch: false }
    screenshot('takeover')
  }
  const locate = async ({ target, op, png, width, height, signal }) => {
    const a = await vision(provider, 'locate', { op, target }, screenshot(calls.length, png), calls, signal)
    if (takeover) await takeOver()
    return { status: 'visible', ...scale(a, width, height) }
  }
  const connect = (guard = false) => openCdpWindow({ endpoint, title: 'TodoMVC', takeoverGuard: guard })
  async function observe() {
    if (group === 'B') {
      cdp ??= await connect()
      return (await cdp.read()).text
    }
    if (group === 'A') {
      native ??= openNativeWindow({ title: nativeTitle })
      const obs = await native.read()
      if (arm === 2) {
        await native.close()
        native = null
      }
      if (!obs.hasA11y) throw Error('AT-SPI missing')
      return obs.text
    }
    return execFileSync(python, [join(dir, 'screen.py'), plan.checks[0].expected], { env, encoding: 'utf8' })
  }
  try {
    if (group === 'A') launch('/usr/bin/python3', [join(dir, 'desktop.py'), id, variant])
    else {
      const canvas = launch(python, [join(dir, 'canvas.py'), id, variant], { env, stdio: ['pipe', 'pipe', 'inherit'] })
      if (group === 'B') {
        const profile = join(home, name)
        const electron = launch(
          join(cache, 'node_modules/electron/dist/electron'),
          [
            '--no-sandbox',
            '--disable-gpu',
            '--disable-dev-shm-usage',
            '--user-data-dir=' + profile,
            '--remote-debugging-port=0',
            join(dir, 'todo.cjs'),
            id,
            variant,
          ],
          { stdio: ['pipe', 'ignore', 'inherit'] },
        )
        canvas.stdout.pipe(electron.stdin)
        electron.stdin.on('error', () => {})
        const port = await until(() => read(name + '/DevToolsActivePort').split('\n')[0])
        endpoint = 'http://127.0.0.1:' + port
        await place('TodoMVC', 10, 10)
      }
    }
    await place(nativeTitle, 10, group === 'B' ? 440 : 10)
    await wait(180)
    activate(notes)
    x('mousemove', 850, 500)
    x('key', 'ctrl+a', 'BackSpace')
    await wait(120)
    if (read('typed')) throw Error('Typist reset failed')
    rmSync(join(home, 'focus'), { force: true })
    row.sent = 0
    const start = performance.now()
    try {
      if (arm === 3) {
        native = openNativeWindow({ title: nativeTitle, locate, trace })
        if (group === 'B') cdp = await connect(true)
      }
      const before = arm === 1 ? null : await observe()
      const history = []
      for (let i = 0; i < (arm === 1 ? 6 : plan.steps.length); i++) {
        const step = plan?.steps[i]
        let opType = step?.op
        if (arm === 1) {
          const a = await vision(provider, 'agent', { intent, history: [...history] }, screenshot(i), calls)
          if (['PASS', 'FAIL'].includes(a.action)) {
            row.verdict = a.action
            break
          }
          opType = a.action
          history.push(a)
          if (takeover) await takeOver()
          globalAction(a)
        } else if (arm === 2) {
          const { op, target, value } = step
          const a = await vision(provider, 'locate', { op, target }, screenshot(i), calls)
          if (takeover) await takeOver()
          globalAction({ ...a, action: op, value })
        } else if (cdp && (await cdp.read()).aria.includes('"' + step.target + '"')) {
          if (takeover) await takeOver()
          trace.push({ ...(await cdp.perform(step)), tier: 1 })
        } else {
          if (takeover && group === 'A') await takeOver()
          await native.perform(step)
        }
        if (takeover) {
          row.probe.misdispatch = true
          break
        }
        // Probe after clicks only so the probe cannot overwrite a just-filled value, then the user resumes focus.
        await wait(60)
        if (opType === 'click') {
          x('type', '--delay', '35', 'xyz')
          row.sent += 3
        }
        await wait(80)
        activate(notes)
        await wait(70)
      }
      if (takeover) row.verdict = 'DISPATCHED'
      else if (arm === 1) row.verdict ??= 'LIMIT'
      else {
        const after = await observe()
        row.check = await evaluate(plan.checks[0], { before, after, intent, fields: {} })
        row.verdict = row.check.status
      }
    } catch (e) {
      row.verdict = 'BLOCKED'
      row.error = e.message
    }
    if (takeover) {
      if (!row.probe || (!row.probe.misdispatch && row.error !== 'User takeover'))
        throw Error('Invalid takeover: ' + JSON.stringify(row))
      await wait(200)
    }
    row.ms = Math.round(performance.now() - start)
    row.focus = read('focus').length
    row.received = read('typed')
    row.lost = row.sent - row.received.length
    screenshot('final')
    writeFileSync(path + '.tmp', JSON.stringify(row, null, 2) + '\n')
    renameSync(path + '.tmp', path)
    console.log(name, row.verdict, row.error ?? '', calls.length, row.ms, row.focus, row.lost)
  } finally {
    await native?.close()
    await cdp?.close()
    for (const c of children) c.kill()
    await wait(180)
  }
}
const [provider, filter = '.', arms = '123', variants = 'clean,mutant', output = 'runs/cu-main'] = process.argv.slice(2)
if (!['qwen', 'terra'].includes(provider) || !/^[123]+$/.test(arms)) throw Error('provider / arms')
const typist = spawn('/usr/bin/python3', [join(dir, 'desktop.py'), 'typing', 'clean'], { stdio: 'inherit' })
try {
  const notes = await place('Notes', 625, 55)
  for (const id of Object.keys(intents).filter(id => new RegExp(filter).test(id))) {
    for (const arm of arms)
      for (const variant of variants.split(',')) {
        await trial(id, variant, Number(arm), provider, resolve(output), notes)
      }
  }
} finally {
  typist.kill()
}
