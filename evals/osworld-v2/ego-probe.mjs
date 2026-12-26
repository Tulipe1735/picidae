import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createEgoExecutor } from '../../src/ego.ts'

const [path, target] = process.argv.slice(2)
const root = 'https://preview.invalid'
const dir = mkdtempSync(join(tmpdir(), 'picidae-evidence-'))
const pending = new Map()
const lines = createInterface({ input: process.stdin })
lines.on('line', line => {
  const { id, ...response } = JSON.parse(line)
  pending.get(id)?.resolve(response)
  pending.delete(id)
})
lines.on('close', () => {
  for (const waiter of pending.values()) waiter.reject(Error('Guest disconnected'))
})
let seq = 0
const send = data => process.stdout.write(JSON.stringify(data) + '\n')
const site = {
  host: root,
  router: () => async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== root || req.method() !== 'GET' || seq >= 64) return route.abort()
    const id = ++seq
    const waiter = Promise.withResolvers()
    pending.set(id, waiter)
    send({ id, path: url.pathname + url.search })
    const result = await waiter.promise
    if (result.error) throw Error(result.error)
    await route.fulfill({ status: result.status, contentType: result.type, body: Buffer.from(result.body, 'base64') })
  },
}
const executor = await createEgoExecutor({ height: 1080 })
const row = { requests: [], startup: [], errors: [], consoleErrors: [] }
const session = await executor.open({ site, row, width: 1920 })
try {
  const frames = []
  async function capture(phase) {
    await session.settle()
    const text = (await session.text()).slice(0, 5000)
    const image = (await session.screenshot(join(dir, phase + '.png'))).toString('base64')
    frames.push({ phase, text, image, path: session.path() })
  }
  await session.goto(new URL(path, root).href)
  await capture('open')
  if (target) {
    await session.perform({ op: 'click', target })
    await capture('details')
  }
  await session.reload()
  await capture('reload')
  if (row.errors.length) throw Error('Incomplete ego page: ' + row.errors[0])
  send({ frames, version: executor.version })
} finally {
  lines.close()
  process.stdin.pause()
  await session.close()
  await executor.close()
  rmSync(dir, { recursive: true, force: true })
}
