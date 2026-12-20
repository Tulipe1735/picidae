import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { visualLocator } from '../../../src/grounding.ts'

// 固定夹具布局上的点，按截图比例换算。不读取 AX 树、渲染器状态或评分清单来找目标。
export function mockPoint({ framework, fault }, { op, width, height, target }) {
  const points = {
    appkit: [
      [150, 87],
      [70, 36],
    ],
    swiftui: [
      [150, 98],
      [56, 55],
    ],
    electron: [
      [150, 99],
      [56, 51],
    ],
  }
  const [x, bottom] =
    target === 'Painted'
      ? [320, 36]
      : target === 'Preview #preview'
        ? points[framework][1]
        : points[framework][Number((op === 'click') !== (fault === 'wrong'))]
  const scale = width / 400
  return {
    status: fault === 'blocked' ? 'blocked' : 'visible',
    x: fault === 'outside' ? width : Math.floor(x * scale),
    y: height - Math.round(bottom * scale),
  }
}

export function makeLocator(report, options, intervene) {
  const { locator, delayMs, phase, fault } = report
  if (!locator) return null
  const terra =
    locator === 'terra'
      ? visualLocator({
          model: options.model,
          endpoint: options.endpoint,
          protocol: options.protocol ?? 'auto',
          privacy: 'local-only',
        })
      : null
  if (terra) report.model = { name: options.model, ...terra.privacyAudit }
  return async input => {
    const { signal, png, op } = input
    const now = () => String(process.hrtime.bigint() - BigInt(report.locatorClock.offsetNs))
    const call = { op, startedNs: now(), sha256: createHash('sha256').update(png).digest('hex') }
    report.calls.push(call)
    const start = performance.now()
    const aborted = () => {
      call.abortMs = performance.now() - start
    }
    signal.addEventListener('abort', aborted, { once: true })
    try {
      const interrupt = op === 'click' && phase && phase !== 'between'
      const change =
        report.calls.length === 1 && ['restore', 'move', 'resize', 'rebuild', 'occlude', 'loss'].includes(fault)
      if (terra) {
        // 真实请求不能用等待时间替代。若返回早于预定刺激，记录覆盖不足，绝不提交。
        const result = terra(input).then(
          point => ({ point }),
          error => ({ error }),
        )
        if (change) {
          const elapsed = await Promise.race([delay(120, 'trigger'), result])
          if (elapsed !== 'trigger') throw elapsed.error ?? Error('Model returned before test intervention')
          await intervene(fault)
        }
        if (interrupt && phase !== 'commit') {
          const elapsed = await Promise.race([delay(phase === 'early' ? 50 : 900, 'trigger'), result])
          if (elapsed !== 'trigger') throw elapsed.error ?? Error('Model returned before takeover injection')
          await intervene(phase)
        }
        const { point, error } = await result
        if (error) throw error
        call.returnedModel = point.model
        call.responseMs = performance.now() - start
        if (fault === 'expired') {
          // 只推迟向提交器交回结果，单列真实模型耗时。禁止将过期当作重试信号。
          await delay(Math.max(0, 31000 - call.responseMs))
          call.lateResponse = signal.aborted
        }
        if (interrupt && phase === 'commit') await intervene(phase)
        return point
      }
      if (interrupt || change) {
        const fraction = phase === 'early' ? 0.05 : phase === 'commit' || phase === 'slow' ? 1 : 0.5
        await delay(delayMs * fraction, undefined, { signal })
        await intervene(change ? fault : phase)
      }
      // late 有意忽略取消并交回坐标，验证调度器绝不会把迟到结果变成提交。
      const late = fault === 'late'
      if (!late) signal.throwIfAborted()
      await delay(Math.max(0, delayMs - (performance.now() - start)), undefined, late ? {} : { signal })
      if (!late) signal.throwIfAborted()
      call.lateResponse = signal.aborted
      return mockPoint(report, input)
    } finally {
      signal.removeEventListener('abort', aborted)
      call.elapsedMs = performance.now() - start
      call.endedNs = now()
    }
  }
}

