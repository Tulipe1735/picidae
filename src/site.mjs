import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, sep, extname } from 'node:path'
import { createHash } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'

const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.jpg': 'image/jpeg', '.webp': 'image/webp' }
const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]'])

function pathMatches(pattern, pathname) {
  if (pattern.endsWith('*')) return pathname.startsWith(pattern.slice(0, -1))
  return pathname === pattern
}

export function loadMocks(file) {
  if (!file) return { rules: [], storage: null, hash: null }
  const raw = readFileSync(file)
  const parsed = JSON.parse(raw)
  const list = Array.isArray(parsed) ? parsed : parsed?.routes
  const storage = Array.isArray(parsed) ? null : (parsed?.storage || null)
  if (!Array.isArray(list)) throw Error('Mocks file must be a JSON array or { storage?, routes: [...] }')
  const rules = list.map((r, i) => {
    if (!r || typeof r.path !== 'string' || !r.path.startsWith('/')) {
      throw Error(`Mock rule #${i} requires a leading-slash path`)
    }
    const status = r.status ?? 200
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      throw Error(`Mock rule #${i} has invalid HTTP status`)
    }
    return {
      method: r.method ? String(r.method).toUpperCase() : null,
      path: r.path,
      status,
      json: r.json,
      body: r.body,
      headers: r.headers,
      match: r.match || null,
      once: Boolean(r.once),
      delayMs: Number(r.delayMs || 0),
    }
  })
  return { rules, storage, hash: createHash('sha256').update(raw).digest('hex') }
}

function matchMock(rules, used, req, url) {
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i]
    if (r.once && used.has(i)) continue
    if (r.method && r.method !== req.method()) continue
    if (!pathMatches(r.path, url.pathname)) continue
    if (r.match?.query) {
      const ok = Object.entries(r.match.query).every(([k, v]) => url.searchParams.get(k) === String(v))
      if (!ok) continue
    }
    if (r.match?.bodyIncludes) {
      const payload = typeof req.postData === 'function' ? (req.postData() || '') : ''
      if (!payload.includes(r.match.bodyIncludes)) continue
    }
    if (r.once) used.add(i)
    return r
  }
  return null
}

function isNextFrameworkGet(req, url) {
  if (req.method() !== 'GET') return false
  if (url.pathname.startsWith('/_next/')) return true
  if (url.searchParams.has('_rsc')) return true
  const headers = typeof req.headers === 'function' ? (req.headers() || {}) : {}
  return headers['next-router-prefetch'] === '1' || headers['rsc'] === '1'
}

export function makeSite({ dist, origin, local, entries = [], hashes = {}, mocks }) {
  const modes = [Boolean(dist), Boolean(origin), Boolean(local)].filter(Boolean).length
  if (modes !== 1) throw Error('Choose exactly one of --dist, --origin, or --local')
  if (origin && (new URL(origin).origin !== origin || !origin.startsWith('https://') || !entries.length)) {
    throw Error('Live mode needs an HTTPS origin and explicitly allowed entry paths')
  }
  let bypass = null
  if (local) {
    const parsed = new URL(local)
    if (parsed.origin !== local || parsed.protocol !== 'http:' || !loopbackHosts.has(parsed.hostname)) {
      throw Error('--local requires an HTTP loopback origin (e.g. http://127.0.0.1:3000)')
    }
    bypass = parsed.hostname
  }
  if (mocks && !dist) throw Error('--mocks is only allowed with --dist local builds')

  const mockSpec = loadMocks(mocks)
  const root = dist && realpathSync(dist)
  const host = origin || local || 'https://preview.invalid'
  const cache = new Map()
  const assets = {}

  async function load(path, document) {
    let body
    if (dist) {
      let file = join(root, path)
      if (document && !extname(path)) {
        const entry = join(root, path.split('/')[1] + '.html')
        file = existsSync(entry) ? entry : join(root, 'index.html')
      }
      if (!realpathSync(file).startsWith(root + sep)) throw Error('Outside static root')
      body = await readFile(file)
    } else {
      for (let i = 0; ; i++) {
        try {
          const response = await fetch(host + path, { redirect: 'error', signal: AbortSignal.timeout(20000) })
          if (!response.ok) throw Error('HTTP ' + response.status)
          body = Buffer.from(await response.arrayBuffer())
          break
        } catch (e) {
          if (i >= 2) throw e
          await wait(500 * (i + 1))
        }
      }
    }
    const hash = createHash('sha256').update(body).digest('hex')
    assets[path] = hash
    if (hashes[path] && hashes[path] !== hash) throw Error('Unexpected build at ' + path)
    return { body, contentType: document ? mime['.html'] : mime[extname(path)] }
  }

  async function attach(context, log) {
    // Per-session consumption tracker so `once: true` rules reset cleanly across viewports/cases.
    const usedMocks = new Set()
    if (mockSpec.storage && typeof context.addInitScript === 'function') {
      await context.addInitScript(seed => {
        for (const [k, v] of Object.entries(seed.session || {})) {
          window.sessionStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))
        }
        for (const [k, v] of Object.entries(seed.local || {})) {
          window.localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))
        }
      }, mockSpec.storage)
    }
    await context.routeWebSocket('**/*', socket => {
      if (local) {
        const wsUrl = new URL(socket.url())
        const localUrl = new URL(local)
        if (wsUrl.host === localUrl.host && wsUrl.pathname.startsWith('/_next/')) {
          socket.connectToServer()
          return
        }
      }
      log.errors.push('WebSocket blocked')
      return socket.close()
    })
    await context.route('**/*', async route => {
      const req = route.request()
      const url = new URL(req.url())
      const path = url.pathname
      const type = req.resourceType()
      try {
        if (local) {
          if (url.origin !== host) throw Error('Blocked external origin ' + url.origin + path)
          const isApiOrMutation = req.method() !== 'GET' ||
            (['fetch', 'xhr', 'ping', 'eventsource'].includes(type) && !isNextFrameworkGet(req, url))
          if (isApiOrMutation) {
            log[log.started ? 'requests' : 'startup'].push(req.method() + ' ' + path)
          }
          return await route.continue()
        }
        if (['fetch', 'xhr', 'ping', 'eventsource'].includes(type) || req.method() !== 'GET') {
          const request = req.method() + ' ' + (url.origin === host ? '' : url.origin) + path
          log[log.started ? 'requests' : 'startup'].push(request)
          const mock = matchMock(mockSpec.rules, usedMocks, req, url)
          if (mock) {
            if (mock.delayMs > 0) await wait(mock.delayMs)
            const response = { status: mock.status, headers: mock.headers }
            if (mock.json !== undefined) response.json = mock.json
            else response.body = mock.body ?? ''
            return await route.fulfill(response)
          }
          return await route.fulfill({ status: 401, json: { message: 'Offline' } })
        }
        const document = type === 'document'
        const allowed = document ? dist || entries.includes(path)
          : mime[extname(path)] && extname(path) !== '.html' &&
            (dist || /^\/(?:assets|icons)\/[\w./-]+$/.test(path) || path === '/favicon.ico')
        if (url.origin !== host || !allowed || path.startsWith('//')) throw Error('Blocked resource ' + type + ' ' + path)
        if (!cache.has(path)) cache.set(path, load(path, document))
        return await route.fulfill(await cache.get(path))
      } catch (e) {
        log.errors.push(e.message)
        return route.abort()
      }
    })
  }
  return { host, assets, bypass, mocksHash: mockSpec.hash, attach }
}
