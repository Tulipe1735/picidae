/**
 * Window-scoped concurrency and parallel session scheduler.
 *
 * - Different Web TaskSpaces or distinct native desktop windows execute in parallel
 *   up to the configured concurrency budget.
 * - Requests targeting the same native window / PID / CDP endpoint serialize via a
 *   FIFO per-resource lock so concurrent agents never clobber shared focus or state.
 */

export interface ResourceLockKeyOptions {
  target: 'web' | 'desktop'
  window?: string
  pid?: number
  processName?: string
  cdpEndpoint?: string
  spaceId?: string | number
}

export function resourceLockKey(opts: ResourceLockKeyOptions): string {
  if (opts.target === 'web') {
    return opts.spaceId !== undefined ? `web:space:${opts.spaceId}` : 'web:ephemeral'
  }
  if (opts.cdpEndpoint) {
    return `desktop:cdp:${opts.cdpEndpoint.replace(/\/$/, '')}:${opts.window ?? '*'}`
  }
  if (opts.pid !== undefined) {
    return `desktop:pid:${opts.pid}`
  }
  if (opts.window) {
    return `desktop:window:${opts.window.trim().toLowerCase()}`
  }
  if (opts.processName) {
    return `desktop:proc:${opts.processName.trim().toLowerCase()}`
  }
  return 'desktop:default'
}

interface Waiter {
  resolve: () => void
  reject: (err: unknown) => void
  cleanup: () => void
}

export class SessionScheduler {
  private readonly locks = new Map<string, { held: boolean; queue: Waiter[] }>()
  private activeCount = 0

  /** Number of currently active locked sessions across all resources. */
  get active(): number {
    return this.activeCount
  }

  /** Snapshot of currently held resource keys. */
  heldResources(): string[] {
    return [...this.locks.entries()].filter(([, state]) => state.held).map(([key]) => key)
  }

  /**
   * Acquire an exclusive window-scoped lock for `key`.
   * Distinct keys never block one another; identical keys run in strict FIFO order.
   */
  async acquire(key: string, signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted()
    let state = this.locks.get(key)
    if (!state) {
      state = { held: false, queue: [] }
      this.locks.set(key, state)
    }
    if (!state.held) {
      state.held = true
      this.activeCount++
      return this.makeRelease(key, state)
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        const idx = state!.queue.indexOf(waiter)
        if (idx >= 0) state!.queue.splice(idx, 1)
        reject(signal?.reason ?? Error('Lock acquisition aborted'))
      }
      const waiter: Waiter = {
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      state!.queue.push(waiter)
    })
    return this.makeRelease(key, state)
  }

  private makeRelease(key: string, state: { held: boolean; queue: Waiter[] }): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = state.queue.shift()
      if (next) {
        next.cleanup()
        next.resolve()
      } else {
        state.held = false
        this.activeCount = Math.max(0, this.activeCount - 1)
        this.locks.delete(key)
      }
    }
  }

  // Acquire all case windows in a stable order to avoid lock cycles between plans.
  async withResources<T>(keys: string[], fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const releases: Array<() => void> = []
    try {
      for (const key of [...new Set(keys)].sort()) releases.push(await this.acquire(key, signal))
      signal?.throwIfAborted()
      return await fn()
    } finally {
      for (const release of releases.reverse()) release()
    }
  }

  async withResource<T>(key: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.withResources([key], fn, signal)
  }
}

/**
 * Bounded parallel map that preserves input ordering and supports cooperative AbortSignal cancellation.
 */
export async function runParallel<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (!items.length) return []
  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length))
  const results = new Array<R>(items.length)
  let nextIndex = 0

  async function loop() {
    while (true) {
      signal?.throwIfAborted()
      const idx = nextIndex++
      if (idx >= items.length) return
      results[idx] = await worker(items[idx], idx)
    }
  }

  await Promise.all(Array.from({ length: limit }, () => loop()))
  return results
}
