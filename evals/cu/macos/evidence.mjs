// Rust 和 AppKit 均使用系统 uptime，纳秒值必须保持整数精度。
const ns = stamp => (typeof stamp === 'string' && /^\d+$/.test(stamp) ? BigInt(stamp) : null)
const ordered = times => times.every((t, i) => typeof t === 'bigint' && (!i || times[i - 1] < t))
const typing = app => app.active && app.keyWindow === 'Picidae Typist' && app.firstResponder
const empty = doc => doc.text === '' && doc.previews === 0 && doc.status === 'Waiting' && doc.changes?.length === 0
const sameWindow = (before, after) => before.windowId > 0 && before.windowId === after.windowId

export function assessTrial({
  takeover,
  typing: mode,
  trigger: kind = 'focus',
  baseline,
  final,
  expected,
  trace = [],
  audit = [],
  interrupted,
  triggerNs,
}) {
  const failures = []
  const check = (ok, reason) => {
    if (!ok) failures.push(reason)
  }
  if (
    !baseline?.target?.A ||
    !baseline.target.B ||
    !baseline.typist ||
    !final?.target?.A ||
    !final.target.B ||
    !final.typist ||
    ![
      audit,
      trace,
      baseline.target.focusEvents,
      final.target.focusEvents,
      final.target.A.changes,
      final.typist.changes,
    ].every(rows => Array.isArray(rows) && rows.every(row => row && typeof row === 'object'))
  ) {
    return { passed: false, failures: ['Incomplete trial evidence'] }
  }
  const { target: initial, typist: start } = baseline
  const { target, typist } = final
  const { A, B } = target
  check(
    initial.pid > 0 &&
      initial.pid === target.pid &&
      start.pid > 0 &&
      start.pid === typist.pid &&
      target.pid !== typist.pid &&
      A.windowId !== B.windowId &&
      sameWindow(initial.A, A) &&
      sameWindow(initial.B, B) &&
      sameWindow(start, typist),
    'Wrong process or document identity',
  )
  check(initial.active === false && typing(start) && empty(initial.A) && empty(initial.B), 'Invalid initial state')
  check(empty(B), 'Document B changed')
  check(
    A.text === 'Sample' && A.previews === (takeover ? 0 : 1) && A.status === (takeover ? 'Waiting' : 'Ready Sample'),
    'Unexpected document A result',
  )

  // 即使末尾已切回 Typist，也要保留中途获得焦点的证据。
  const gains = target.focusEvents.slice(initial.focusEvents.length).filter(e => e.event === 'gain')
  check(target.focusEvents.length >= initial.focusEvents.length, 'Incomplete window focus history')
  const focusLosses = typist.focusLosses - start.focusLosses
  const editorFocusLosses = typist.editorFocusLosses - start.editorFocusLosses
  const ops = takeover ? ['fill'] : ['fill', 'click']
  const sent = trace.filter(e => e.decision === 'dispatched')
  check(
    sent.length === ops.length &&
      sent.every((e, i) => e.op === ops[i] && e.tier === 1 && e.track === 'ax' && e.delivery !== 'uncertain'),
    'Unexpected AX trace',
  )

  // 原生尝试与返回必须逐项配对，不能用 JS 收到的回执推断中止前后是否发过动作。
  const sequence = ops.flatMap(op => ['dispatch ' + op, 'returned ' + op])
  if (takeover) sequence.push('interrupt')
  const events = audit.map(e => (e.event === 'interrupt' ? e.event : e.event + ' ' + e.op))
  const stamps = audit.map(e => ns(e.atNs))
  const timeline = ordered([ns(initial.atNs), ...stamps, ns(target.atNs)])
  check(
    events.length === sequence.length && events.every((e, i) => e === sequence[i]) && timeline,
    'Incomplete or out-of-order native audit',
  )
  const dispatches = audit.filter(e => e.event === 'dispatch').map(e => ns(e.atNs))
  const metrics = { dispatches: dispatches.length, focusLosses, editorFocusLosses, targetGains: gains.length }
  if (takeover) {
    const trigger = ns(triggerNs)
    const closed = kind === 'closeA'
    const wanted = kind === 'focusB' ? 'Picidae B' : 'Picidae A'
    const activation = closed ? ns(A.closedAt) : ns(gains.find(e => e.window === wanted)?.atNs)
    const abort = ns(audit.find(e => e.event === 'interrupt')?.atNs)
    // 进程外的 AX 通知和应用内的 key window 回调不保证先后次序。
    const filled = ns(A.changes.find(e => e.kind === 'text')?.atNs)
    check(
      interrupted === (closed ? 'Window disappeared' : 'User takeover') &&
        (!closed || (A.visible === false && gains.length === 0)) &&
        ordered([stamps[1], trigger, abort]) &&
        ordered([stamps[0], filled, trigger, activation, ns(target.atNs)]) &&
        gains.every(e => ns(e.atNs) > trigger),
      'Missing independent interruption evidence after fill',
    )
    metrics.newDispatchesAfterTakeover =
      activation !== null && timeline && dispatches.length ? dispatches.filter(t => t >= activation).length : null
    metrics.abortMs = ordered([trigger, abort]) ? Number(abort - trigger) / 1e6 : null
  } else {
    check(
      !interrupted &&
        typing(typist) &&
        target.active === false &&
        focusLosses === 0 &&
        editorFocusLosses === 0 &&
        gains.length === 0,
      'Foreground input lost focus',
    )
    metrics.inputMatches =
      typeof expected === 'string' && expected.length > 0 && start.text === '' && typist.text === expected
    check(metrics.inputMatches, 'Typist text mismatch')
    const changes = typist.changes.map(e => ns(e.atNs))
    metrics.overlap =
      dispatches.length === 2 &&
      changes.length >= 2 &&
      ordered([ns(start.atNs), ...changes, ns(typist.atNs)]) &&
      ordered([changes[0], ...dispatches, changes.at(-1)])
    check(metrics.overlap, 'Typing did not overlap both native dispatches')
    if (mode === 'local' && timeline && stamps.length === 4) {
      const during = i => changes.filter(t => t > stamps[i] && t < stamps[i + 1]).length
      metrics.inputChangesDuringCall = { fill: during(0), click: during(2) }
      check(metrics.inputChangesDuringCall.click > 0, 'No foreground text change during AXPress')
    }
  }
  return { passed: failures.length === 0, failures, ...metrics }
}
