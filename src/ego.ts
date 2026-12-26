import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { connectSpace, egoCommand } from './ego-bridge.ts'
import { recordSpace } from './ego-video.ts'
import { loadStorageState } from './env.ts'
import { fixturePath, type PlaywrightExecutorOptions, type WebExecutor } from './executor.ts'
import type { PlanStep } from './schemas.ts'
import type { SiteRoute } from './site.ts'

function findElement(target: string, input: boolean) {
  const ordinal = /^(textarea|input|contenteditable)(?::([1-9]\d*))?$/i.exec(target)
  const all = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector))
  const visible = (e: HTMLElement) => e.checkVisibility({ visibilityProperty: true }) && e.getClientRects().length > 0
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ')
  const label = (e: HTMLElement) => norm(e.getAttribute('aria-label') || e.innerText || '')
  let nodes: HTMLElement[] = []
  if (ordinal) {
    const list = all(
      ordinal[1] === 'input'
        ? 'input:not([type=hidden],[type=checkbox],[type=radio])'
        : ordinal[1] === 'textarea'
          ? 'textarea'
          : '[contenteditable]',
    )
    nodes = ordinal[2] ? list.slice(+ordinal[2] - 1, +ordinal[2]) : list
  } else if (target.startsWith('#')) {
    nodes = all('#' + CSS.escape(target.slice(1)))
  } else {
    const name = norm(target)
    if (!input)
      nodes = all('button,a,[role=button],[role=link],[role=checkbox],[role=menuitem],[role=tab]').filter(
        e => visible(e) && label(e) === name,
      )
    if (!nodes.length)
      nodes = all('input,textarea,select,button,[role],[contenteditable],[id]').filter(
        e =>
          e.id === target ||
          e.getAttribute('aria-label') === target ||
          (input && (e.getAttribute('name') === target || e.getAttribute('placeholder') === target)) ||
          Array.from((e as HTMLInputElement).labels || []).some(l => norm(l.innerText) === name),
      )
    if (!nodes.length && !input)
      nodes = all('body *').filter(
        e =>
          visible(e) &&
          norm(e.innerText ?? '') === name &&
          !Array.from(e.children).some(child => norm((child as HTMLElement).innerText ?? '') === name),
      )
  }
  if (nodes.length !== 1) return null
  const el = nodes[0] as HTMLInputElement
  const path: string[] = []
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    let i = 1
    for (let sibling = cur.previousElementSibling; sibling; sibling = sibling.previousElementSibling) i++
    path.unshift(':nth-child(' + i + ')')
  }
  return {
    selector: path.join(' > '),
    visible: visible(el),
    value: el.value ?? el.innerText,
    checked: String(el.checked),
  }
}

function toResponse(res: Parameters<SiteRoute['fulfill']>[0]) {
  const headers: Record<string, string> = { ...res?.headers }
  if (res?.contentType) headers['Content-Type'] = res.contentType
  if (res?.json !== undefined) headers['Content-Type'] = 'application/json'
  const body = res?.json !== undefined ? JSON.stringify(res.json) : (res?.body ?? '')
  return {
    responseCode: res?.status ?? 200,
    responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
    body: Buffer.from(body).toString('base64'),
  }
}

