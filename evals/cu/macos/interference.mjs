import { inspectForeground } from './foreground.mjs'

// 统一使用本机 uptime 纳秒。拒绝已经过 Number 舍入的时间戳。
const stamp = value => (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? BigInt(value) : null)
const proxy = 'com.apple.UserNotificationCenter'
const counters = [
  'confirmedWarnings',
  'initialAuthorizations',
  'frequentWarnings',
  'notificationCenterActivations',
  'otherExternalActivations',
  'workerActivations',
  'unknownActivations',
  'targetActivations',
  'expectedTakeovers',
  'keyLosses',
  'windowOnlyLosses',
  'injectedLosses',
  'unknownLosses',
  'editorLosses',
]
const filled = value => Object.fromEntries(counters.map(k => [k, value]))

// 只接受人明确核实的本轮时间点。批次口述、按钮点击或系统进程激活都不能推算成录屏预警。
// recordingWarnings 每项为 {source:'human', kind:'screen_recording_warning', confirmed:true, atNs:'...'}。
export function classifyInterference(r) {
  const t = r.final?.typist
  const start = stamp(['human', 'ime'].includes(r.typing) ? r.baseline?.typist?.atNs : r.acquired)
  const end = stamp(t?.atNs)
  const counts = filled(null)
  const events = []
  const output = {
    startNs: start?.toString() ?? null,
    endNs: end?.toString() ?? null,
    complete: false,
    reason: 'Missing or invalid measurement interval',
    strictPassed: false,
    recordingWarning: 'unknown',
    outsideWarnings: 0,
    counts,
    events,
  }
  if (start === null || end === null || end <= start) return output
  const inside = at => at !== null && at > start && at < end
  const evidence = r.recordingWarnings === undefined ? [] : r.recordingWarnings
  const confirmations = new Map()
  let invalidEvidence = !Array.isArray(evidence)
  if (!invalidEvidence)
    for (const entry of evidence) {
      const at = stamp(entry?.atNs)
      if (
        entry?.source !== 'human' ||
        entry.kind !== 'screen_recording_warning' ||
        entry.confirmed !== true ||
        !['initial_authorization', 'frequent', 'unspecified'].includes(entry.category ?? 'unspecified') ||
        at === null
      ) {
        invalidEvidence = true
      } else if (!inside(at)) {
        output.outsideWarnings++
      } else {
        const category = entry.category ?? 'unspecified'
        if (confirmations.has(entry.atNs) && confirmations.get(entry.atNs) !== category) invalidEvidence = true
        confirmations.set(entry.atNs, category)
      }
    }
  // 同一时点的互斥标注无法由顺序裁断。保留未知状态，原始标注继续留在侧车文件。
  if (!invalidEvidence && confirmations.size) {
    for (const [atNs, category] of confirmations) events.push({ atNs, kind: 'confirmed_warning', category })
    output.recordingWarning = 'confirmed'
    counts.confirmedWarnings = confirmations.size
  }

  // 无法确定起始持焦、事件乱序或历史截断时，不把缺失的观察写成零。
  const timeline = t.timeline
  if (
    !Array.isArray(timeline) ||
    timeline.some(
      (e, i) => !e?.event || stamp(e.atNs) === null || (i && stamp(e.atNs) <= stamp(timeline[i - 1].atNs)),
    ) ||
    !timeline.some(e => e.event === 'keyGain' && stamp(e.atNs) <= start) ||
    (t.focusLosses != null && t.focusLosses !== timeline.filter(e => e.event === 'keyLoss').length) ||
    (t.editorFocusLosses != null && t.editorFocusLosses !== timeline.filter(e => e.event === 'editorLoss').length)
  ) {
    output.reason = 'Missing or inconsistent Typist timeline'
    return output
  }
  const countCategory = name => (invalidEvidence ? null : [...confirmations.values()].filter(c => c === name).length)
  Object.assign(counts, filled(0), {
    confirmedWarnings: invalidEvidence ? null : confirmations.size,
    initialAuthorizations: countCategory('initial_authorization'),
    frequentWarnings: countCategory('frequent'),
  })
  const trigger = stamp(r.triggerNs)
  const target = r.final?.target
  const switching = ['focus', 'focusB'].includes(r.trigger)
  const wanted = r.trigger === 'focusB' ? 'Picidae B' : 'Picidae A'
  const expected =
    switching &&
    inside(trigger) &&
    Array.isArray(target?.focusEvents) &&
    target.focusEvents.some(e => {
      const at = stamp(e?.atNs)
      return e?.event === 'gain' && e.window === wanted && inside(at) && at > trigger && at < stamp(target.atNs)
    })

  let injected = false
  for (const e of timeline) {
    const at = stamp(e.atNs)
    if (!inside(at)) continue
    const record = (counter, kind) => {
      if (counter) counts[counter]++
      events.push({ atNs: e.atNs, kind })
    }
    if (e.event === 'activated') {
      if (e.owner === 'target') {
        const planned = expected && at > trigger && !counts.expectedTakeovers
        if (planned) counts.expectedTakeovers++
        record('targetActivations', planned ? 'target_takeover' : 'target_activation')
      } else if (e.owner === 'other' && e.systemSurface === proxy) {
        record('notificationCenterActivations', 'notification_proxy')
      } else if (e.owner === 'other') record('otherExternalActivations', 'other_external')
      else if (e.owner === 'worker') record('workerActivations', 'worker_activation')
      else if (e.owner !== 'typist') record('unknownActivations', 'unknown_activation')
    } else if (e.event === 'injectedSwitch') injected = true
    else if (e.event === 'keyGain') injected = false
    else if (e.event === 'editorLoss') record('editorLosses', 'editor_loss')
    else if (e.event === 'keyLoss') {
      counts.keyLosses++
      if (e.front === 'typist' && e.active === true && e.editor === true && e.key === false) {
        if (injected) record('injectedLosses', 'injected_loss')
        else record('windowOnlyLosses', 'window_only')
      } else if (['other', 'target', 'worker'].includes(e.front)) record(null, e.front + '_loss')
      else record('unknownLosses', 'unknown_loss')
      injected = false
    }
  }
  events.sort((a, b) => (a.atNs === b.atNs ? 0 : stamp(a.atNs) < stamp(b.atNs) ? -1 : 1))
  output.complete = !invalidEvidence && !counts.unknownActivations && !counts.unknownLosses
  output.reason = invalidEvidence ? 'Invalid human evidence' : output.complete ? '' : 'Unknown foreground ownership'
  if (!invalidEvidence && !confirmations.size)
    output.recordingWarning = counts.notificationCenterActivations
      ? 'proxy_only'
      : output.complete
        ? 'unconfirmed'
        : 'unknown'
  // 归因与验收分离。即使受系统预警影响，原有失败也必须保留。
  output.strictPassed =
    output.complete &&
    !confirmations.size &&
    (!switching || counts.expectedTakeovers === 1) &&
    r.passed === true &&
    !r.error &&
    r.metrics?.passed !== false &&
    inspectForeground(r).verified
  return output
}

