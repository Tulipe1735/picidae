import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { LocateInput, LocateResult } from './grounding.ts'
import type { NativePoint, PlanStep, TraceEntry } from './schemas.ts'

const ROUTING_MODES = new Set(['tiered', 'semantic', 'vision'])
const SRC_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = dirname(SRC_DIR)

export type NativePlatform = 'x11' | 'win32' | 'macos'
export type NativeRouting = 'tiered' | 'semantic' | 'vision'
export type NativeAxMode = 'standard' | 'swiftui' | 'electron'
export type NativeLocateFn = (input: LocateInput) => Promise<NativePoint | LocateResult>

export function parseAxMode(mode: unknown = 'standard'): NativeAxMode {
  if (mode === 'standard' || mode === 'swiftui' || mode === 'electron') return mode
  throw Error('Invalid --ax-mode. Expected standard, swiftui or electron')
}

export function nativePlatform(host: NodeJS.Platform = process.platform): NativePlatform {
  if (host === 'darwin') return 'macos'
  return host === 'win32' ? 'win32' : 'x11'
}

export interface OverlayController {
  closed?: Promise<void>
  emit: (event: Record<string, unknown>) => void
  close: () => void
}

export interface NativeWindowOptions {
  pid?: number
  title?: string
  titlePattern?: string | RegExp
  processName?: string
  locate?: NativeLocateFn | null
  routing?: NativeRouting | string
  platform?: NativePlatform | string
  axMode?: NativeAxMode
  overlay?: boolean
  trace?: TraceEntry[]
}

export interface NativeSession {
  backend: 'rust'
  readonly signal: AbortSignal
  readonly workerPid?: number
  readonly workerExit?: () => { code: number | null; signal: NodeJS.Signals | null; atNs?: string }
  cancel?: (reason: Error) => void
  read: () => Promise<{ hasA11y: boolean; fields: Record<string, string>; text: string }>
  inspectAx?: (limit?: number) => Promise<Record<string, unknown>>
  perform: (step: PlanStep) => Promise<TraceEntry>
  close: () => Promise<void>
}

