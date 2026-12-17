import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { openCdpWindow } from '../src/cdp.mjs'
import { withEnvironment } from '../src/env.mjs'
import { createPlaywrightExecutor } from '../src/executor.mjs'
import { visualLocator } from '../src/grounding.mjs'
import { openNativeWindow } from '../src/native.mjs'
import { makeSite } from '../src/site.mjs'

const src = fileURLToPath(new URL('../src/', import.meta.url))
const chrome = process.env.CHROME || spawnSync('which', ['google-chrome'], { encoding: 'utf8' }).stdout?.trim()
const browserTest = { skip: !chrome && 'Requires Chrome' }

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'av-runtime-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function listen(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}

async function managed(t) {
  const cwd = temp(t)
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  writeFileSync(join(cwd, 'server.cjs'), `
    const fs = require('node:fs')
    if (fs.readFileSync('before', 'utf8') !== 'prepared') throw Error('missing hook')
    console.error('startup evidence')
    let calls = 0
    require('node:http').createServer((req, res) => {
      if (req.url === '/crash') process.exit(9)
      if (req.url === '/health') res.writeHead(++calls > 1 ? 204 : 503)
      res.end('<button onclick="document.body.textContent=localStorage.keyName">Check</button>')
    }).listen(process.env.PORT, '127.0.0.1')
  `)
  writeFileSync(join(cwd, 'hook.cjs'), "require('node:fs').writeFileSync(process.argv[2], 'prepared')")
  const node = '"' + process.execPath + '"'
  return {
    startCommand: node + ' server.cjs', readyUrl: 'http://127.0.0.1:' + port + '/health',
    beforeHook: node + ' hook.cjs before', afterHook: node + ' hook.cjs after',
    env: { PORT: String(port) }, cwd, readyTimeoutMs: 4000,
  }
}

async function cleaned({ cwd, readyUrl }) {
  assert.equal(readFileSync(join(cwd, 'after'), 'utf8'), 'prepared')
  await assert.rejects(fetch(readyUrl, { signal: AbortSignal.timeout(1000) }), /fetch failed/)
}

test('environment polls readiness, runs both hooks and tears down on success and callback failure', async t => {
  for (const success of [true, false]) {
    const options = await managed(t)
    const run = withEnvironment(options, async () => {
      assert.equal((await fetch(options.readyUrl)).status, 204)
      if (!success) throw Error('callback failure')
      return 17
    })
    if (success) assert.equal(await run, 17)
    else await assert.rejects(run, /callback failure/)
    await cleaned(options)
  }
})

test('startup exits, readiness deadlines and failed hooks retain actionable diagnostics', async t => {
  const options = await managed(t)
  const shouldNotRun = () => assert.fail('unexpected callback')
  writeFileSync(join(options.cwd, 'exit.cjs'), "console.error('boot crash');process.exitCode=7")
  const crash = '"' + process.execPath + '" exit.cjs'
  await assert.rejects(withEnvironment({ ...options, startCommand: crash }, shouldNotRun),
    { code: 'ENV_BLOCKED', message: /Server exited with 7[\s\S]*boot crash/ })
  await cleaned(options)
  await assert.rejects(withEnvironment({ ...options, readyTimeoutMs: 700, readyStatus: 201 }, shouldNotRun),
    /Readiness timed out[\s\S]*startup evidence/)
  await cleaned(options)
  await assert.rejects(withEnvironment({ ...options, beforeHook: crash }, shouldNotRun), /beforeHook exited with 7/)
  await assert.rejects(withEnvironment({ ...options, beforeHook: options.startCommand, hookTimeoutMs: 150,
    afterHook: undefined }, shouldNotRun), /beforeHook timed out/)
})

test('a server crash aborts pending work and runs the final hook', async t => {
  const options = await managed(t)
  let observed
  await assert.rejects(withEnvironment(options, async ({ signal }) => {
    observed = signal
    await fetch(new URL('/crash', options.readyUrl)).catch(() => {})
    signal.throwIfAborted()
    await once(signal, 'abort')
  }), /Server exited with 9/)
  assert.equal(observed.aborted, true)
  await cleaned(options)
})

