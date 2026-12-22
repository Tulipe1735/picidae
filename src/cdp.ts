import type { Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { performStep } from './executor.ts'
import type { NativePlatform, NativeSession } from './native.ts'
import { openNativeWindow } from './native.ts'
import type { PlanStep } from './schemas.ts'

export interface CdpTakeoverGuard {
  check: () => Promise<void> | void
  close?: () => Promise<void> | void
}

export interface CdpWindowOptions {
  endpoint: string
  title?: string
  url?: string
  titlePattern?: string
  uploadRoot?: string
  takeoverGuard?: boolean
  platform?: NativePlatform
  guard?: CdpTakeoverGuard
}

export interface CdpSession {
  read: () => Promise<{ hasA11y: boolean; fields: Record<string, string>; text: string; aria: string }>
  perform: (step: PlanStep) => Promise<Record<string, unknown>>
  close: () => Promise<void>
}

function loopback(endpoint: string, protocol: string): URL {
  const url = new URL(endpoint)
  if (
    url.protocol !== protocol ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw Error('CDP requires a loopback ' + protocol + ' endpoint without credentials, query or fragment')
  }
  return url
}

// Playwright's URL transport follows redirects. Validate discovery separately
// and use Node's redirect-rejecting WebSocket for the actual CDP transport.
async function connect(endpoint: string) {
  const discovery = loopback(endpoint, 'http:')
  discovery.pathname = discovery.pathname.replace(/\/$/, '') + '/json/version'
  const response = await fetch(discovery, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!response.ok) throw Error('CDP discovery HTTP ' + response.status)
  const payload = (await response.json()) as { webSocketDebuggerUrl: string }
  const ws = loopback(payload.webSocketDebuggerUrl, 'ws:')
  if (ws.port !== discovery.port) throw Error('CDP discovery changed port')
  const socket = new WebSocket(ws)
  const transport: {
    send: (message: unknown) => void
    close: () => void
    onmessage?: (message: unknown) => void
    onclose?: () => void
  } = {
    send: message => socket.send(JSON.stringify(message)),
    close: () => socket.close(),
  }
  socket.onmessage = event => {
    try {
      transport.onmessage?.(JSON.parse(String(event.data)))
    } catch {
      socket.close()
    }
  }
  socket.onclose = () => transport.onclose?.()
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('CDP WebSocket timed out')), 5000)
      socket.onopen = () => {
        clearTimeout(timer)
        resolve()
      }
      socket.onerror = () => {
        clearTimeout(timer)
        reject(Error('CDP WebSocket failed'))
      }
    })
    return await (chromium.connectOverCDP as any)(transport, { timeout: 10000, noDefaults: true })
  } catch (error) {
    socket.close()
    throw error
  }
}

async function read(page: Page) {
  const fields = await page.locator('body').evaluate(body => {
    const out: Record<string, string> = Object.create(null)
    for (const el of body.querySelectorAll('input, textarea, select, [contenteditable=true]') as NodeListOf<any>) {
      if (!el.checkVisibility() || ['password', 'hidden', 'file'].includes(el.type)) continue
      const name =
        el.getAttribute('aria-label') || el.labels?.[0]?.textContent?.trim() || el.name || el.id || el.placeholder
      if (!name) continue
      if (name in out) throw Error('Ambiguous field')
      out[name] = ['checkbox', 'radio'].includes(el.type) ? String(el.checked) : (el.value ?? el.innerText)
    }
    return out
  })
  return {
    hasA11y: true,
    fields,
    text: await page.locator('body').innerText(),
    aria: await page.locator('body').ariaSnapshot(),
  }
}

// Attach to an existing page only. Never activate a tab or close the owning app.
export async function openCdpWindow({
  endpoint,
  title,
  url,
  titlePattern,
  uploadRoot,
  takeoverGuard = false,
  platform,
  guard,
}: CdpWindowOptions): Promise<CdpSession> {
  if (!title && !url && !titlePattern) throw Error('Specify a CDP title, titlePattern or URL')
  const pattern = titlePattern ? new RegExp(titlePattern) : null
  if (pattern?.global || pattern?.sticky) throw Error('Stateful CDP title patterns are unsupported')
  const browser = await connect(endpoint)
  let nativeGuard: NativeSession | null = null
  let closing: Promise<void> | undefined
  async function release() {
    try {
      await nativeGuard?.close()
    } finally {
      try {
        await guard?.close?.()
      } finally {
        // connectOverCDP owns only this transport. Preserve the attached app and tabs.
        await browser.close()
      }
    }
  }
  const close = () => (closing ??= release())
  async function unique(): Promise<Page> {
    const matches: Page[] = []
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        if (url && page.url() !== url) continue
        const name = await page.title()
        if ((!title || name === title) && (!pattern || pattern.test(name))) matches.push(page)
      }
    }
    if (matches.length !== 1) throw Error('Missing or ambiguous CDP target')
    return matches[0]
  }
  try {
    if (takeoverGuard && !guard && (title || titlePattern)) {
      nativeGuard = openNativeWindow({ title: title || '', titlePattern: titlePattern || '', platform })
    }
    const page = await unique()
    page.setDefaultTimeout(4000)
    async function checked(): Promise<Page> {
      if ((await unique()) !== page) throw Error('CDP window changed')
      return page
    }
    async function checkTakeover(): Promise<void> {
      if (guard) await guard.check()
      if (nativeGuard) await nativeGuard.read()
    }
    return {
      read: async () => read(await checked()),
      perform: async step => {
        const active = await checked()
        await checkTakeover()
        return {
          ...(await performStep(active, step, { uploadRoot })),
          track: 'cdp',
          decision: 'dispatched',
        }
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
