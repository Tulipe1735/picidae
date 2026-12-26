import { join } from 'node:path'
import { chromium } from 'playwright-core'
import type { ActiveEvidence } from './active-probes.ts'
import type { Binding } from './task-program.ts'

export class MissingSession extends Error {}

function localPage(href: string) {
  const url = new URL(href)
  return (
    url.protocol === 'http:' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname) &&
    Number(url.port) >= 1024 &&
    !['5000', '9222', '1337'].includes(url.port) &&
    !url.username &&
    !url.password
  )
}

// Operate on the tab in the reversible guest snapshot. Session storage belongs
// to that tab, so opening a new browser context would change the experiment.
export async function probeGuestTab(binding: Binding, port: number | undefined, dir: string): Promise<ActiveEvidence> {
  if (!port || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw new MissingSession('No snapshot browser endpoint')
  const key = binding.target.match(/^(sessionStorage|localStorage):([a-zA-Z0-9_.-]{1,80})$/)
  if (binding.target && (!key || /pass|secret|token|auth|cookie|credential|sessionid|api.?key/i.test(key[2])))
    throw Error('Unsupported storage selector')
  const base = '127.0.0.1:' + port
  const info = await fetch('http://' + base + '/json/version', { redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (!info.ok) throw new MissingSession('Guest browser unavailable')
  const path = new URL((await info.json()).webSocketDebuggerUrl).pathname
  if (!/^\/devtools\/browser\/[\w-]+$/.test(path)) throw Error('Unexpected guest endpoint')
  const browser = await chromium.connectOverCDP('ws://' + base + path, { timeout: 10000 })
  try {
    const pages = browser
      .contexts()
      .flatMap(c => c.pages())
      .filter(p => localPage(p.url()) && (binding.resource === 'current' || p.url() === binding.resource))
    if (pages.length !== 1) throw new MissingSession('Missing or ambiguous delivered browser tab')
    const page = pages[0]
    const url = new URL(page.url())
    const cdp = await page.context().newCDPSession(page)
    const screenshots: string[] = []
    const capture = async (phase: string) => {
      if (new URL(page.url()).origin !== url.origin) throw new MissingSession('Origin changed during probe')
      const frame: Record<string, unknown> = {
        phase,
        path: new URL(page.url()).pathname,
        text: (await page.locator('body').innerText({ timeout: 5000 })).slice(0, 10000),
      }
      if (key) {
        const { entries } = await cdp.send('DOMStorage.getDOMStorageItems', {
          storageId: { securityOrigin: url.origin, isLocalStorage: key[1] === 'localStorage' },
        })
        const value = entries.find(([name]) => name === key[2])?.[1]
        if (value !== undefined && value.length <= 65536) {
          let decoded: unknown = value
          try {
            decoded = JSON.parse(value)
          } catch {}
          frame[key[1]] = { [key[2]]: decoded }
        }
      }
      const image = join(dir, 'guest-tab-' + phase + '.png')
      await page.screenshot({ path: image, timeout: 8000 })
      screenshots.push(image)
      return frame
    }
    const open = await capture('open')
    await page.reload({ waitUntil: 'load', timeout: 15000 })
    const reload = await capture('reload')
    return {
      backend: 'guest-tab',
      action: 'Observe delivered tab and reload within snapshot',
      observations: { profile: 'delivered guest tab', frames: [open, reload] },
      screenshots,
    }
  } finally {
    await browser.close()
  }
}
