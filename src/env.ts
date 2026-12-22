import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export interface BlockedError extends Error {
  code: string
}

export interface StorageStateObject {
  cookies?: unknown[]
  origins?: unknown[]
  [key: string]: unknown
}

export interface EnvironmentOptions {
  signal?: AbortSignal
  startCommand?: string
  readyUrl?: string
  readyTimeoutMs?: number
  readyStatus?: number | ((status: number) => boolean)
  hookTimeoutMs?: number
  cwd?: string
  env?: NodeJS.ProcessEnv
  beforeHook?: string
  afterHook?: string
  storageState?: string | StorageStateObject
}

interface ProcOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  hookTimeoutMs: number
}

interface RunningProc {
  exited: Promise<string | number | null>
  kill: (signal?: NodeJS.Signals) => boolean | undefined
  failure: (reason: string) => BlockedError
  stop: () => Promise<void>
}

function blocked(message: string): BlockedError {
  return Object.assign(Error('ENV_BLOCKED ' + message), { code: 'ENV_BLOCKED' })
}

export function loadStorageState(
  storageState: string | StorageStateObject | undefined,
  cwd?: string,
): StorageStateObject | undefined {
  if (storageState === undefined) return undefined
  let state: unknown = storageState
  if (typeof state === 'string') {
    try {
      state = JSON.parse(readFileSync(resolve(cwd ?? '.', state), 'utf8'))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      // JSON syntax errors can include excerpts of secret cookies.
      throw blocked('Cannot load storageState (' + (code || 'invalid JSON') + ')')
    }
  }
  const obj = state as StorageStateObject
  if (
    !obj ||
    typeof obj !== 'object' ||
    Array.isArray(obj) ||
    !Array.isArray(obj.cookies ?? []) ||
    !Array.isArray(obj.origins ?? [])
  ) {
    throw blocked('Invalid storageState object')
  }
  return obj
}

const windows = process.platform === 'win32'

function start(command: string, { cwd, env }: Pick<ProcOptions, 'cwd' | 'env'>): RunningProc {
  const child = spawn(command, {
    cwd,
    env: { ...process.env, ...env },
    shell: true,
    windowsHide: true,
    detached: !windows,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let tail = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk: string) => {
      tail = (tail + chunk).slice(-4096)
    })
  }
  let treeError: BlockedError | undefined
  const exited = new Promise<string | number | null>(resolvePromise => {
    child.once('error', error => resolvePromise(error.message))
    child.once('exit', (code, signal) => resolvePromise(signal || code))
  })
  function kill(signal: NodeJS.Signals = 'SIGKILL'): boolean | undefined {
    if (!child.pid) return
    if (windows) {
      if (child.exitCode === null) {
        const result = spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {
          windowsHide: true,
          timeout: 5000,
        })
        if (result.status !== 0 && child.kill('SIGKILL')) {
          treeError = blocked('Windows taskkill failed to confirm tree cleanup')
        }
      }
      return
    }
    // A shell can exit before its children. Keep targeting the whole group.
    try {
      process.kill(-child.pid, signal)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }
  const onExit = () => {
    kill()
  }
  process.on('exit', onExit)
  return {
    exited,
    kill,
    failure: (reason: string) => blocked(reason + (tail ? '\n' + tail.trimEnd() : '')),
    async stop() {
      if (kill('SIGTERM')) {
        await delay(200)
        kill()
      }
      await exited
      process.off('exit', onExit)
      if (treeError) throw treeError
    },
  }
}

async function hook(name: string, command: string | undefined, options: ProcOptions, signal?: AbortSignal) {
  if (!command) return
  signal?.throwIfAborted()
  const proc = start(command, options)
  const timeout = AbortSignal.timeout(options.hookTimeoutMs)
  const cancel = AbortSignal.any([timeout, signal].filter((s): s is AbortSignal => Boolean(s)))
  const kill = () => {
    proc.kill()
  }
  cancel.addEventListener('abort', kill, { once: true })
  try {
    const code = await proc.exited
    signal?.throwIfAborted()
    if (timeout.aborted) throw proc.failure(name + ' timed out')
    if (code !== 0) throw proc.failure(name + ' exited with ' + code)
  } finally {
    cancel.removeEventListener('abort', kill)
    await proc.stop()
  }
}

