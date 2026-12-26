import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { MissingSession, probeGuestTab } from './guest-tab.ts'
import type { Binding } from './task-program.ts'

export interface ActiveEvidence {
  backend: 'rust-atspi' | 'ego' | 'guest-tab'
  action: string
  observations: unknown
  screenshots: string[]
}

type Execute = (script: string, args: string[]) => Promise<string>

const fetchGuest = `
import base64,http.client,json,sys
conn=http.client.HTTPConnection("127.0.0.1",int(sys.argv[1]),timeout=6)
conn.request("GET",sys.argv[2])
r=conn.getresponse()
data=r.read(4*1024*1024+1)
if len(data)>4*1024*1024 or not 200<=r.status<300:
    raise ValueError("Incomplete resource: "+str(r.status))
print(json.dumps(dict(status=r.status,type=r.getheader("Content-Type","application/octet-stream"),body=base64.b64encode(data).decode())))
`

// The browser never connects to a host application. Its synthetic origin is
// fulfilled through OSWorld /execute, with only paths crossing this boundary.
export async function probeEgo(
  url: URL,
  target: string,
  dir: string,
  execute: Execute,
  signal?: AbortSignal,
): Promise<ActiveEvidence> {
  const script = fileURLToPath(new URL('../evals/osworld-v2/ego-launch.mjs', import.meta.url))
  const wsl = process.platform === 'linux' && !!process.env.WSL_DISTRO_NAME
  const launch = wsl ? execFileSync('wslpath', ['-w', script], { encoding: 'utf8' }).trim() : script
  const timeout = AbortSignal.timeout(75000)
  const child = spawn(wsl ? 'node.exe' : process.execPath, [launch, url.pathname + url.search + url.hash, target], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  const closed = once(child, 'close').catch(() => [-1])
  let diagnostic = ''
  child.stderr.on('data', data => {
    diagnostic = (diagnostic + data).slice(-1000)
  })
  child.stdin.on('error', () => {})
  let result: ActiveEvidence | undefined
  try {
    let count = 0
    for await (const line of createInterface({ input: child.stdout })) {
      const msg = JSON.parse(line)
      if (msg.frames) {
        const screenshots: string[] = []
        const phases = target ? ['open', 'details', 'reload'] : ['open', 'reload']
        if (msg.frames.length !== phases.length) throw Error('Incomplete ego trace')
        const observations = phases.map((phase, i) => {
          const frame = msg.frames[i]
          if (frame.phase !== phase || !frame.image || typeof frame.text !== 'string') throw Error('Invalid ego frame')
          const path = join(dir, 'ego-' + phase + '.png')
          writeFileSync(path, Buffer.from(frame.image, 'base64'))
          screenshots.push(path)
          return { phase, path: frame.path, text: frame.text }
        })
        result = {
          backend: 'ego',
          action: `${url.href} ${target} then reload`,
          observations: {
            version: msg.version,
            profile: 'fresh isolated profile, no guest cookies or prior localStorage',
            frames: observations,
          },
          screenshots,
        }
        continue
      }
      if (++count > 64 || typeof msg.path !== 'string' || !/^\/(?![/\\])/.test(msg.path) || msg.path.length > 4096)
        throw Error('Invalid guest path')
      const response = JSON.parse(await execute(fetchGuest, [url.port, msg.path]))
      child.stdin.write(JSON.stringify({ ...response, id: msg.id }) + '\n')
    }
    if ((await closed)[0] !== 0 || !result) throw Error('ego verification failed ' + diagnostic)
    return result
  } finally {
    child.stdin.end()
    if (child.exitCode === null) child.kill()
  }
}

export async function activeProbes(
  intent: string,
  text: string,
  probes: Binding[],
  dir: string,
  execute: Execute,
  screenshot: (path: string) => Promise<void>,
  browserPort?: number,
  signal?: AbortSignal,
) {
  const { files, windows } = JSON.parse(text)
  const artifacts: string[] = files
    .map((f: { path: string }) => f.path)
    .filter((p: string) => /^Desktop\/[^/]+\.(txt|csv|md|ics|json|gif|png|jpg|jpeg|pdf)$/i.test(p))
  const titles: string[] = windows
    .map((w: string) => w.match(/_NET_WM_NAME\(UTF8_STRING\) = "(.+)"/)?.[1])
    .filter((s?: string) => s && !s.startsWith('@!'))
  const urls = Array.from(
    intent.matchAll(/http:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}(?:\/[^\s"<>]*)?/g),
    m => new URL(m[0]),
  )
    .filter(u => Number(u.port) >= 1024 && !['5000', '9222', '8080'].includes(u.port))
    .map(u => u.href)
  for (const p of probes) {
    if (p.backend === 'ego') {
      if (!urls.includes(p.resource) || p.target.length > 100 || /[\r\n\0]/.test(p.target))
        throw Error('Unknown Web app or invalid label')
    } else if (
      p.backend === 'rust-atspi' &&
      (![...titles, ...artifacts].includes(p.resource) ||
        !['', 'Details', 'Properties', 'Refresh', 'View Details', 'Show Details'].includes(p.target))
    )
      throw Error('Unsupported desktop probe')
  }
  const evidence: ActiveEvidence[] = []
  for (const p of probes) {
    signal?.throwIfAborted()
    if (p.backend === 'guest-tab') {
      evidence.push(await probeGuestTab(p, browserPort, dir))
    } else if (p.backend === 'ego') {
      if (/sessionStorage|localStorage|logged.in|signed.in|current session|cookie/i.test(intent))
        throw new MissingSession('Session-scoped task requires original tab')
      evidence.push(await probeEgo(new URL(p.resource), p.target, dir, execute, signal))
    } else {
      const file = artifacts.includes(p.resource) ? p.resource : ''
      const script = readFileSync(new URL('./guest-atspi.py', import.meta.url), 'utf8')
      const data = JSON.parse(
        await execute(script, [JSON.stringify({ file, title: file ? '' : p.resource, target: p.target })]),
      )
      if (
        !data.before ||
        !data.after ||
        (p.target && (data.dispatch?.track !== 'atspi' || data.dispatch.decision !== 'dispatched'))
      )
        throw Error('Unconfirmed AT-SPI probe')
      const path = join(dir, 'atspi-' + evidence.length + '.png')
      await screenshot(path)
      evidence.push({
        backend: p.backend,
        action: p.resource + ' ' + p.target,
        observations: data,
        screenshots: [path],
      })
    }
  }
  return evidence
}
