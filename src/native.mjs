import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const ROUTING_MODES = new Set(['tiered', 'semantic', 'vision'])

function windowsScript(name) {
  const path = fileURLToPath(new URL(name, import.meta.url))
  return process.platform === 'linux'
    ? execFileSync('wslpath', ['-w', path], { encoding: 'utf8' }).trim()
    : path
}

function openOverlay() {
  try {
    const child = spawn('python.exe', ['-B', windowsScript('win32_build.py')], {
      stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true,
    })
    child.on('error', () => {})
    child.stdin.on('error', () => {})
    return {
      emit(event) {
        if (child.stdin.writable && !child.stdin.writableNeedDrain) child.stdin.write(JSON.stringify(event) + '\n')
      },
      close() { child.stdin.end() },
    }
  } catch {
    // An optional display process must never block the native worker.
    return null
  }
}

function validateRouting(routing, locate) {
  if (!ROUTING_MODES.has(routing)) throw Error('Unknown native routing mode')
  if (routing === 'vision' && !locate) throw Error('Vision routing requires a locator')
}

export function openNativeWindow({
  pid = 0, title = '', titlePattern = '', processName = '', locate, routing = 'tiered',
  platform = 'x11', overlay = false, trace = [],
}) {
  validateRouting(routing, locate)
  if (!['x11', 'win32'].includes(platform)) throw Error('Unknown native platform')
  if (titlePattern instanceof RegExp) {
    if (/[^ims]/.test(titlePattern.flags)) throw Error('Unsupported native titlePattern flags')
    titlePattern = (titlePattern.flags ? '(?' + titlePattern.flags + ')' : '') + titlePattern.source
  }
  if (!Number.isSafeInteger(pid) || pid < 0 || (!pid && !processName && !title && !titlePattern) ||
      [title, titlePattern, processName].some(v => typeof v !== 'string' || v.includes('\0')) ||
      /[\\/]/.test(processName)) throw Error('Invalid native window selector')
  const windows = platform === 'win32'
  const script = windows ? windowsScript('native_win32.py') : fileURLToPath(new URL('native_x11.py', import.meta.url))
  const worker = spawn(windows ? 'python.exe' : '/usr/bin/python3', ['-B', script, String(pid), title, titlePattern, processName],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: windows })
  const display = windows && overlay ? openOverlay() : null
  const controller = new AbortController()
  const { signal } = controller
  let pending
  function stop(error) {
    if (signal.aborted) return
    error.code ??= 'ENV_BLOCKED'
    controller.abort(error)
    pending?.reject(error)
    display?.close()
    worker.stdin.end()
    if (worker.exitCode === null && worker.signalCode === null) {
      const timer = setTimeout(() => worker.kill('SIGKILL'), 2000)
      timer.unref()
      worker.once('close', () => clearTimeout(timer))
    }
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
      else if (result.error) stop(Error(result.error))
      else pending.resolve(result)
    } catch (error) {
      stop(error)
    }
  })
  async function request(command, args = {}) {
    signal.throwIfAborted()
    if (pending) throw Error('Concurrent native request')
    const timer = setTimeout(() => {
      stop(Error('Native worker timed out during ' + command))
      worker.kill('SIGKILL')
    }, 10000)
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
    perform: windowPerformer({ request, locate, routing, trace, signal, emitOverlay: display?.emit }),
    async close() {
      stop(Error('Native session closed'))
      await closed
    },
  }
}

// Tiered router (Tier 1 semantic fast path -> Tier 2 vision slow path).
// Never repeat an action after uncertain delivery; only a pre-dispatch stale frame retries once.
export function windowPerformer({ request, locate, routing = 'tiered', trace = [], signal, emitOverlay }) {
  validateRouting(routing, locate)
  function emit(event, data) {
    try {
      emitOverlay?.({ event, ...data })?.catch?.(() => {})
    } catch {
      // A failed visual effect must not cause a retry of a delivered action.
    }
  }
  function bind(rect) {
    if (rect) emit('bind', { rect })
  }
  signal?.addEventListener('abort', () => {
    if (signal.reason?.message === 'User takeover') emit('takeover')
  }, { once: true })
  let busy = false
  return async ({ op, target, value }) => {
    if (busy) throw Error('Previous action pending')
    if (!['click', 'fill'].includes(op) || !target) throw Error('Unsupported native action')
    signal?.throwIfAborted()
    busy = true
    function feedback({ box, windowRect }, tier, point) {
      bind(windowRect)
      if (!box && !point) return
      const x = point?.x ?? Math.round(box[0] + box[2] / 2)
      const y = point?.y ?? Math.round(box[1] + box[3] / 2)
      const label = (op === 'fill' ? 'Fill ' : 'Click ') + target
      emit('move', { x, y, box, tier, label })
      emit(op, { x, y, box })
    }
    try {
      if (routing !== 'vision') {
        const fast = { op, target, route: routing, tier: 1, attempt: 1, decision: 'blocked' }
        trace.push(fast)
        emit('locate', { tier: 1, op, target })
        const result = await request('act_semantic', { op, target, value: op === 'fill' ? value : undefined })
        Object.assign(fast, result)
        if (result.decision === 'dispatched') {
          feedback(result, 1)
          return fast
        }
        bind(result.windowRect)
        if (result.decision !== 'fallback' || routing === 'semantic' || !locate) {
          throw Error(result.reason || 'Semantic action unavailable')
        }
      }
      for (let attempt = 1; attempt <= 2; attempt++) {
        const event = { op, target, route: routing, tier: 2, attempt, decision: 'blocked' }
        trace.push(event)
        const { png, captureMs, ...frame } = await request('prepare', { op, target })
        bind(frame.windowRect)
        emit('locate', { tier: 2, op, target })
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
        if (result.decision === 'stale') {
          bind(result.windowRect)
          emit('stale', { reason: result.reason })
          continue
        }
        if (result.decision !== 'dispatched') throw Error(result.reason || 'Native action unconfirmed')
        feedback(result, 2, point)
        return event
      }
      throw Error('Native window repeatedly changed')
    } finally {
      emit('done')
      busy = false
    }
  }
}
