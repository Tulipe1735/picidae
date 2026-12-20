import { matchesGeneratedPrefix } from './typing.mjs'

// Rust 和 AppKit 均使用系统 uptime，纳秒值必须保持整数精度。
const ns = stamp => (typeof stamp === 'string' && /^\d+$/.test(stamp) ? BigInt(stamp) : null)
const ordered = times => times.every((t, i) => typeof t === 'bigint' && (!i || times[i - 1] < t))
const typing = app => app.active && app.keyWindow === 'Picidae Typist' && app.firstResponder
const empty = doc => doc.text === '' && doc.previews === 0 && doc.status === 'Waiting' && doc.changes?.length === 0
const sameWindow = (before, after) => before.windowId > 0 && before.windowId === after.windowId

// 只度量派发与返回之间的真实编辑。边界两侧最近更新仅用于解释短调用的覆盖缺口。
export function inputWindow(changes, begin, end) {
  if (!ordered([begin, end]) || !ordered(changes)) return null
  const before = changes.findLast(t => t <= begin)
  const after = changes.find(t => t >= end)
  return {
    durationNs: String(end - begin),
    edits: changes.filter(t => begin < t && t < end).length,
    gapBeforeNs: before === undefined ? null : String(begin - before),
    gapAfterNs: after === undefined ? null : String(after - end),
  }
}

// 组字的更新、起止与已提交文本分开计数，不能由最终字符串反推中间状态。
function markedIntervals(start, end) {
  const edges = end.markedTransitions
  const updates = end.composingAt
  if (
    !Array.isArray(start.markedTransitions) ||
    start.markedTransitions.length ||
    !Array.isArray(start.composingAt) ||
    start.composingAt.length ||
    !Array.isArray(edges) ||
    !Array.isArray(updates) ||
    edges.length % 2 ||
    !ordered([ns(start.atNs), ...edges.map(e => ns(e?.atNs)), ns(end.atNs)]) ||
    !ordered([ns(start.atNs), ...updates.map(ns), ns(end.atNs)])
  )
    return null
  const intervals = []
  let cursor = 0
  for (let i = 0; i < edges.length; i += 2) {
    const begin = ns(edges[i].atNs)
    const finish = ns(edges[i + 1].atNs)
    if (edges[i].active !== true || edges[i + 1].active !== false) return null
    const first = cursor
    while (cursor < updates.length && ns(updates[cursor]) < finish) {
      if (ns(updates[cursor]) <= begin) return null
      cursor++
    }
    if (cursor === first) return null
    intervals.push({ begin, finish })
  }
  return cursor === updates.length ? intervals : null
}

const lengths = { local: 48, stress: 480, sustained: 480, burst: 1440 }

function verifyInput(mode, start, end, expected, dispatches, check) {
  const manual = mode === 'human' || mode === 'ime'
  const intervals = markedIntervals(start, end)
  const localKeys = end.localKeyDowns - start.localKeyDowns
  const telemetry = {
    localKeys: Number.isSafeInteger(localKeys) ? localKeys : null,
    generatedKeys: end.generatedKeyDowns ?? null,
    transferAttempts: end.transferAttempts ?? null,
    markedIntervals: intervals?.length ?? null,
    composingAtDispatch: dispatches.map(
      t => intervals?.some(({ begin, finish }) => ordered([begin, t, finish])) ?? null,
    ),
  }
  check(
    [start.localKeyDowns, end.localKeyDowns].every(n => Number.isSafeInteger(n) && n >= 0) &&
      localKeys > 0 &&
      start.generatedKeyDowns === 0 &&
      start.transferAttempts === 0 &&
      end.transferAttempts === 0,
    'Missing keyboard evidence or transfer attempted',
  )
  check(!!intervals, 'Incomplete marked text history')
  if (manual) {
    check(
      start.started === true &&
        end.started === true &&
        start.typingReadyAt === null &&
        ordered([ns(start.atNs), ns(end.typingReadyAt), ns(end.changes[0]?.atNs)]) &&
        end.generatedKeyDowns === 0,
      'Invalid manual input start or generated events',
    )
    if (mode === 'human') {
      check(localKeys >= expected?.length && intervals?.length === 0, 'Insufficient manual English keyboard evidence')
    } else {
      check(intervals?.length > 0, 'Missing completed IME composition')
    }
  } else if (mode === 'composition') {
    check(
      end.generatedKeyDowns === 8 &&
        intervals?.length === 1 &&
        telemetry.composingAtDispatch.length === 2 &&
        telemetry.composingAtDispatch.every(Boolean),
      'Unconfirmed marked-text overlap',
    )
  } else {
    const count = lengths[mode]
    check(
      matchesGeneratedPrefix(expected, count) &&
        end.generatedKeyDowns === count &&
        localKeys === count &&
        end.changes.length === count &&
        end.changes.every((e, i) => e.length === i + 1) &&
        intervals?.length === 0,
      'Inconsistent generated keyboard stream',
    )
  }
  return telemetry
}