async function waitReady(
  url: string,
  status: number | ((status: number) => boolean),
  timeoutMs: number,
  server: RunningProc | undefined,
  signal: AbortSignal,
) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const cancel = AbortSignal.any([timeout, signal])
  let last = 'no response'
  while (!cancel.aborted) {
    let response: Response | undefined
    try {
      response = await fetch(url, { signal: cancel, redirect: 'manual' })
    } catch (error) {
      const err = error as Error & { cause?: { code?: string } }
      last = err.cause?.code || err.message
    }
    if (response) {
      await response.body?.cancel()
      last = 'HTTP ' + response.status
      if (typeof status === 'function' ? status(response.status) : response.status === status) return
    }
    await delay(100, undefined, { signal: cancel }).catch(() => {})
  }
  signal.throwIfAborted()
  const reason = 'Readiness timed out after ' + timeoutMs + 'ms (' + last + ')'
  throw server ? server.failure(reason) : blocked(reason)
}

// One lifecycle per run. Hooks and startCommand are trusted operator shell commands.
export async function withEnvironment<T>(
  {
    signal: parentSignal,
    startCommand,
    readyUrl,
    readyTimeoutMs = 30000,
    readyStatus = (status: number) => status < 500,
    hookTimeoutMs = 30000,
    cwd,
    env,
    beforeHook,
    afterHook,
    storageState,
  }: EnvironmentOptions = {},
  run: (ctx: { storageState: StorageStateObject | undefined; signal: AbortSignal }) => Promise<T>,
): Promise<T> {
  if (typeof run !== 'function') throw TypeError('withEnvironment requires a callback')
  if (startCommand && !readyUrl) throw blocked('startCommand requires a readyUrl')
  if (readyUrl && (!URL.canParse(readyUrl) || !/^https?:$/.test(new URL(readyUrl).protocol))) {
    throw blocked('Invalid readyUrl')
  }
  for (const ms of [readyTimeoutMs, hookTimeoutMs]) {
    if (!Number.isInteger(ms) || ms < 1 || ms > 2147483647) throw blocked('Invalid environment timeout')
  }
  const options: ProcOptions = { cwd, env, hookTimeoutMs }
  const controller = new AbortController()
  const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal
  let server: RunningProc | undefined
  let interrupted: number | undefined
  let stopping = false
  const interrupt = (name: NodeJS.Signals) => {
    interrupted = name === 'SIGINT' ? 130 : 143
    controller.abort(blocked('Interrupted by ' + name))
  }
  if (!parentSignal) {
    process.on('SIGINT', interrupt)
    process.on('SIGTERM', interrupt)
  }
  try {
    await hook('beforeHook', beforeHook, options, signal)
    signal.throwIfAborted()
    const state = loadStorageState(storageState, cwd)
    if (startCommand) {
      server = start(startCommand, options)
      server.exited.then(code => {
        if (!stopping) controller.abort(server!.failure('Server exited with ' + code))
      })
    }
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    if (readyUrl) await Promise.race([waitReady(readyUrl, readyStatus, readyTimeoutMs, server, signal), aborted])
    signal.throwIfAborted()
    // Embedded callers own interruption. Wait for the executor's finally block before returning.
    if (parentSignal) {
      void aborted.catch(() => {})
      return await run({ storageState: state, signal })
    }
    return await Promise.race([run({ storageState: state, signal }), aborted])
  } finally {
    stopping = true
    try {
      try {
        await server?.stop()
      } finally {
        await hook('afterHook', afterHook, options)
      }
    } finally {
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
      if (interrupted) process.exit(interrupted)
    }
  }
}
