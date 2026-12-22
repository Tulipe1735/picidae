import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type Socket } from 'node:net'
import { createInterface } from 'node:readline'

// This function runs in ego-browser's embedded Node. The plan never supplies executable source.
async function embedded(port: number, token: string, name: string) {
  const { createConnection } = process.getBuiltinModule('node:net') as typeof import('node:net')
  const { createInterface } = process.getBuiltinModule('node:readline') as typeof import('node:readline')
  const socket = createConnection(port, '127.0.0.1')
  const send = (value: unknown) => socket.write(JSON.stringify(value) + '\n')
  const lines = createInterface({ input: socket })
  const task = await createTaskSpace(name)
  let closed = false
  try {
    const page = task.page('p1')
    if (socket.destroyed) return
    send({ token, space: task.spaceId ?? task.id, version: (await ego.getBrowserVersion()).currentVersion })
    for await (const line of lines) {
      const { method, args, id } = JSON.parse(line)
      if (method === 'close') {
        await task.finish({ keep: [] })
        closed = true
        send({ id, result: true })
        break
      }
      try {
        const result = method === 'key' ? await page.keyboard.press(...args) : await page[method](...args)
        send({ id, result })
      } catch (error) {
        send({ id, error: (error as Error).message })
      }
    }
  } finally {
    socket.destroy()
    if (!closed) await task.finish({ keep: [] })
  }
}

declare const createTaskSpace: (name: string) => Promise<any>
declare const ego: any

export function egoCommand() {
  const name = process.env.EGO_SERVER_NAME
  if (name && !/^[\w.-]{1,64}$/.test(name)) throw Error('Invalid EGO_SERVER_NAME')
  return { bin: process.env.EGO_BROWSER || 'ego-browser', args: name ? ['--ego-server-name=' + name] : [] }
}

export async function connectSpace(signal?: AbortSignal) {
  signal?.throwIfAborted()
  const { bin, args } = egoCommand()
  const token = randomUUID()
  const name = 'picidae-' + randomUUID()
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing ego bridge port')
  const child = spawn(bin, [...args, 'nodejs'], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
  let socket: Socket | undefined
  let diagnostic = ''
  child.stderr.on('data', data => {
    diagnostic = (diagnostic + data).slice(-1500)
  })
  const ready = Promise.withResolvers<{ space: number; version: string }>()
  let seq = 0
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<any>>>()
  function stop(error: Error) {
    ready.reject(error)
    for (const waiter of pending.values()) waiter.reject(error)
    pending.clear()
    server.close()
    socket?.destroy()
    // EOF lets embedded() finish the Task Space before its process exits.
    if (child.exitCode === null && !child.killed) {
      const deadline = setTimeout(() => child.kill(), 5000)
      deadline.unref()
      child.once('exit', () => clearTimeout(deadline))
    }
    signal?.removeEventListener('abort', abort)
  }
  // Once attached the session owner closes via the protocol, even on cancellation.
  const abort = () => {
    if (!socket) stop(Error('Replay cancelled'))
  }
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => stop(Error('Timed out opening ego Space')), 20000)
  child.on('error', stop)
  child.stdin.on('error', stop)
  child.once('exit', () => stop(Error('ego-browser exited ' + diagnostic.split('\n')[0])))
  server.on('connection', conn => {
    conn.setTimeout(30000, () => conn.destroy())
    conn.on('error', () => conn.destroy())
    conn.on('close', () => {
      if (socket === conn) stop(Error('ego Space disconnected'))
    })
    const lines = createInterface({ input: conn })
    lines.on('line', line => {
      try {
        const msg = JSON.parse(line)
        if (conn !== socket) {
          if (socket || msg.token !== token) return conn.destroy()
          socket = conn
          server.close()
          ready.resolve({ space: msg.space, version: msg.version })
          return
        }
        const waiter = pending.get(msg.id)
        pending.delete(msg.id)
        if (msg.error) waiter?.reject(Error(msg.error))
        else waiter?.resolve(msg.result)
      } catch {
        conn.destroy()
      }
    })
  })
  child.stdin.end(
    embedded.toString() + '\nawait embedded(' + [address.port, token, name].map(x => JSON.stringify(x)).join(',') + ')',
  )
  const info = await ready.promise.finally(() => clearTimeout(timer))
  async function call(method: string, ...args: unknown[]) {
    if (!socket || socket.destroyed) throw Error('Closed ego Space')
    const id = ++seq
    const waiter = Promise.withResolvers<any>()
    pending.set(id, waiter)
    socket.write(JSON.stringify({ id, method, args }) + '\n')
    const deadline = setTimeout(() => stop(Error('ego timeout ' + method)), 20000)
    return waiter.promise.finally(() => clearTimeout(deadline))
  }
  return {
    ...info,
    call,
    close: async () => {
      try {
        await call('close')
      } finally {
        stop(Error('Closed ego Space'))
      }
    },
  }
}
