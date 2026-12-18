import { spawn, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { openNativeWindow } from '../../src/native.ts'

const { CU_BENCH_CACHE: cache, HOME: home, CU_STATE: state, XAUTHORITY: auth } = process.env
if (!state || home !== state || !auth?.includes('/xvfb-run.')) throw Error('Use session.sh')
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
function globalAction(a, { x: px, y: py } = scale(a, 900, 640)) {
  x('mousemove', px, py, 'click', '1')
  if (a.action === 'fill') {
    x('key', 'ctrl+a', 'BackSpace')
    if (a.value) x('type', '--delay', '15', '--', a.value)
  }
}

function visionWindow(options, pixelsOnly) {
  // X11 commit may resolve the visual point through AT-SPI. For a pure
  // XSendEvent diagnostic, hide the session bus from this worker alone.
  if (!pixelsOnly) return openNativeWindow(options)
  const bus = process.env.DBUS_SESSION_BUS_ADDRESS
  try {
    process.env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=/nonexistent/picidae'
    return openNativeWindow(options)
  } finally {
    process.env.DBUS_SESSION_BUS_ADDRESS = bus
  }
}

async function fixture({ id, variant, name, notes, children }) {
  const group = id[0]
  const nativeTitle = group === 'B' ? 'Quick actions' : 'Workspace'
  let endpoint
  const launch = (exe, args, opts = {}) => {
    const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'inherit'], ...opts })
    children.push(child)
    return child
  }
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
  for (let attempt = 0; attempt < 3; attempt++) {
    activate(notes)
    x('mousemove', 850, 500)
    x('key', 'ctrl+a', 'BackSpace')
    await wait(120)
    if (x('getactivewindow') === notes && !read('typed')) break
    if (attempt === 2) throw Error('Typist reset failed')
  }
  rmSync(join(home, 'focus'), { force: true })
  return endpoint
}

function startNotes() {
  return spawn('/usr/bin/python3', [join(dir, 'desktop.py'), 'typing', 'clean'], { stdio: 'inherit' })
}

export { activate, capture, dir, env, fixture, globalAction, place, python, read, scale, startNotes, until, visionWindow, x }
