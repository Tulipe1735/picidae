import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { activate, capture, dir, env as pythonEnv, globalAction, place, python, read, scale, startNotes, until, visionWindow, x } from './desktop.mjs'
import { vision } from './vision.mjs'

const [out = 'runs/cu-real', filter = '.'] = process.argv.slice(2)
const tasks = {
  mate: { app: 'mate-calc', buttons: ['7', 'add', '5', 'result'], expected: ['', '7', '7+', '7+5', '12'] },
  arithmetic: { app: 'galculator', buttons: ['7', '+', '5', '='], expected: ['0', '7', '7', '5', '12'] },
  tabs: { app: 'mousepad', buttons: ['New', 'Close Tab'], expected: ['Untitled 1', 'Untitled 2', 'Untitled 1'] },
  edit: { app: 'mousepad', values: ['alpha', 'beta'], expected: ['', 'alpha', 'beta'] },
}
const typist = startNotes()

async function run(notes, task, mode) {
  const name = task + '-' + mode
  const path = join(out, name + '.json')
  if (existsSync(path) || !new RegExp(filter).test(name)) return
  const { app, buttons, values, expected } = tasks[task]
  const frames = join(out, 'frames', name)
  mkdirSync(frames, { recursive: true })
  const home = join(process.env.HOME, name)
  mkdirSync(join(home, '.config'), { recursive: true })
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), GSETTINGS_BACKEND: 'keyfile', LC_ALL: 'C.UTF-8' }
  delete env.GDK_CORE_DEVICE_EVENTS
  if (mode === 'core') env.GDK_CORE_DEVICE_EVENTS = '1'
  if (task === 'tabs') {
    for (const [pref, value] of [['toolbar-visible', 'true'], ['toolbar-style', 'text']])
      execFileSync('gsettings', ['set', 'org.xfce.mousepad.preferences.window', pref, value], { env })
  }
  const child = spawn(app, [], { env, stdio: 'inherit' })
  const calls = [], trace = [], observations = []
  const row = { app, task, mode, expected, calls, trace, observations, sent: 0 }
  let session
  try {
    const titlePattern = { mousepad: '.* - Mousepad$', 'mate-calc': '^Calculator$', galculator: '^galculator$' }[app]
    const id = await until(() => x('search', '--onlyvisible', '--name', titlePattern))
    if (!/^\d+$/.test(id)) throw Error('Ambiguous target')
    x('windowmove', id, 0, 0)
    await wait(350)
    activate(notes)
    x('mousemove', 850, 500, 'key', 'ctrl+a', 'BackSpace')
    await wait(120)
    if (read('typed')) throw Error('Notes not empty')
    rmSync(join(process.env.HOME, 'focus'), { force: true })
    function observe() {
      const title = x('getwindowname', id)
      const snapshot = JSON.parse(execFileSync('/usr/bin/python3', [join(dir, 'real-observe.py'), app]))
      writeFileSync(join(frames, observations.length + '.png'), capture())
      observations.push({ title, ...snapshot, actual: task === 'tabs' ? title.split(' - ')[0] : snapshot.text[0] })
    }
    observe()
    if (observations[0].actual !== expected[0]) throw Error('Initial state mismatch')
    const locate = async ({ op, target, width, height, png, signal }) => {
      writeFileSync(join(frames, 'crop-' + calls.length + '.png'), png)
      const a = await vision('terra', 'locate', { op, target }, png, calls, signal)
      return { status: 'visible', ...scale(a, width, height) }
    }
    // Positive control and coordinate replays, deliberately outside the task arms.
    const replay = mode === 'manual'
      ? [[35, 199], [230, 319], [100, 240], [294, 299]].map(([x, y]) => ({ point: { x, y } }))
      : mode.startsWith('replay-') ? JSON.parse(readFileSync(join(out, 'arithmetic-' + mode.slice(7) + '.json'))).trace : null
    if (!replay) session = visionWindow({ titlePattern, trace, locate, routing: mode === 'semantic' ? 'semantic' : 'vision' },
      ['pixel', 'core'].includes(mode))
    for (let i = 0; i < expected.length - 1; i++) {
      const step = buttons ? { op: 'click', target: buttons[i] } : { op: 'fill', target: 'Editor', value: values[i] }
      try {
        if (replay) {
          const origin = execFileSync(python, [join(dir, 'screen.py'), '--origin', id], { env: pythonEnv, encoding: 'utf8' })
          const [left, top] = origin.trim().split(' ').map(Number)
          const point = replay[i].point
          globalAction({ action: 'click' }, { x: left + point.x, y: top + point.y })
          trace.push({ track: 'global', point, left, top })
          activate(notes)
        } else await session.perform(step)
      } catch (e) {
        row.error = e.message
      }
      await wait(60)
      x('type', '--delay', '35', 'xyz')
      row.sent += 3
      await wait(150)
      observe()
      if (row.error) break
    }
    row.verdict = row.error ? 'BLOCKED' : expected.every((v, i) => v === observations[i].actual) ? 'PASS' : 'FAIL'
    row.focus = read('focus').length
    row.received = read('typed')
    row.lost = row.sent - row.received.length
    writeFileSync(path, JSON.stringify(row, null, 2) + '\n')
    console.log(name, row.verdict, row.error, observations.map(o => o.actual), row.focus, row.lost)
  } finally {
    await session?.close()
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise(resolve => child.once('close', resolve))
      child.kill()
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
      await closed
      clearTimeout(timer)
    }
    await wait(300)
  }
}

try {
  const notes = await place('Notes', 655, 55)
  for (const task of Object.keys(tasks))
    for (const mode of ['semantic', 'vision', 'pixel', 'core']) await run(notes, task, mode)
  for (const mode of ['manual', 'replay-vision', 'replay-pixel', 'replay-core'])
    await run(notes, 'arithmetic', mode)
} finally {
  typist.kill()
}