export async function createEgoExecutor(
  opts: PlaywrightExecutorOptions & { witness?: string; height?: number } = {},
): Promise<WebExecutor> {
  const { bin } = egoCommand()
  const { stdout, stderr } = await promisify(execFile)(bin, ['--version'], { windowsHide: true, timeout: 5000 })
  const version = (stdout + stderr).match(/ego-browser ([\d.]+)/)?.[1]
  if (!version) throw Error('Cannot identify ego-browser version')
  const storage = loadStorageState(opts.storageState)
  if (storage?.cookies?.length)
    throw Error('ego Space shares profile cookies. Use a separate Playwright context for storageState cookies.')
  return {
    version: 'ego-browser ' + version,
    close: async () => {},
    async open({ row, site, width }) {
      const space = await connectSpace(opts.signal)
      const call = space.call
      const cdp = (method: string, params = {}) => call('cdp', method, params)
      const evaluate = (expression: string) => call('evaluate', expression)
      const route = site.router(row)
      const isStatic = site.host === 'https://preview.invalid'
      const origin = isStatic ? 'https://' + randomUUID() + '.preview.invalid' : site.host
      const height = opts.height ?? 900
      const monitor: Record<string, unknown> = { space: space.space, closed: false, height }
      row.monitor = monitor
      row.backend = 'ego'
      let video: ReturnType<typeof recordSpace> | undefined
      let casting = false
      const filename = row.id + '.mp4'
      let path = ''
      let lastNetwork = Date.now()
      let loaded = false
      const dialogs: string[] = []
      const pending = new Set<string>()
      async function handle({ method, params: p }: any) {
        if (method === 'Page.screencastFrame') {
          video?.frame(p.data)
          await cdp('Page.screencastFrameAck', { sessionId: p.sessionId })
          return
        }
        if (method === 'Runtime.exceptionThrown')
          row.errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text)
        if (method === 'Runtime.consoleAPICalled' && p.type === 'error')
          row.consoleErrors?.push(p.args.map((a: any) => a.value ?? a.description).join(' '))
        if (method === 'Network.webSocketCreated') row.errors.push('WebSocket blocked')
        if (
          method === 'Network.requestWillBeSent' &&
          /^https?:/.test(p.request.url) &&
          (loaded || new URL(p.request.url).origin === origin)
        ) {
          pending.add(p.requestId)
          lastNetwork = Date.now()
        }
        if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
          if (pending.delete(p.requestId)) lastNetwork = Date.now()
        }
        if (method === 'Network.responseReceived' && p.type === 'Document' && new URL(p.response.url).origin === origin)
          loaded = true
        if (method === 'Network.responseReceived' && p.response.status >= 400)
          row.requests.push({ status: p.response.status, path: new URL(p.response.url).pathname })
        if (method !== 'Fetch.requestPaused') return
        const { requestId, request: req } = p
        const url = new URL(req.url)
        if (url.protocol === 'chrome-extension:') {
          await cdp('Fetch.continueRequest', { requestId })
          return
        }
        const fulfill = async (res: Parameters<SiteRoute['fulfill']>[0]) => {
          await cdp('Fetch.fulfillRequest', { requestId, ...toResponse(res) })
        }
        if (url.origin === origin && url.pathname === '/favicon.ico' && p.resourceType === 'Other')
          return fulfill({ status: 204 })
        const normalized = url.origin === origin ? site.host + url.pathname + url.search : req.url
        await route({
          request: () => ({
            url: () => normalized,
            method: () => req.method,
            headers: () => req.headers,
            resourceType: () => p.resourceType.toLowerCase(),
            postData: () => req.postData ?? null,
          }),
          continue: async () => {
            await cdp('Fetch.continueRequest', { requestId })
          },
          abort: async () => {
            await cdp('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
          },
          fulfill,
        })
      }
      let stopped = false
      let fatal: Error | undefined
      let pump: Promise<void> | undefined
      async function poll() {
        while (!stopped) {
          const events = await call('events')
          await Promise.all(events.map(handle))
          await wait(15)
        }
      }
      function healthy() {
        opts.signal?.throwIfAborted()
        if (fatal) throw fatal
      }
      async function settle(initial = false) {
        const start = Date.now()
        do {
          await wait(50)
          healthy()
          if (loaded && !pending.size && Date.now() - Math.max(lastNetwork, start) >= 500) return
        } while (Date.now() - start < (initial ? 15000 : 5000))
        throw Error('Incomplete ego network observation')
      }
      async function find(target: string, input: boolean, timeout = 4000, hidden = false) {
        const deadline = Date.now() + timeout
        do {
          healthy()
          const found = await evaluate('(' + findElement.toString() + ')(' + JSON.stringify(target) + ',' + input + ')')
          if (found && (found.visible || hidden)) return found
          await wait(60)
        } while (Date.now() < deadline)
        throw Object.assign(Error('PLAN_STALE Missing or ambiguous target ' + target), { code: 'PLAN_STALE' })
      }
      async function perform(step: PlanStep) {
        const { op, target = '', value = '' } = step
        healthy()
        let action: any
        if (op === 'press') {
          if (
            !/^(Tab|Shift\+Tab|Enter|Space|Escape|Arrow(Up|Down|Left|Right)|Backspace|Home|End|PageUp|PageDown|ControlOrMeta\+(Enter|a|z))$/.test(
              value,
            )
          )
            throw Error('Unsupported key')
          action = await call('key', value.replace('ControlOrMeta', process.platform === 'darwin' ? 'Meta' : 'Control'))
        } else if (op === 'wait') {
          await find(target || value, false, Math.min(step.timeoutMs ?? 4000, 10000))
        } else if (op === 'scroll') {
          const sel = target ? (await find(target, false)).selector : 'html'
          const dir = step.direction || value
          if (!target && !dir) throw Error('Invalid scroll')
          await evaluate(
            `(()=>{const el=document.querySelector(${JSON.stringify(sel)}),d=${JSON.stringify(dir)};if(!d)el.scrollIntoView();else el.scrollTop=d==='top'?0:d==='bottom'?el.scrollHeight:el.scrollTop+(d==='up'?-1:1)*el.clientHeight})()`,
          )
        } else {
          const { selector } = await find(target, op !== 'click', 4000, op === 'upload')
          if (op === 'click') action = await call('click', selector)
          else if (op === 'fill') action = await call('fill', selector, value)
          else if (op === 'select') {
            const option = await evaluate(
              `Array.from(document.querySelector(${JSON.stringify(selector)}).options).filter(o=>[o.label,o.value].includes(${JSON.stringify(value)})).map(o=>o.value)`,
            )
            if (option.length !== 1) throw Error('Missing or ambiguous select option')
            action = await call('selectOption', selector, { value: option[0] })
          } else if (op === 'upload')
            action = await call('setInputFiles', selector, [await fixturePath(opts.uploadRoot, value)])
          else throw Error('Unsupported ego action')
        }
        if (action?.dialog) {
          dialogs.push(action.dialog.message)
          await call('dismissDialog')
        }
        return { op, target }
      }
      return {
        async goto(url) {
          healthy()
          if (space.version !== version) throw Error('Mismatched ego runtime')
          const dest = new URL(url)
          if (dest.origin !== site.host) throw Error('Outside test origin')
          await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
          await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
          const browser = await cdp('Browser.getVersion')
          monitor.chromium = browser.product
          monitor.headless = browser.userAgent.includes('HeadlessChrome')
          await cdp('Runtime.enable')
          await cdp('Network.enable')
          await cdp('Network.setCacheDisabled', { cacheDisabled: true })
          await cdp('Network.setBypassServiceWorker', { bypass: true })
          await cdp('Network.setBlockedURLs', { urls: ['ws://*', 'wss://*'] })
          const seed = site.storage
          const saved = (storage?.origins as any[] | undefined)?.find(s => s.origin === site.host)?.localStorage ?? []
          const init = `if(location.origin===${JSON.stringify(origin)}){
       for(const {name,value} of ${JSON.stringify(saved)})localStorage.setItem(name,value);
       for(const [k,v] of Object.entries(${JSON.stringify(seed?.local ?? {})}))localStorage.setItem(k,typeof v==='string'?v:JSON.stringify(v));
       for(const [k,v] of Object.entries(${JSON.stringify(seed?.session ?? {})}))sessionStorage.setItem(k,typeof v==='string'?v:JSON.stringify(v));
       ${opts.witness ? "window.__picidaeClicks=[];document.addEventListener('click',e=>window.__picidaeClicks.push(e.target.innerText?.trim()??''),true)" : ''}
     }`
          await cdp('Page.addScriptToEvaluateOnNewDocument', { source: init })
          await cdp('Fetch.enable')
          await call('events')
          pump = poll().catch(e => {
            fatal = e
          })
          // Page.goto holds the SDK's page lock while Fetch needs it to serve the document.
          await evaluate(
            'setTimeout(()=>location.href=' +
              JSON.stringify(origin + dest.pathname + dest.search + dest.hash) +
              ',50);void 0',
          )
          await settle(true)
          const actual = await evaluate('[location.origin,innerWidth,innerHeight,document.readyState]')
          if (actual[0] !== origin || actual[1] !== width || actual[2] !== height || actual[3] !== 'complete')
            throw Error('Invalid ego document or viewport ' + JSON.stringify(actual))
          if (opts.videoDir) {
            video = recordSpace(join(opts.videoDir, filename), width, height)
          }
          // On Windows an occluded Space may stop compositing entirely. Keep
          // frames flowing without retaining or encoding video when not requested.
          if (video || process.platform === 'win32') {
            await cdp(
              'Page.startScreencast',
              video
                ? { format: 'jpeg', quality: 95, everyNthFrame: 1 }
                : { format: 'jpeg', maxWidth: 16, maxHeight: 16, quality: 10 },
            )
            casting = true
          }
        },
        async reload() {
          healthy()
          loaded = false
          await evaluate('setTimeout(()=>location.reload(),50);void 0')
          await settle(true)
        },
        async text() {
          healthy()
          const info = await evaluate('[location.origin,location.pathname,document.body.innerText]')
          if (info[0] !== origin) throw Error('Unexpected ego navigation')
          path = info[1]
          return [info[2], ...dialogs].join('\n')
        },
        perform,
        async settle() {
          await settle()
          if (video) await wait(2300, undefined, { signal: opts.signal })
          if (opts.witness) {
            monitor.actual = await evaluate('window.__picidaeClicks')
            monitor.observed =
              opts.witness === 'dialog'
                ? (dialogs.at(-1) ?? '')
                : await evaluate(
                    `(()=>{const el=document.querySelector(${JSON.stringify(opts.witness)});return (el.value??el.innerText).trim()})()`,
                  )
          }
        },
        async readFields(checks) {
          const fields: Record<string, string> = Object.create(null)
          for (const { kind, target } of checks)
            if (kind === 'value' || kind === 'checked') fields[target] = (await find(target, true))[kind]
          return fields
        },
        path: () => path,
        async screenshot(file) {
          // A newly opened Space can time out on the first compositor frame.
          // Retry only the read, never the action that preceded it.
          const capture = () => cdp('Page.captureScreenshot', { format: 'png' })
          const { data } = await capture().catch(error => {
            healthy()
            if (!String(error).includes('CDP request timed out: Page.captureScreenshot')) throw error
            return capture()
          })
          const bytes = Buffer.from(data, 'base64')
          await writeFile(file, bytes)
          return bytes
        },
        async close() {
          try {
            try {
              if (casting) await cdp('Page.stopScreencast')
            } finally {
              if (video) {
                monitor.recording = await video.finish()
                row.video = filename
              }
            }
          } finally {
            stopped = true
            await pump
            await space.close()
            monitor.closed = true
          }
          if (fatal) row.errors.push(fatal.message)
        },
      }
    },
  }
}
