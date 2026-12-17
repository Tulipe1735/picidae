import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const ROUTING_MODES = new Set(['tiered', 'semantic', 'vision'])

export function openNativeWindow({ pid, title, locate, routing = 'tiered', trace = [] }) {
  const worker = spawn('/usr/bin/python3', ['-B', fileURLToPath(new URL('native_x11.py', import.meta.url)),
    String(pid), title], { stdio: ['pipe', 'pipe', 'inherit'] })
  const controller = new AbortController()
  const { signal } = controller
  let pending
  function stop(error) {
    controller.abort(error)
    pending?.reject(error)
  }
  const closed = new Promise(resolve => worker.once('close', () => {
    stop(Error('Native worker stopped'))
    resolve()
  }))
  worker.on('error', stop)
  worker.stdin.on('error', stop)
  createInterface({ input: worker.stdout }).on('line', line => {
    try {
      const result = JSON.parse(line)
      if (result.interrupted) stop(Error(result.interrupted))
      else if (result.error) pending.reject(Error(result.error))
      else pending.resolve(result)
    } catch (error) {
      stop(error)
    }
  })
  async function request(command, args = {}) {
    signal.throwIfAborted()
    if (pending) throw Error('Concurrent native request')
    const timer = setTimeout(() => worker.kill(), 10000)
    try {
      return await new Promise((resolve, reject) => {
        pending = { resolve, reject }
        worker.stdin.write(JSON.stringify({ command, ...args }) + '\n')
      })
    } finally {
      clearTimeout(timer)
      pending = null
    }
  }
  return {
    read: () => request('read'),
    perform: windowPerformer({ request, locate, routing, trace, signal }),
    async close() {
      worker.stdin.end()
      await closed
    },
  }
}

// Tiered router (Tier 1 semantic fast path -> Tier 2 vision slow path).
// Never repeat an action after uncertain delivery; only a pre-dispatch stale frame retries once.
export function windowPerformer({ request, locate, routing = 'tiered', trace = [], signal }) {
  if (!ROUTING_MODES.has(routing)) throw Error('Unknown native routing mode')
  if (routing === 'vision' && !locate) throw Error('Vision routing requires a locator')
  let busy = false
  return async ({ op, target, value }) => {
    if (busy) throw Error('Previous action pending')
    if (!['click', 'fill'].includes(op) || !target) throw Error('Unsupported native action')
    busy = true
    try {
      if (routing !== 'vision') {
        const fast = { op, target, route: routing, tier: 1, attempt: 1, decision: 'blocked' }
        trace.push(fast)
        const result = await request('act_semantic', { op, target, value: op === 'fill' ? value : undefined })
        Object.assign(fast, result)
        if (result.decision === 'dispatched') return fast
        if (result.decision !== 'fallback' || routing === 'semantic' || !locate) {
          throw Error(result.reason || 'Semantic action unavailable')
        }
      }
      for (let attempt = 1; attempt <= 2; attempt++) {
        const event = { op, target, route: routing, tier: 2, attempt, decision: 'blocked' }
        trace.push(event)
        const { png, captureMs, ...frame } = await request('prepare', { op, target })
        event.frame = frame
        if (captureMs !== undefined) event.captureMs = captureMs
        const { width, height } = frame
        const start = performance.now()
        let point
        try {
          point = await locate({ op, target, width, height, png: Buffer.from(png, 'base64'), signal })
        } finally {
          event.modelMs = Math.round(performance.now() - start)
        }
        signal?.throwIfAborted()
        event.point = point
        if (point.status !== 'visible' || !Number.isInteger(point.x) || !Number.isInteger(point.y) ||
            point.x < 0 || point.x >= width || point.y < 0 || point.y >= height) {
          throw Error('Invalid visual target')
        }
        const result = await request('commit', { seq: frame.seq, point, value: op === 'fill' ? value : undefined })
        Object.assign(event, result)
        if (result.decision === 'stale') continue
        if (result.decision !== 'dispatched') throw Error(result.reason || 'Native action unconfirmed')
        return event
      }
      throw Error('Native window repeatedly changed')
    } finally {
      busy = false
    }
  }
}