// 保留基线之前的启动事件，但不把它们计入操作期失焦。截断或替换历史不能算零事件。
function focusDelta(before, after, key, counter) {
  const old = before[key]
  const all = after[key]
  if (!old.every((e, i) => e.atNs === all[i]?.atNs && e.event === all[i]?.event && e.window === all[i]?.window))
    return null
  const events = all.slice(old.length)
  if (!ordered([ns(before.atNs), ...events.map(e => ns(e.atNs)), ns(after.atNs)])) return null
  if (events.some(e => !['loss', 'gain'].includes(e.event))) return null
  if (counter && events.filter(e => e.event === 'loss').length !== after[counter] - before[counter]) return null
  return events
}

export function assessTrial({
  takeover,
  framework = 'appkit',
  axMode = framework === 'appkit' ? 'standard' : undefined,
  electronAX,
  typing: mode,
  trigger: kind = 'focus',
  scenario,
  phase,
  issuedCount,
  typingEvidenceVersion,
  routing = 'semantic',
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
      baseline.typist.focusEvents,
      final.typist.focusEvents,
      baseline.typist.editorFocusEvents,
      final.typist.editorFocusEvents,
      final.target.A.changes,
      baseline.typist.changes,
      final.typist.changes,
    ].every(rows => Array.isArray(rows) && rows.every(row => row && typeof row === 'object'))
  ) {
    return { passed: false, failures: ['Incomplete trial evidence'] }
  }
  const { target: initial, typist: start } = baseline
  const { target, typist } = final
  const { A, B } = target
  const swift = framework === 'swiftui'
  const electron = framework === 'electron'
  const role = framework === 'appkit' ? 'target' : framework
  const idle = scenario === 'm3'
  const typedTakeover = takeover && scenario === 'm4' && mode === 'takeover' && kind === 'focusB' && phase === 'mid'
  check(
    takeover || idle
      ? mode === 'none' || typedTakeover
      : ['local', 'stress', 'human', 'sustained', 'composition', 'ime', 'burst'].includes(mode),
    'Unknown typing load',
  )
  check(
    (framework === 'appkit' || swift || electron) &&
      initial.role === role &&
      target.role === role &&
      start.role === 'typist' &&
      typist.role === 'typist',
    'Wrong target framework',
  )
  if (electron) {
    check(
      ['manual', 'default', 'app'].includes(electronAX) &&
        axMode === (electronAX === 'manual' ? 'electron' : 'standard') &&
        initial.requestedAX === (electronAX === 'app') &&
        target.requestedAX === initial.requestedAX,
      'Wrong Electron accessibility mode',
    )
  } else {
    check(electronAX === undefined && axMode === (swift ? 'swiftui' : 'standard'), 'Wrong accessibility mode')
  }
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
  // 老版本 AppKit 未上报 marked text。新框架必须有明确的已提交状态。
  const committed = editor => editor.composing === false || (framework === 'appkit' && editor.composing === undefined)
  check(committed(start) && start.text === '' && start.changes.length === 0, 'Input already present at baseline')
  check(committed(typist), 'Uncommitted text at end of trial')
  check(empty(B), 'Document B changed')
  check(
    A.text === 'Sample' && A.previews === (takeover ? 0 : 1) && A.status === (takeover ? 'Waiting' : 'Ready Sample'),
    'Unexpected document A result',
  )

  // 即使末尾已切回 Typist，也要保留中途获得焦点的证据。
  const targetEvents = focusDelta(initial, target, 'focusEvents')
  const typistEvents = focusDelta(start, typist, 'focusEvents', 'focusLosses')
  const editorEvents = focusDelta(start, typist, 'editorFocusEvents', 'editorFocusLosses')
  check(targetEvents && typistEvents && editorEvents, 'Incomplete or inconsistent focus history')
  const gains = targetEvents?.filter(e => e.event === 'gain') ?? []
  const focusLosses = typist.focusLosses - start.focusLosses
  const editorFocusLosses = typist.editorFocusLosses - start.editorFocusLosses
  const [update, preview] = A.changes
  if (swift || electron) {
    check(initial.B.firstResponder === true && typeof B.firstResponder === 'boolean', 'Unconfirmed sibling editor')
    check(
      update?.kind === 'text' &&
        update.length === 6 &&
        (swift ? update.source === 'binding' : ['input', 'change', 'snapshot'].includes(update.source)),
      'Missing model or renderer update',
    )
    check(
      A.changes.length === (takeover ? 1 : 2) && (takeover || (preview?.kind === 'preview' && preview.length === 6)),
      'Unexpected preview events',
    )
  }
  if (!swift && !electron) {
    check(
      update?.kind === 'text' &&
        update.length === 6 &&
        A.changes.length === (takeover ? 1 : 2) &&
        (takeover || (preview?.kind === 'preview' && preview.length === 6)),
      'Unexpected AppKit callbacks',
    )
  }
  const ops = takeover ? ['fill'] : ['fill', 'click']
  const sent = trace.filter(e => e.decision === 'dispatched')
  check(
    sent.length === ops.length &&
      sent.every(
        (e, i) =>
          e.op === ops[i] &&
          (routing === 'tiered' ? [1, 2].includes(e.tier) : e.tier === (routing === 'vision' ? 2 : 1)) &&
          e.track === 'ax' &&
          e.delivery !== 'uncertain',
      ),
    'Unexpected AX trace',
  )

  // 原生尝试与返回必须逐项配对，不能用 JS 收到的回执推断中止前后是否发过动作。
  const sequence = ops.flatMap(op => ['dispatch ' + op, 'returned ' + op])
  if (takeover) sequence.push('interrupt')
  // AX 手动启用发生在基线前，字段内部聚焦则必须在填值前发生，均须成对记录。
  const preparation = swift ? 'field_focus' : electron && electronAX === 'manual' ? 'manual_ax' : null
  const setup = audit.slice(0, preparation ? 2 : 0)
  const setupTimes = setup.map(e => ns(e.atNs))
  audit = audit.slice(setup.length)
  const events = audit.map(e => (e.event === 'interrupt' ? e.event : e.event + ' ' + e.op))
  const stamps = audit.map(e => ns(e.atNs))
  const timeline =
    ordered([ns(initial.atNs), ...stamps, ns(target.atNs)]) && ordered([ns(start.atNs), ...stamps, ns(typist.atNs)])
  if (preparation) {
    check(
      setup[0]?.event === preparation &&
        setup[1]?.event === preparation + '_returned' &&
        setup.every(e => (swift ? e.op === 'fill' : e.op == null)) &&
        (swift
          ? ordered([ns(initial.atNs), ...setupTimes, stamps[0]]) && ordered([ns(start.atNs), ...setupTimes])
          : ordered([...setupTimes, ns(initial.atNs)])),
      'Missing or out-of-order AX preparation',
    )
  }
  check(
    events.length === sequence.length && events.every((e, i) => e === sequence[i]) && timeline,
    'Incomplete or out-of-order native audit',
  )
  const dispatches = audit.filter(e => e.event === 'dispatch').map(e => ns(e.atNs))
  const metrics = { dispatches: dispatches.length, focusLosses, editorFocusLosses, targetGains: gains.length }
  if (swift || electron) {
    // 应用内编辑焦点可单独变化，不能将它混作前台 Typist 的失焦。
    metrics.siblingEditorChanged = initial.B.firstResponder !== B.firstResponder
    check(ordered([stamps[0], ns(update?.atNs), ns(target.atNs)]), 'Invalid target update timing')
    if (!takeover)
      check(ordered([ns(update?.atNs), stamps[2], ns(preview?.atNs), ns(target.atNs)]), 'Invalid preview timing')
  }
  if (takeover) {
    const trigger = ns(triggerNs)
    const closed = kind === 'closeA' || kind === 'reopen'
    if (kind === 'reopen')
      check(
        target.reopened?.title === 'Picidae A' &&
          target.reopened.visible &&
          target.reopened.windowId > 0 &&
          target.reopened.windowId !== A.windowId &&
          empty(target.reopened),
        'Missing distinct unchanged replacement window',
      )
    const hidden = kind === 'hide' || kind === 'minimize'
    const inactive = closed || hidden
    const wanted = kind === 'focusB' ? 'Picidae B' : 'Picidae A'
    const activation = hidden
      ? ns(target.invalidatedAt)
      : closed
        ? ns(A.closedAt)
        : ns(gains.find(e => e.window === wanted)?.atNs)
    const abort = ns(audit.find(e => e.event === 'interrupt')?.atNs)
    // 进程外的 AX 通知和应用内的 key window 回调不保证先后次序。
    const filled = ns(A.changes.find(e => e.kind === 'text')?.atNs)
    check(
      ['focus', 'focusB', 'closeA', 'reopen', 'hide', 'minimize'].includes(kind) &&
        interrupted === (hidden ? 'Window hidden' : closed ? 'Window disappeared' : 'User takeover') &&
        (hidden
          ? (kind === 'hide' ? target.hidden : target.minimized) && targetEvents?.length === 0
          : closed
            ? A.visible === false && targetEvents?.length === 0
            : targetEvents?.length === 2 &&
              targetEvents[0].event === 'gain' &&
              targetEvents[1].event === 'loss' &&
              targetEvents.every(e => e.window === wanted)) &&
        ordered([stamps[1], trigger, abort]) &&
        ordered([stamps[0], filled, trigger, activation, ns(target.atNs)]) &&
        gains.every(e => ns(e.atNs) > trigger),
      'Missing independent interruption evidence after fill',
    )
    check(
      typing(typist) &&
        target.active === false &&
        editorEvents?.length === 0 &&
        (typedTakeover || (typist.text === '' && typist.changes.length === 0)) &&
        typistEvents?.length === (inactive ? 0 : 2) &&
        (inactive ||
          (typistEvents[0].event === 'loss' &&
            typistEvents[1].event === 'gain' &&
            typistEvents.every(e => e.window === 'Picidae Typist') &&
            ordered([trigger, ...typistEvents.map(e => ns(e.atNs))]))),
      'Unexpected Typist activity around interruption',
    )
    if (typedTakeover) {
      // 接管前停发，独立比对已发前缀，不能按实际收到的字数缩短预期。
      const changes = typist.changes.map(e => ns(e.atNs))
      metrics.inputMatches =
        matchesGeneratedPrefix(expected, issuedCount) &&
        typist.text === expected &&
        changes.length === issuedCount &&
        typist.changes.every((e, i) => e.kind === 'text' && e.length === i + 1)
      metrics.overlap =
        ordered([ns(start.atNs), ...changes, trigger]) &&
        ordered([changes[0], ...(swift ? setupTimes : []), stamps[0], stamps[1], changes.at(-1)])
      check(metrics.inputMatches, 'Takeover input prefix mismatch')
      check(metrics.overlap, 'Fill did not overlap committed input before takeover')
      if (typingEvidenceVersion === 2 || typist.generatedKeyDowns !== undefined) {
        check(
          start.generatedKeyDowns === 0 &&
            typist.generatedKeyDowns === issuedCount &&
            typist.localKeyDowns - start.localKeyDowns === issuedCount &&
            typist.transferAttempts === 0,
          'Inconsistent takeover keyboard stream',
        )
      }
    }
    metrics.newDispatchesAfterTakeover =
      activation !== null && abort !== null && timeline && dispatches.length
        ? dispatches.filter(t => t >= activation).length
        : null
    metrics.abortMs = ordered([trigger, abort]) ? Number(abort - trigger) / 1e6 : null
  } else {
    check(
      !interrupted &&
        typing(typist) &&
        target.active === false &&
        typistEvents?.length === 0 &&
        editorEvents?.length === 0 &&
        targetEvents?.length === 0,
      'Foreground input lost focus',
    )
    if (idle) {
      check(typist.text === '' && typist.changes.length === 0, 'Unexpected input during idle probe')
      return { passed: failures.length === 0, failures, ...metrics }
    }
    metrics.inputMatches =
      typeof expected === 'string' &&
      expected.length > 0 &&
      committed(typist) &&
      typist.text === expected &&
      typist.changes.at(-1)?.length === expected.length
    check(metrics.inputMatches, 'Typist text mismatch')
    const changes = typist.changes.map(e => ns(e.atNs))
    if (typingEvidenceVersion !== undefined || typist.generatedKeyDowns !== undefined) {
      check(typingEvidenceVersion === 2, 'Missing or unknown typing evidence version')
      metrics.inputTelemetry = verifyInput(mode, start, typist, expected, dispatches, check)
    }
    metrics.overlap =
      dispatches.length === 2 &&
      changes.length >= 2 &&
      typist.changes.every(e => e.kind === 'text' && Number.isSafeInteger(e.length) && e.length >= 0) &&
      ordered([ns(start.atNs), ...changes, ns(typist.atNs)]) &&
      ordered([changes[0], ...(swift ? setupTimes : []), ...dispatches, changes.at(-1)])
    check(metrics.overlap, 'Typing did not overlap both native dispatches')
    if (mode === 'ime') {
      // 真人输入法组只记录组字发生时间。未覆盖真实组字时，不判为 IME 通过。
      const intervals = Array.isArray(typist.composingAt) ? typist.composingAt : []
      metrics.markedUpdatesDuringActions = intervals.filter(
        stamp => dispatches.length === 2 && ordered([dispatches[0], ns(stamp), dispatches[1]]),
      ).length
      check(metrics.markedUpdatesDuringActions > 0, 'No marked text during IME trial')
    }
    if (mode === 'composition') {
      const pair = typist.marked ?? []
      metrics.markedOverlap =
        pair.length === 2 &&
        pair[0].active &&
        !pair[1].active &&
        ordered([ns(pair[0].atNs), ...dispatches, ns(pair[1].atNs)])
      check(metrics.markedOverlap, 'Incomplete marked-text interval')
    }
    if (timeline && stamps.length === 4) {
      metrics.inputWindow = {
        fill: inputWindow(changes, stamps[0], stamps[1]),
        click: inputWindow(changes, stamps[2], stamps[3]),
      }
      const during = i => changes.filter(t => t > stamps[i] && t < stamps[i + 1]).length
      metrics.inputChangesDuringCall = { fill: during(0), click: during(2) }
      if (mode === 'local' || mode === 'stress' || mode === 'sustained' || mode === 'burst') {
        check(metrics.inputChangesDuringCall.click > 0, 'No foreground text change during AXPress')
      }
    }
  }
  return { passed: failures.length === 0, failures, ...metrics }
}
