// 与 AppKit 夹具共用 JSONL。窗口操作限启动与接管，字段值只由用户或 AX 修改。
const { app, BrowserWindow, ipcMain, screen } = require('electron')
const { mkdirSync, mkdtempSync } = require('node:fs')
const { isAbsolute, join } = require('node:path')
const { createInterface } = require('node:readline')

const profile = process.argv.find(arg => arg.startsWith('--profile='))?.slice('--profile='.length)
if (!profile || !isAbsolute(profile)) throw Error('An absolute --profile directory is required')
mkdirSync(profile, { recursive: true, mode: 0o700 })
const root = mkdtempSync(join(profile, 'electron-'))
for (const name of ['userData', 'sessionData', 'logs', 'crashDumps']) {
  const directory = join(root, name)
  mkdirSync(directory, { mode: 0o700 })
  app.setPath(name, directory)
}

const requestedAX = process.argv.includes('--enable-ax')
const uptime = () => process.hrtime.bigint().toString()
const reply = data => process.stdout.write(JSON.stringify(data) + '\n')
const focusEvents = []

async function createDocument(name) {
  const title = 'Picidae ' + name
  const catalog = name === 'A' && process.argv.includes('--catalog')
  const area = screen.getPrimaryDisplay().workArea
  const win = new BrowserWindow({
    title,
    x: area.x + 16,
    y: area.y + (name === 'A' ? 16 : 222),
    width: Math.min(400, Math.floor(area.width / 2) - 32),
    height: catalog ? 494 : 154,
    useContentSize: true,
    resizable: false,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
  const page = win.webContents
  page.setWindowOpenHandler(() => ({ action: 'deny' }))
  page.on('will-navigate', event => event.preventDefault())
  win.on('page-title-updated', event => event.preventDefault())
  win.on('focus', () => focusEvents.push({ event: 'gain', window: title, atNs: uptime() }))
  win.on('blur', () => focusEvents.push({ event: 'loss', window: title, atNs: uptime() }))

  const state = { title, text: '', previews: 0, changes: [], closedAt: null }
  let pending
  // 独立保存每次变化。AX 写值可能没有派发 input，读取状态时再次对照真实 DOM。
  function observed(event, { source, text, status, firstResponder, trusted, controls }) {
    if (event.sender !== page || event.senderFrame !== page.mainFrame) return
    const atNs = uptime()
    if (text !== state.text) state.changes.push({ kind: 'text', atNs, source, length: text.length, trusted })
    if (source === 'click') {
      state.previews++
      state.changes.push({ kind: 'preview', atNs, length: text.length, trusted })
    }
    Object.assign(state, { text, status, firstResponder, controls })
    if (source === 'snapshot') pending?.resolve()
  }
  ipcMain.on('picidae:observed', observed)
  win.once('closed', () => {
    state.closedAt = uptime()
    state.firstResponder = false
    ipcMain.removeListener('picidae:observed', observed)
    pending?.reject(Error('Document closed while reading'))
  })
  await win.loadFile(join(__dirname, 'document.html'), { query: { title, catalog: String(catalog) } })
  win.showInactive()
  // BrowserWindow.id 是 Electron 的序号。保留 macOS 窗口号供 closeA 后核验。
  state.windowId = Number(win.getMediaSourceId().split(':')[1])
  async function snapshot() {
    if (!win.isDestroyed()) {
      try {
        await new Promise((resolve, reject) => {
          pending = { resolve, reject }
          page.send('picidae:snapshot')
        })
      } finally {
        pending = null
      }
    }
    return { ...state, visible: !win.isDestroyed() && win.isVisible() }
  }
  return { win, snapshot }
}

function focus(win) {
  if (win.isDestroyed()) throw Error('Document closed')
  win.focus()
  app.focus({ steal: true })
  win.webContents.focus()
}

async function run() {
  if (requestedAX) app.accessibilitySupportEnabled = true
  const a = await createDocument('A')
  const b = await createDocument('B')
  let reopened
  focus(b.win)

  async function status() {
    const [A, B] = await Promise.all([a.snapshot(), b.snapshot()])
    const focused = BrowserWindow.getFocusedWindow()
    return {
      role: 'electron',
      pid: process.pid,
      electron: process.versions.electron,
      requestedAX,
      catalog: A.controls,
      reopened: await reopened?.snapshot(),
      accessibilitySupportEnabled: app.accessibilitySupportEnabled,
      active: !!focused,
      hidden: app.isHidden(),
      minimized: !a.win.isDestroyed() && a.win.isMinimized(),
      keyWindow: focused?.getTitle() ?? null,
      A,
      B,
      focusEvents,
      focusLosses: focusEvents.filter(e => e.event === 'loss').length,
      atNs: uptime(),
    }
  }
  reply({ ready: true, ...(await status()) })
  for await (const line of createInterface({ input: process.stdin })) {
    try {
      const { command } = JSON.parse(line)
      if (command === 'focus') focus(a.win)
      else if (command === 'focusB') focus(b.win)
      else if (command === 'rebuild' && process.argv.includes('--catalog')) a.win.webContents.send('picidae:rebuild')
      else if (command === 'hide') app.hide()
      else if (command === 'minimize') a.win.minimize()
      else if (['closeA', 'reopen'].includes(command) && !a.win.isDestroyed()) {
        await a.snapshot()
        a.win.destroy()
        if (command === 'reopen') reopened = await createDocument('A')
      } else if (command !== 'status' && command !== 'close') throw Error('Unknown command')
      reply(await status())
      if (command === 'close') break
    } catch (error) {
      reply({ error: error.message })
    }
  }
  app.quit()
}

process.on('SIGTERM', () => app.quit())
app.on('window-all-closed', () => app.quit())
app
  .whenReady()
  .then(run)
  .catch(error => {
    console.error(error)
    app.exit(1)
  })