export function findRustNativeBinary(platform: NativePlatform = nativePlatform()): string | null {
  const envOverride = process.env.PICIDAE_NATIVE_BIN
  if (envOverride && existsSync(envOverride)) return envOverride
  // Linux 和 macOS 的文件名相同，普通构建目录只能用于当前主机。WSL 可启动 Windows 交叉编译产物。
  if (platform !== 'win32' && platform !== nativePlatform()) return null
  const binName = platform === 'win32' ? 'picidae-native.exe' : 'picidae-native'
  const target = join(REPO_ROOT, 'crates', 'picidae-native', 'target')
  const triples =
    platform === 'win32'
      ? ['x86_64-pc-windows-gnu', 'x86_64-pc-windows-msvc', '']
      : platform === 'macos'
        ? ['', process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin']
        : ['']
  for (const profile of ['release', 'debug']) {
    for (const triple of triples) {
      const candidate = join(target, triple, profile, binName)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

function openOverlay(rustBin: string): OverlayController | null {
  try {
    const child = spawn(rustBin, ['overlay'], { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true })
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()))
    child.on('error', () => {})
    child.stdin.on('error', () => {})
    return {
      closed,
      emit(event) {
        if (child.stdin.writable && !child.stdin.writableNeedDrain) child.stdin.write(JSON.stringify(event) + '\n')
      },
      close() {
        child.stdin.end()
        const timer = setTimeout(() => child.kill(), 2000)
        timer.unref()
        void closed.then(() => clearTimeout(timer))
      },
    }
  } catch {
    // An optional display process must never block the native worker.
    return null
  }
}

function validateRouting(routing: string, locate?: NativeLocateFn | null) {
  if (!ROUTING_MODES.has(routing)) throw Error('Unknown native routing mode')
  if (routing === 'vision' && !locate) throw Error('Vision routing requires a locator')
}

export function openNativeWindow({
  pid = 0,
  title = '',
  titlePattern = '',
  processName = '',
  locate,
  routing = 'tiered',
  platform = nativePlatform(),
  axMode = 'standard',
  overlay = false,
  trace = [],
}: NativeWindowOptions): NativeSession {
  validateRouting(routing, locate)
  if (platform !== 'x11' && platform !== 'win32' && platform !== 'macos') throw Error('Unknown native platform')
  // 增强模式可能改变应用内焦点或启用辅助功能，必须由调用方显式指定进程。
  if (parseAxMode(axMode) !== 'standard') {
    if (platform !== 'macos') throw Error('--ax-mode swiftui/electron requires --platform macos')
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) {
      throw Error('--ax-mode swiftui/electron requires an explicit positive --pid')
    }
  }
  let patternStr = ''
  if (titlePattern instanceof RegExp) {
    if (/[^ims]/.test(titlePattern.flags)) throw Error('Unsupported native titlePattern flags')
    patternStr = (titlePattern.flags ? '(?' + titlePattern.flags + ')' : '') + titlePattern.source
  } else {
    patternStr = titlePattern
  }
  if (
    !Number.isSafeInteger(pid) ||
    pid < 0 ||
    (!pid && !processName && !title && !patternStr) ||
    [title, patternStr, processName].some(v => typeof v !== 'string' || v.includes('\0')) ||
    /[\\/]/.test(processName)
  ) {
    throw Error('Invalid native window selector')
  }
  const windows = platform === 'win32'
  const rustBin = findRustNativeBinary(platform)
  if (!rustBin) {
    throw Error(`Rust native binary not found for ${platform}. Run \`npm run native:build\` or set PICIDAE_NATIVE_BIN.`)
  }
  const worker = spawn(
    rustBin,
    [
      'worker',
      '--platform',
      platform,
      '--pid',
      String(pid),
      '--title',
      title,
      '--title-pattern',
      patternStr,
      '--process-name',
      processName,
      ...(axMode === 'standard' ? [] : ['--ax-mode', axMode]),
    ],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: windows },
  )
  const display = windows && overlay ? openOverlay(rustBin) : null
  const controller = new AbortController()
  const { signal } = controller
  let pending: { resolve: (value: any) => void; reject: (reason?: any) => void } | null = null

  function stop(error: Error & { code?: string }) {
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

  let exitedNs: string | undefined
  if (platform === 'macos')
    worker.once('exit', () => {
      exitedNs = String(process.hrtime.bigint())
    })
  const closed = new Promise<void>(resolve =>
    worker.once('close', () => {
      stop(Error('Native worker stopped'))
      resolve()
    }),
  )
  worker.on('error', stop)
  worker.stdin.on('error', stop)
  createInterface({ input: worker.stdout }).on('line', line => {
    try {
      const result = JSON.parse(line) as Record<string, any>
      if (result.interrupted) stop(Error(result.interrupted))
      else if (result.error) stop(Error(result.error))
      else pending?.resolve(result)
    } catch (error) {
      stop(error instanceof Error ? error : Error(String(error)))
    }
  })

  async function request(command: string, args: Record<string, unknown> = {}): Promise<any> {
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
    backend: 'rust',
    signal,
    read: () => request('read'),
    ...(platform === 'macos' && {
      workerPid: worker.pid,
      workerExit() {
        return { code: worker.exitCode, signal: worker.signalCode, atNs: exitedNs }
      },
      // 通知原生读线程锁存中止。正在执行的系统调用可能已经产生副作用。
      cancel: (reason: Error) => {
        if (signal.aborted) return
        if (worker.stdin.writable) worker.stdin.write(JSON.stringify({ command: 'cancel' }) + '\n')
        stop(reason)
      },
      inspectAx: async (limit?: number) => (await request('inspect_ax', { limit })).axTree,
    }),
    perform: windowPerformer({
      request,
      locate,
      routing,
      trace,
      signal,
      emitOverlay: display?.emit,
      discard: platform === 'macos' ? stop : undefined,
    }),
    async close() {
      stop(Error('Native session closed'))
      await Promise.all([closed, display?.closed])
    },
  }
}

export interface WindowPerformerOptions {
  request: (command: string, args?: Record<string, unknown>) => Promise<any>
  locate?: NativeLocateFn | null
  routing?: NativeRouting | string
  trace?: TraceEntry[]
  signal?: AbortSignal
  emitOverlay?: (event: Record<string, unknown>) => unknown
  discard?: (error: Error) => void
}

// Tiered router (Tier 1 semantic fast path -> Tier 2 vision slow path).
// Never repeat an action after uncertain delivery; only a pre-dispatch stale frame retries once.
export function windowPerformer({
  request,
  locate,
  routing = 'tiered',
  trace = [],
  signal,
  emitOverlay,
  discard,
}: WindowPerformerOptions): (step: PlanStep) => Promise<TraceEntry> {
  validateRouting(routing, locate)
  function emit(event: string, data?: Record<string, unknown>) {
    try {
      const maybe = emitOverlay?.({ event, ...data }) as { catch?: (fn: () => void) => void } | undefined
      maybe?.catch?.(() => {})
    } catch {
      // A failed visual effect must not cause a retry of a delivered action.
    }
  }
  function bind(rect?: number[]) {
    if (rect) emit('bind', { rect })
  }
  signal?.addEventListener(
    'abort',
    () => {
      if ((signal.reason as Error | undefined)?.message === 'User takeover') emit('takeover')
    },
    { once: true },
  )
  let busy = false
  let uncertainAx = false
  function checkDelivery(entry: TraceEntry) {
    // AX 的写操作超时仍可能生效。保留原始回执，禁止此会话再写入。
    if (entry.track === 'ax' && entry.delivery === 'uncertain') {
      uncertainAx = true
      throw Error('AX action outcome uncertain')
    }
  }
  return async ({ op, target, value }: PlanStep): Promise<TraceEntry> => {
    if (busy) throw Error('Previous action pending')
    if (!['click', 'fill'].includes(op) || !target) throw Error('Unsupported native action')
    signal?.throwIfAborted()
    if (uncertainAx) throw Error('AX action outcome uncertain')
    busy = true
    function feedback(
      { box, windowRect }: { box?: number[]; windowRect?: number[] },
      tier: number,
      point?: NativePoint,
    ) {
      bind(windowRect)
      if (!box && !point) return
      const x = point?.x ?? Math.round(box![0] + box![2] / 2)
      const y = point?.y ?? Math.round(box![1] + box![3] / 2)
      const label = (op === 'fill' ? 'Fill ' : 'Click ') + target
      emit('move', { x, y, box, tier, label })
      emit(op, { x, y, box })
    }
    try {
      if (routing !== 'vision') {
        const fast: TraceEntry = { op, target, route: routing, tier: 1, attempt: 1, decision: 'blocked' }
        trace.push(fast)
        emit('locate', { tier: 1, op, target })
        const result = await request('act_semantic', { op, target, value: op === 'fill' ? value : undefined })
        Object.assign(fast, result)
        checkDelivery(fast)
        if (result.decision === 'dispatched') {
          feedback(result, 1)
          return fast
        }
        bind(result.windowRect)
        if (result.decision !== 'fallback' || routing === 'semantic' || !locate) {
          if (result.track === 'ax') fast.decision = 'blocked'
          throw Error(result.reason || 'Semantic action unavailable')
        }
      }
      for (let attempt = 1; attempt <= 2; attempt++) {
        const event: TraceEntry = { op, target, route: routing, tier: 2, attempt, decision: 'blocked' }
        trace.push(event)
        const { png, captureMs, ...frame } = await request('prepare', { op, target }).catch(error => {
          event.reason = error.message
          throw error
        })
        bind(frame.windowRect)
        emit('locate', { tier: 2, op, target })
        event.frame = frame
        if (captureMs !== undefined) event.captureMs = captureMs
        const { width, height } = frame
        const start = performance.now()
        let point: NativePoint
        try {
          point = await locate!({ op, target, width, height, png: Buffer.from(png, 'base64'), signal })
          signal?.throwIfAborted()
        } catch (error) {
          const cause =
            signal?.aborted && signal.reason instanceof Error
              ? signal.reason
              : error instanceof Error
                ? error
                : Error(String(error))
          event.reason = cause.message
          discard?.(cause)
          throw cause
        } finally {
          event.modelMs = Math.round(performance.now() - start)
        }
        signal?.throwIfAborted()
        event.point = point
        if (
          point?.status !== 'visible' ||
          !Number.isInteger(point.x) ||
          !Number.isInteger(point.y) ||
          point.x < 0 ||
          point.x >= width ||
          point.y < 0 ||
          point.y >= height
        ) {
          const error = Error('Invalid visual target')
          event.reason = error.message
          discard?.(error)
          throw error
        }
        const submit = performance.now()
        const result = await request('commit', { seq: frame.seq, point, value: op === 'fill' ? value : undefined })
          .catch(error => {
            event.reason = error.message
            throw error
          })
          .finally(() => {
            event.requestMs = Math.round(performance.now() - submit)
          })
        Object.assign(event, result)
        checkDelivery(event)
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