test('SIGTERM and SIGINT run cleanup while a callback is pending', { skip: process.platform === 'win32' }, async t => {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const options = await managed(t)
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { withEnvironment } from '${new URL('../src/env.mjs', import.meta.url)}'
      await withEnvironment(${JSON.stringify(options)}, () => {
        console.log('ready')
        return new Promise(() => {})
      })
    `], { stdio: ['ignore', 'pipe', 'inherit'] })
    const done = once(child, 'exit')
    await once(child.stdout, 'data', { signal: AbortSignal.timeout(6000) })
    child.kill(signal)
    assert.equal((await done)[0], signal === 'SIGINT' ? 130 : 143)
    await cleaned(options)
  }
})

test('invalid storage state fails before browser launch without echoing secrets', async t => {
  const path = join(temp(t), 'state.json')
  await assert.rejects(createPlaywrightExecutor({ storageState: path }), /storageState.*ENOENT/)
  writeFileSync(path, 'secret-cookie!')
  await assert.rejects(createPlaywrightExecutor({ storageState: path }), { message: /storageState \(invalid JSON\)$/ })
})

test('replay reports blocked boot without copying raw server logs to the artifact', async t => {
  const options = await managed(t)
  writeFileSync(join(options.cwd, 'plan.json'), JSON.stringify({ version: 1, intent: 'boot', cases: [{}] }))
  writeFileSync(join(options.cwd, 'fail.cjs'), "console.error('private log');process.exitCode=7")
  const result = spawnSync(process.execPath, [
    join(src, 'replay.mjs'), '--plan', 'plan.json', '--out', 'result', '--local', new URL(options.readyUrl).origin,
    '--start-cmd', '"' + process.execPath + '" fail.cjs', '--after-hook', options.afterHook,
  ], { cwd: options.cwd, encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /private log/)
  const report = JSON.parse(readFileSync(join(options.cwd, 'result/report.json')))
  assert.equal(report.verified, false)
  assert.equal(report.results[0].errorCode, 'ENV_BLOCKED')
  assert.doesNotMatch(JSON.stringify(report), /private log/)
  await cleaned(options)
})

test('replay CLI hosts an app, reuses auth state and cleans up', browserTest, async t => {
  const options = await managed(t)
  const origin = new URL(options.readyUrl).origin
  writeFileSync(join(options.cwd, 'state.json'), JSON.stringify({ cookies: [], origins: [
    { origin, localStorage: [{ name: 'keyName', value: 'Signed in' }] },
  ] }))
  writeFileSync(join(options.cwd, 'plan.json'), JSON.stringify({
    version: 1, intent: 'auth reuse', cases: [{ path: '/', steps: [{ op: 'click', target: 'Check' }],
      checks: [{ kind: 'appears', expected: 'Signed in' }] }],
  }))
  await promisify(execFile)(process.execPath, [
    join(src, 'replay.mjs'), '--plan', 'plan.json', '--out', 'result', '--local', origin, '--widths', '480',
    '--before-hook', options.beforeHook, '--start-cmd', options.startCommand, '--ready-timeout', '4000',
    '--ready-url', options.readyUrl, '--storage-state', 'state.json', '--after-hook', options.afterHook,
  ], { cwd: options.cwd, env: { ...process.env, ...options.env } })
  assert.equal(JSON.parse(readFileSync(join(options.cwd, 'result/report.json'))).verified, true)
  await cleaned(options)
})

test('browser actions, diagnostics, storage state and fixture confinement work together', browserTest, async t => {
  const root = temp(t)
  const uploadRoot = join(root, 'fixtures')
  mkdirSync(uploadRoot)
  writeFileSync(join(uploadRoot, 'example.txt'), 'sample')
  const origin = await listen(t, (req, res) => {
    if (req.url.startsWith('/denied')) return res.writeHead(403).end()
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(`<!doctype html><body>
      <select aria-label="Region"><option value="en">English</option><option value="zh">中文</option></select>
      <button role="combobox" aria-label="City" aria-controls="cities" onclick="cities.hidden=false">Choose</button>
      <div id="cities" role="listbox" hidden><div role="option" onclick="statusLine.textContent='Chosen'">Paris</div></div>
      <div role="listbox" aria-label="Language"><div role="option" value="fr" onclick="statusLine.textContent='French'">Français</div></div>
      <div id="statusLine"></div>
      <input id="file" type="file" hidden onchange="document.querySelector('output').textContent=this.files[0].name">
      <output></output><div id="scroll" style="height:40px;overflow:auto" onscroll="indicator.textContent=this.scrollTop">
      <div style="height:140px"></div></div><div id="indicator"></div>
      <div style="height:2000px"></div><button id="last">Last</button>
      <script>
        console.error('fixture console error')
        fetch('/denied?secret=hidden')
        if (document.cookie.includes('auth=ok')) setTimeout(() => statusLine.textContent='Authenticated', 80)
      </script>`)
  })
  const path = join(root, 'state.json')
  writeFileSync(path, JSON.stringify({ cookies: [{ name: 'auth', value: 'ok', domain: '127.0.0.1',
    path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }))
  if (process.platform !== 'win32') symlinkSync(path, join(uploadRoot, 'escape'))
  const site = makeSite({ local: origin })
  const executor = await createPlaywrightExecutor({ bypass: site.bypass, uploadRoot })
  t.after(() => executor.close())
  const row = { requests: [], startup: [], errors: [], started: false }
  const session = await executor.open({ site, row, width: 640, storageState: path })
  const act = session.perform
  try {
    await session.goto(origin)
    await act({ op: 'wait', value: 'Authenticated' })
    await act({ op: 'wait', target: 'Region' })
    assert.ok(row.consoleErrors.includes('fixture console error'))
    assert.deepEqual(row.requests, [{ method: 'GET', path: '/denied', status: 403 }])
    assert.deepEqual(row.errors, [])
    await act({ op: 'select', target: 'Region', value: '中文' })
    const region = async () => (await session.readFields([{ kind: 'value', target: 'Region' }])).Region
    assert.equal(await region(), 'zh')
    await act({ op: 'select', target: 'Region', value: 'en' })
    assert.equal(await region(), 'en')
    await act({ op: 'select', target: 'City', value: 'Paris' })
    await act({ op: 'wait', value: 'Chosen' })
    await act({ op: 'select', target: 'Language', value: 'fr' })
    await act({ op: 'wait', value: 'French' })
    for (const value of ['../state.json', path, ...(process.platform === 'win32' ? [] : ['escape'])]) {
      await assert.rejects(act({ op: 'upload', target: '#file', value }), /uploadRoot/)
    }
    await assert.rejects(act({ op: 'upload', target: 'Region', value: 'example.txt' }), /file input/)
    await act({ op: 'upload', target: '#file', value: 'example.txt' })
    await act({ op: 'wait', value: 'example.txt' })
    await act({ op: 'scroll', target: '#scroll', value: 'bottom' })
    await act({ op: 'wait', value: '100' })
    await act({ op: 'scroll', target: '#scroll', direction: 'top' })
    await act({ op: 'wait', value: '0' })
    await act({ op: 'scroll', target: '#last' })
    for (const value of ['top', 'down', 'up', 'bottom']) await act({ op: 'scroll', value })
    for (const value of ['ControlOrMeta+Enter', 'ControlOrMeta+a', 'ControlOrMeta+z', 'Home', 'End', 'PageUp', 'PageDown']) {
      await act({ op: 'press', value })
    }
    await assert.rejects(act({ op: 'press', value: 'ControlOrMeta+w' }), /Unsupported key/)
    await assert.rejects(act({ op: 'wait', target: '#missing', timeoutMs: 50 }), { code: 'PLAN_STALE' })
  } finally {
    await session.close()
  }
})

test('local-only grounding blocks cloud endpoints before fetch and records the effective protocol', t => {
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network access'))
  for (const endpoint of ['https://api.openai.com/v1', 'https://localhost.example.com', 'https://127.0.0.1@remote.example']) {
    assert.throws(() => visualLocator({ endpoint, privacy: 'local-only' }), /loopback/)
  }
  assert.throws(() => visualLocator({ privacy: 'unknown' }), /privacy/)
  assert.throws(() => visualLocator({ protocol: 'unknown' }), /protocol/)
  assert.equal(network.mock.callCount(), 0)
  assert.deepEqual(visualLocator({ endpoint: 'https://api.openai.com/v1', privacy: 'allow-remote' }).privacyAudit,
    { mode: 'allow-remote', endpointHost: 'api.openai.com', remoteUpload: true, protocol: 'responses' })
  for (const endpoint of ['http://localhost:11434', 'http://[::1]:8080/v1/chat/completions']) {
    assert.equal(visualLocator({ endpoint }).privacyAudit.protocol, 'chat')
  }
})

test('loopback chat VLM uses an isolated image payload and rejects invalid points and incomplete answers', async t => {
  let payload, path, authorization, finish_reason = 'stop'
  let content = '{"status":"visible","x":12,"y":23}'
  const origin = await listen(t, async (req, res) => {
    path = req.url
    authorization = req.headers.authorization
    let body = ''
    for await (const chunk of req) body += chunk
    payload = JSON.parse(body)
    res.end(JSON.stringify({ choices: [{ finish_reason, message: { content } }],
      usage: { prompt_tokens: 2, completion_tokens: 3 } }))
  })
  const key = process.env.CU_API_KEY
  process.env.CU_API_KEY = 'sensitive-token'
  const locate = visualLocator({ endpoint: origin, model: 'local', protocol: 'chat' })
  if (key === undefined) delete process.env.CU_API_KEY
  else process.env.CU_API_KEY = key
  const call = () => locate({ op: 'fill', target: 'Name', png: Buffer.from('png'), width: 200, height: 100,
    value: 'secret-input', checks: ['secret-check'], cookies: ['secret-cookie'] })
  const result = await call()
  assert.equal(path, '/v1/chat/completions')
  assert.equal(authorization, 'Bearer sensitive-token')
  assert.doesNotMatch(JSON.stringify(payload), /secret-|sensitive-token/)
  assert.equal(payload.messages[1].content[1].image_url.url, 'data:image/png;base64,cG5n')
  assert.equal(payload.response_format.json_schema.strict, true)
  assert.equal(result.x, 12)
  assert.equal(result.output_tokens, 3)
  assert.deepEqual(result.privacyAudit, { mode: 'local-only', endpointHost: '127.0.0.1', remoteUpload: false, protocol: 'chat' })
  finish_reason = 'length'
  await assert.rejects(call(), /complete CU/)
  finish_reason = 'stop'
  for (content of ['invalid', '{"status":"visible","x":1,"y":2,"action":"click"}', '{"status":"visible","x":1.2,"y":2}']) {
    await assert.rejects(call(), /Invalid CU/)
  }
})

test('CDP rejects external discovery, redirects, credentials and non-loopback WebSockets', async t => {
  const open = endpoint => openCdpWindow({ endpoint, title: 'Test' })
  for (const endpoint of ['http://remote.example', 'http://localhost.example', 'http://user@localhost:9876']) {
    await assert.rejects(open(endpoint), /loopback/)
  }
  const redirect = await listen(t, (_, res) => res.writeHead(302, { Location: 'http://remote.example' }).end())
  await assert.rejects(open(redirect), /fetch failed/)
  const external = await listen(t, (_, res) => res.end(JSON.stringify({ webSocketDebuggerUrl: 'ws://remote.example' })))
  await assert.rejects(open(external), /loopback/)
})

test('CDP attaches only to the unique title and URL, rejects a changed match and disconnects without closing Chromium',
  browserTest, async t => {
    const profile = temp(t)
    const browser = await chromium.launchPersistentContext(profile, {
      executablePath: chrome, headless: true, chromiumSandbox: true, args: ['--remote-debugging-port=0'],
    })
    try {
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]
      const endpoint = 'http://127.0.0.1:' + port
      const first = browser.pages()[0]
      await first.setContent('<title>Editor</title><input aria-label="Name"><button onclick="this.textContent=\'Done\'">OK</button>')
      const second = await browser.newPage()
      await second.goto('data:text/html,<title>Editor</title>')
      await assert.rejects(openCdpWindow({ endpoint, title: 'Editor' }), /ambiguous/)
      await assert.rejects(openCdpWindow({ endpoint, url: 'https://missing.invalid/' }), /Missing/)
      const session = await openCdpWindow({ endpoint, title: 'Editor', url: first.url() })
      try {
        await session.perform({ op: 'fill', target: 'Name', value: '测试' })
        await session.perform({ op: 'click', target: 'OK' })
        const state = await session.read()
        assert.equal(state.fields.Name, '测试')
        assert.match(state.text, /Done/)
        assert.match(state.aria, /textbox/)
        await first.evaluate(() => { document.title = 'Changed' })
        await assert.rejects(session.perform({ op: 'click', target: 'Done' }), /Missing/)
      } finally {
        await session.close()
      }
      assert.equal(await first.title(), 'Changed')
      assert.equal(browser.pages().length, 2)
    } finally {
      await browser.close()
    }
  })

function python(t, code) {
  const result = spawnSync('/usr/bin/python3', ['-B', '-c', code], { cwd: src, encoding: 'utf8' })
  if (/No module named '(PIL|Xlib)'/.test(result.stderr)) return t.skip('Requires python-xlib and Pillow')
  assert.equal(result.status, 0, result.stderr)
}

test('Win32 validates the entire BMP fill before clicking and addresses WM_CHAR to one Unicode child', t => {
  python(t, String.raw`
from unittest.mock import patch, call
from pixel_win32 import InvalidInput, send_text
with patch("pixel_win32.user"), patch("pixel_win32.send_click", return_value=17) as click, patch("pixel_win32.post") as post:
    for value in ["ok\x00", "ok\x1f", "ok\x7f", "ok\x85", "ok\ud800", "ok\udfff", "ok😊"]:
        try:
            send_text(1, 2, 3, value)
        except InvalidInput:
            pass
        else:
            raise AssertionError(repr(value))
    click.assert_not_called()
    post.assert_not_called()
    value = "中文，测试 café"
    send_text(1, 2, 3, value)
    click.assert_called_once_with(1, 2, 3, require_unicode=True)
    assert post.call_args_list == [call(17, 0xb1, 0, -1), call(17, 0x102, 8, 1)] + [
        call(17, 0x102, ord(c), 1) for c in value]
`)
})

test('X11 process and dynamic title filters require exactly one window', t => {
  assert.throws(() => openNativeWindow({ processName: '../python3' }), /selector/)
  assert.throws(() => openNativeWindow({ titlePattern: /Editor/g }), /flags/)
  python(t, String.raw`
import re, os
from types import SimpleNamespace
from pathlib import Path
from native_x11 import Window
w = Window.__new__(Window)
w.root = 0
w.conn = SimpleNamespace(create_resource_object=lambda kind, xid: xid)
names = {1: "draft.txt - Editor", 2: "My App (v2)"}
def prop(xid, key):
    if key == "_NET_CLIENT_LIST": return names.keys()
    if key == "_NET_WM_PID": return [os.getpid()]
    return names[xid].encode()
w.prop = prop
pattern = re.compile(r"^\*?draft\.txt - Editor$")
process = Path("/proc/self/comm").read_text().strip()
w.selector = (0, "", pattern, process)
assert w.find_window() == 1
names[1] = "*draft.txt - Editor"
assert w.find_window() == 1
def rejected():
    try: w.find_window()
    except RuntimeError as e: assert "ambiguous" in str(e)
    else: raise AssertionError("unsafe match")
names[2] = "draft.txt - Editor"
rejected()
w.selector = (0, "", pattern, "different")
rejected()
w.selector = (os.getpid(), names[1], None, "")
assert w.find_window() == 1
`)
})

test('live Windows Unicode EDIT and dynamic process matching use only isolated test HWNDs', t => {
  const python = process.platform === 'win32' ? 'python.exe' : spawnSync('which', ['python.exe'], { encoding: 'utf8' }).stdout?.trim()
  if (!python) return t.skip('Requires Windows Python')
  const path = process.platform === 'win32' ? src : execFileSync('wslpath', ['-w', src], { encoding: 'utf8' }).trim()
  const script = String.raw`
import sys, os, re
sys.path.insert(0, sys.argv[1])
from native_win32 import ct, w, user, check, find_window, process_name, send_text
user.CreateWindowExW.restype = w.HWND
user.DestroyWindow.argtypes = [w.HWND]
user.ShowWindow.argtypes = [w.HWND, ct.c_int]
user.SetWindowTextW.argtypes = [w.HWND, w.LPCWSTR]
windows = []
def create(kind, title):
    # WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW; no taskbar, focus or visible desktop pixels.
    hwnd = check(user.CreateWindowExW(0x08000080, kind, title, 0x80000000, -20000, -20000, 240, 40, 0, 0, 0, 0))
    windows.append(hwnd)
    return hwnd
try:
    edit = create("EDIT", "old")
    text = "\u4e2d\u6587\u6d4b\u8bd5 caf\xe9"
    send_text(edit, 10, 10, text)
    msg = w.MSG()
    while user.PeekMessageW(ct.byref(msg), None, 0, 0, 1):
        user.DispatchMessageW(ct.byref(msg))
    result = ct.create_unicode_buffer(256)
    user.GetWindowTextW(edit, result, len(result))
    assert result.value == text, ascii(result.value)
    assert user.GetForegroundWindow() != edit
    pid = os.getpid()
    name = process_name(pid).upper()
    title = "Runtime test %d" % pid
    pattern = re.compile("^" + title + r" \(v\d+\)$")
    first = create("STATIC", title + " (v1)")
    user.ShowWindow(first, 4)
    assert find_window(0, "", pattern, name) == first
    check(user.SetWindowTextW(first, title + " (v2)"))
    assert find_window(0, "", pattern, name) == first
    second = create("STATIC", title + " (v3)")
    user.ShowWindow(second, 4)
    for process in (name, "other.exe"):
        try: find_window(0, "", pattern, process)
        except RuntimeError as error: assert "ambiguous" in str(error)
        else: raise AssertionError("unsafe match")
    assert user.GetForegroundWindow() not in windows
finally:
    for hwnd in windows: user.DestroyWindow(hwnd)
`
  const result = spawnSync(python, ['-B', '-c', script, path], { windowsHide: true, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr)
})