export function visualEvidence(r, m) {
  const issues = m.failures
  const attempts = r.trace.filter(e => e.tier === 2)
  const sends = r.trace.filter(e => e.decision === 'dispatched')
  const target = r.baseline.target.A
  if (
    attempts.length !== r.calls.length ||
    attempts.some(
      (e, i) => e.frame?.windowId !== target.windowId || !e.frame?.width || !e.frame?.height || e.op !== r.calls[i]?.op,
    )
  ) {
    issues.push('Missing or mismatched capture evidence')
  }
  if (r.routing === 'vision' && !attempts.length) issues.push('No visual attempt')
  if (
    r.routing === 'tiered' &&
    ['qualified', 'alias', 'labelled'].includes(r.fault) &&
    (!r.trace.some(e => e.decision === 'fallback') || sends.at(-1)?.tier !== 2)
  )
    issues.push('No actual AX fallback')
  if (
    ['restore', 'move', 'resize'].includes(r.fault) &&
    (attempts[0]?.decision !== 'stale' || attempts[1]?.attempt !== 2)
  )
    issues.push('Old frame not rejected')
  if (r.fault === 'late' && !r.calls.some(c => c.lateResponse)) issues.push('Late reply not observed')
  if (r.scenario === 'm5' && r.typing !== 'composition' && r.calls.length) {
    const changes = r.final.typist.changes
    m.editsDuringLocation = r.calls.map(
      c => changes.filter(e => BigInt(e.atNs) > BigInt(c.startedNs) && BigInt(e.atNs) < BigInt(c.endedNs)).length,
    )
    if (m.editsDuringLocation.some(n => !n)) issues.push('No input during visual location')
  }
  if (r.scenario === 'm4' && r.phase !== 'between') {
    if (r.phase === 'slow') {
      const [begin, end] = r.final.target.slowQuery ?? []
      const interrupt = r.audit.find(e => e.event === 'interrupt')?.atNs
      m.interruptDuringQuery = !!(
        begin &&
        end &&
        interrupt &&
        BigInt(begin) < BigInt(interrupt) &&
        BigInt(interrupt) < BigInt(end)
      )
      if (!m.interruptDuringQuery) issues.push('No interruption during slow AX query')
    }
    const last = r.calls.at(-1)
    if (last?.op !== 'click' || (r.phase !== 'slow' && last.abortMs === undefined))
      issues.push('Missing visual cancellation')
  }
  m.passed = !issues.length
}

export function assessRejection(r) {
  const { target, typist } = r.final
  const attempts = r.audit.filter(e => e.event === 'dispatch')
  const failures = []
  const wanted = {
    canvas: /pixel input disabled/,
    ambiguous: /conflicts with AX/,
    wrong: /conflict/,
    outside: /Invalid visual target/,
    blocked: /Invalid visual target/,
    rebuild: /Stale AX control reference/,
  }
  if (!wanted[r.fault]?.test(r.rejection ?? '') || r.trace.at(-1)?.decision !== 'blocked')
    failures.push('Missing expected denial')
  if (!r.auditComplete || attempts.length || r.audit.some(e => !['manual_ax', 'manual_ax_returned'].includes(e.event)))
    failures.push('Unexpected or unknown dispatch')
  for (const k of ['A', 'B']) {
    const d = target[k]
    if (
      d.windowId !== r.baseline.target[k].windowId ||
      d.changes.length ||
      d.previews ||
      d.text !== '' ||
      d.status !== 'Waiting'
    )
      failures.push('Unexpected document mutation')
  }
  if (
    !typist.active ||
    !typist.firstResponder ||
    typist.text ||
    typist.composing ||
    typist.focusLosses !== r.baseline.typist.focusLosses ||
    typist.editorFocusLosses !== r.baseline.typist.editorFocusLosses ||
    target.focusEvents.length !== r.baseline.target.focusEvents.length
  )
    failures.push('Foreground interference')
  return { passed: !failures.length, failures, dispatches: r.auditComplete ? attempts.length : null }
}