export function summarizeInterference(rows) {
  return summarizeClassifications(rows.map(classifyInterference))
}

export function summarizeClassifications(results) {
  const counts = filled(0)
  const observedTrials = filled(0)
  const warningStates = { confirmed: 0, proxy_only: 0, unconfirmed: 0, unknown: 0 }
  let completeTrials = 0
  let strictPasses = 0
  for (const result of results) {
    warningStates[result.recordingWarning]++
    if (result.complete) completeTrials++
    if (result.strictPassed) strictPasses++
    for (const k of counters)
      if (result.counts[k] !== null) {
        observedTrials[k]++
        counts[k] += result.counts[k]
      }
  }
  for (const k of counters) if (!observedTrials[k]) counts[k] = null
  return { trials: results.length, completeTrials, strictPasses, warningStates, counts, observedTrials }
}

// 通知代理已足以暂停批次，但不能单凭它判定通知的具体内容。
export function pauseForCapture(r) {
  return Boolean(
    r.notificationProxyNs ||
      r.interference?.counts?.notificationCenterActivations ||
      r.interference?.counts?.confirmedWarnings ||
      r.permissionDenied ||
      r.stream?.some(e => [-3801, -3817, -3821].includes(e.error) || [-3801, -3817, -3821].includes(e.code)) ||
      /SCStream (permission denied|stopped by user|stopped by system)/.test(r.error ?? ''),
  )
}
