import { chromium } from 'playwright-core'
import { performStep } from './executor.mjs'

function loopback(endpoint, protocol) {
  const url = new URL(endpoint)
  if (url.protocol !== protocol || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash) {
    throw Error('CDP requires a loopback ' + protocol + ' endpoint without credentials, query or fragment')
  }
  return url
}

// Playwright's URL transport follows redirects. Validate discovery separately
// and use Node's redirect-rejecting WebSocket for the actual CDP transport.
async function connect(endpoint) {
  const discovery = loopback(endpoint, 'http:')
  discovery.pathname = discovery.pathname.replace(/\/$/, '') + '/json/version'
  const response = await fetch(discovery, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!response.ok) throw Error('CDP discovery HTTP ' + response.status)
  const ws = loopback((await response.json()).webSocketDebuggerUrl, 'ws:')
  if (ws.port !== discovery.port) throw Error('CDP discovery changed port')
  const socket = new WebSocket(ws)
  const transport = {
    send: message => socket.send(JSON.stringify(message)),
    close: () => socket.close(),
  }
  socket.onmessage = event => {
    try {
      transport.onmessage(JSON.parse(event.data))
    } catch {
      socket.close()
    }
  }
  socket.onclose = () => transport.onclose?.()
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('CDP WebSocket timed out')), 5000)
      socket.onopen = () => { clearTimeout(timer); resolve() }
      socket.onerror = () => { clearTimeout(timer); reject(Error('CDP WebSocket failed')) }
    })
    return await chromium.connectOverCDP(transport, { timeout: 10000, noDefaults: true })
  } catch (error) {
    socket.close()
    throw error
  }
}

async function read(page) {
  const fields = await page.locator('body').evaluate(body => {
    const fields = Object.create(null)
    for (const el of body.querySelectorAll('input, textarea, select, [contenteditable=true]')) {
      if (!el.checkVisibility() || ['password', 'hidden', 'file'].includes(el.type)) continue
      const name = el.getAttribute('aria-label') || el.labels?.[0]?.textContent.trim() || el.name || el.id || el.placeholder
      if (!name) continue
      if (name in fields) throw Error('Ambiguous field')
      fields[name] = ['checkbox', 'radio'].includes(el.type) ? String(el.checked) : el.value ?? el.innerText
    }
    return fields
  })
  return { hasA11y: true, fields, text: await page.locator('body').innerText(), aria: await page.locator('body').ariaSnapshot() }
}

// Attach to an existing page only. Never activate a tab or close the owning app.
export async function openCdpWindow({ endpoint, title, url, titlePattern, uploadRoot }) {
  if (!title && !url && !titlePattern) throw Error('Specify a CDP title, titlePattern or URL')
  const pattern = titlePattern && new RegExp(titlePattern)
  if (pattern?.global || pattern?.sticky) throw Error('Stateful CDP title patterns are unsupported')
  const browser = await connect(endpoint)
  async function unique() {
    const matches = []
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
    const page = await unique()
    page.setDefaultTimeout(4000)
    async function checked() {
      if (await unique() !== page) throw Error('CDP window changed')
      return page
    }
    return {
      read: async () => read(await checked()),
      perform: async step => ({ ...await performStep(await checked(), step, { uploadRoot }), track: 'cdp', decision: 'dispatched' }),
      close: () => browser.close(),
    }
  } catch (error) {
    await browser.close()
    throw error
  }
}
