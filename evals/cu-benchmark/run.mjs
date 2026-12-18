import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { findRustNativeBinary, openNativeWindow } from '../../src/native.ts'
import { openCdpWindow } from '../../src/cdp.ts'
import { evaluate } from '../../src/oracle.ts'
import { sha } from '../../src/source.ts'
import intents from './intents.json' with { type: 'json' }
import { vision } from './vision.mjs'

import { activate, capture, dir, env, fixture, globalAction, place, python, read, scale, startNotes, visionWindow, x } from './desktop.mjs'

const takeover = process.env.CU_TAKEOVER === '1'
// A single prepare obtains exactly the Tier 2 PNG. EOF closes the watcher
// before inference, so neither commit-time validation nor dispatch runs.
function crop(title, { op, target }) {
  const id = x("search", "--onlyvisible", "--name", "^" + title + "$")
  const origin = execFileSync(python, [join(dir, 'screen.py'), '--origin', id], { env, encoding: 'utf8' })
  const [left, top] = origin.trim().split(' ').map(Number)
  const frame = JSON.parse(execFileSync(findRustNativeBinary('x11'), ['worker', '--platform', 'x11', '--title', title], {
    input: JSON.stringify({ command: 'prepare', op, target }) + '\n', timeout: 10000, maxBuffer: 4000000,
  }))
  return { ...frame, left, top, png: Buffer.from(frame.png, 'base64') }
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
  let native, cdp, endpoint
  const windows = new Map()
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
      if (arm !== 3) {
        await native.close()
        native = null
      }
      if (!obs.hasA11y) throw Error('AT-SPI missing')
      return obs.text
    }
    return execFileSync(python, [join(dir, 'screen.py'), plan.checks[0].expected], { env, encoding: 'utf8' })
  }
  try {
    endpoint = await fixture({ id, variant, name, notes, children })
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
        let interrupted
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
        } else if (arm >= 4) {
          // Same static client binding in both cropped arms, no ARIA lookup.
          const title = group === 'B' && ['Active', 'Completed', 'Clear completed'].includes(step.target)
            ? 'TodoMVC' : nativeTitle
          if (arm === 4) {
            const { png, left, top, width, height } = crop(title, step)
            const { op, target } = step
            const a = await vision(provider, 'locate', { op, target }, screenshot(i, png), calls)
            const point = scale(a, width, height)
            const screen = { x: left + point.x, y: top + point.y }
            trace.push({ title, op, target, left, top, width, height, point, screen })
            globalAction({ ...step, action: op }, screen)
          } else {
            if (!windows.has(title))
              windows.set(title, visionWindow({ title, locate, trace, routing: 'vision' }, arm === 6))
            try {
              await windows.get(title).perform(step)
            } catch (error) {
              // Electron can activate itself on XSendEvent. In this isolated
              // benchmark, still measure the scheduled probe after an
              // interrupted commit. Never issue another task step.
              if (error.message !== 'User takeover' || !trace.at(-1)?.point) throw error
              interrupted = error
            }
          }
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
        if (interrupted) row.foreground = x('getactivewindow', 'getwindowname')
        if (opType === 'click') {
          x('type', '--delay', '35', 'xyz')
          row.sent += 3
        }
        await wait(80)
        if (interrupted) throw interrupted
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
    if (process.env.CU_DRAIN === '1') {
      await wait(1000)
      row.drained = { received: read('typed'), focus: read('focus').length }
      screenshot('drained')
    }
    writeFileSync(path + '.tmp', JSON.stringify(row, null, 2) + '\n')
    renameSync(path + '.tmp', path)
    console.log(name, row.verdict, row.error ?? '', calls.length, row.ms, row.focus, row.lost)
  } finally {
    await native?.close()
    await cdp?.close()
    for (const w of windows.values()) await w.close()
    for (const c of children) c.kill()
    await wait(180)
  }
}
const [provider, filter = '.', arms = '123', variants = 'clean,mutant', output = 'runs/cu-main'] = process.argv.slice(2)
if (!['qwen', 'terra'].includes(provider) || !/^[123456]+$/.test(arms)) throw Error('provider / arms')
if (takeover && /[456]/.test(arms)) throw Error('Use takeover-stress.mjs for supplementary probes')
const typist = startNotes()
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
