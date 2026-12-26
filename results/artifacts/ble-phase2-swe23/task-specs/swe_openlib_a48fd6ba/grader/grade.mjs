import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const wsDir = resolve(process.argv[2])
const outJson = resolve(process.argv[4])
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' }
const server = createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0]
  const filePath = join(wsDir, cleanUrl === '/' ? 'index.html' : cleanUrl)
  if (!existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' })
  res.end(readFileSync(filePath))
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const port = server.address().port
const browser = await chromium.launch({ headless: true, channel: 'chrome' })

let score = 0
try {
  const page = await browser.newPage()
  await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'domcontentloaded' })
  await page.click('#run-search-btn')
  // Official test checks dict/Map lookup (get or property) without testing template attribute access
  const ok = await page.evaluate(() => {
    const d = window.__searchDocs[0]
    const title = d instanceof Map ? d.get('title') : d?.title
    return title === 'Dune'
  })
  if (ok) score = 1.0
} finally { await browser.close(); server.close() }
const result = { osworld_v21_score: score }
writeFileSync(outJson, JSON.stringify(result, null, 2))
process.stdout.write(JSON.stringify(result, null, 2))
