import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'

// Keep both protocol adapters identical. Route with the production windowPerformer.
export function openWorker(backend, legacy, pid, title) {
  const [file, ...args] =
    backend === 'rust'
      ? [
          '../../crates/picidae-native/target/release/picidae-native',
          'worker',
          '--platform',
          'x11',
          '--pid',
          pid,
          '--title',
          title,
        ]
      : ['/usr/bin/python3', '-B', legacy + '/native_x11.py', pid, title]
  const controller = new AbortController()
  const { signal } = controller
  const start = performance.now()
  const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'inherit'] })
  const closed = once(child, 'close')
  let pending
  function fail(error) {
    controller.abort(error)
    pending?.reject(error)
  }
  child.on('error', fail)
  child.stdin.on('error', fail)
  child.once('close', () => fail(Error('Worker stopped')))
  createInterface({ input: child.stdout }).on('line', line => {
    const msg = JSON.parse(line)
    if (msg.interrupted || msg.error) fail(Error(msg.interrupted || msg.error))
    else pending.resolve(msg)
  })
  const commands = []
  async function request(command, args = {}) {
    signal.throwIfAborted()
    if (pending) throw Error('Concurrent request')
    commands.push(command)
    const timer = setTimeout(() => fail(Error('Timeout ' + command)), 10000)
    const began = performance.now()
    try {
      const response = await new Promise((resolve, reject) => {
        pending = { resolve, reject }
        child.stdin.write(JSON.stringify({ command, ...args }) + '\n')
      })
      if (command === 'prepare') response.prepareRoundTripMs = performance.now() - began
      return response
    } finally {
      clearTimeout(timer)
      pending = null
    }
  }
  return {
    request,
    signal,
    commands,
    start,
    rss: () => Number(readFileSync('/proc/' + child.pid + '/status', 'utf8').match(/^VmHWM:\s+(\d+) kB/m)[1]),
    async close() {
      child.stdin.end()
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
      const [code] = await closed
      clearTimeout(timer)
      if (code !== 0) throw Error('Unexpected exit ' + code)
    },
  }
}
