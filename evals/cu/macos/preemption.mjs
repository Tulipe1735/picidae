import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync } from 'node:fs'

const base = 'abcdefgh12345678ijklmnop23456789qrstuvwx34567890'

// 只向当前 Typist 的前台编辑器发按键。停止生产后才允许触发目标激活。
export function typeUntilTakeover(typist, report, cancel) {
  let stopped = false
  let error
  report.issuedCount = 0
  const task = (async () => {
    while (!stopped) {
      const text = base[report.issuedCount % base.length]
      const state = await typist.request('typeBurst', { text })
      report.issuedCount++
      if (state.composing || state.length !== report.issuedCount) throw Error('Input changed before takeover')
      await delay(27)
    }
  })().catch(e => {
    error = e
    cancel(e)
  })
  return async () => {
    stopped = true
    await task
    report.expected = base.repeat(Math.ceil(report.issuedCount / base.length)).slice(0, report.issuedCount)
    if (error) throw error
  }
}

// 观测真实 startCapture 的返回标记。即使标记缺失也不给探针提供可提交的定位结果。
export async function interruptStartup(session, step, marker, report) {
  const request = session.perform(step).then(
    () => null,
    e => e.message,
  )
  const deadline = performance.now() + 3500
  while (!session.signal.aborted && performance.now() < deadline) {
    try {
      const ns = readFileSync(marker, 'utf8').trim()
      if (/^\d+$/.test(ns)) {
        report.startRequestedNs = ns
        break
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    await delay(1)
  }
  session.cancel(Error('Stream startup cancellation'))
  report.interrupted = await request
}

export function startupProof(r) {
  const start = r.stream?.[0]
  const end = r.stream?.[1]
  const at = r.audit?.[0]?.atNs
  const before = r.baseline?.target
  const after = r.final?.target
  const failures = []
  if (
    !r.startRequestedNs ||
    !at ||
    !start?.startedCallbackNs ||
    !(BigInt(r.startRequestedNs) < BigInt(at) && BigInt(at) < BigInt(start.startedCallbackNs))
  )
    failures.push('Startup interval not covered')
  if (
    !r.auditComplete ||
    r.audit?.length !== 1 ||
    r.audit[0].event !== 'interrupt' ||
    r.calls.length ||
    r.trace.length !== 1 ||
    r.trace[0].decision !== 'blocked' ||
    r.interrupted !== 'Stream startup cancellation'
  )
    failures.push('Missing cancellation or unexpected dispatch')
  if (
    !before ||
    !after ||
    before.pid !== after.pid ||
    after.active ||
    !['A', 'B'].every(
      k =>
        before[k].windowId === after[k].windowId &&
        !after[k].text &&
        !after[k].changes.length &&
        !after[k].previews &&
        after[k].status === 'Waiting',
    )
  )
    failures.push('Unexpected document change')
  if (
    r.workerExit?.code !== 0 ||
    r.stream?.length !== 2 ||
    start?.event !== 'start' ||
    end?.event !== 'stop' ||
    start?.windowId !== before?.A.windowId ||
    end?.windowId !== start?.windowId ||
    end?.stopCode !== 0 ||
    !end?.atNs ||
    !at ||
    BigInt(at) >= BigInt(end.atNs)
  )
    failures.push('Unconfirmed stream shutdown')
  return {
    passed: !failures.length,
    failures,
    dispatches: r.auditComplete ? r.audit.filter(e => e.event === 'dispatch').length : null,
  }
}
