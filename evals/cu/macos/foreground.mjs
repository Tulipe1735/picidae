// 系统激活、key window 和编辑器是三条独立证据。不能用末态或次数抵销中途异常。
const lost = new Set(['keyLoss', 'editorLoss', 'resignedActive'])
export function observeLoss(event) {
  return lost.has(event.event) || (event.event === 'activated' && event.owner !== 'typist')
}

export function inspectForeground(r) {
  const t = r.final?.typist
  const events = t?.timeline
  const switching = ['focus', 'focusB'].includes(r.trigger)
  const since = r.typing === 'human' || r.typing === 'ime' ? r.baseline?.typist.atNs : r.acquired
  if (!Array.isArray(events) || !since || !t.atNs) return { verified: false, reason: 'Incomplete foreground evidence' }
  const selected = events.filter(e => BigInt(e.atNs) > BigInt(since))
  const activations = selected.filter(e => e.event === 'activated')
  const keyLosses = selected.filter(e => e.event === 'keyLoss')
  const external = activations.filter(e => e.owner !== 'target' && e.owner !== 'typist')
  const reasons = []
  if (
    !events.some(e => e.event === 'keyGain' && BigInt(e.atNs) <= BigInt(since)) ||
    selected.some((e, i) => BigInt(e.atNs) >= BigInt(t.atNs) || (i && BigInt(e.atNs) <= BigInt(selected[i - 1].atNs)))
  )
    reasons.push('Invalid foreground timeline')
  if (external.length) reasons.push('Unexpected application activation')
  if (!t.active || !t.firstResponder || t.front !== 'typist') reasons.push('Typist not foreground at end')
  if (switching) {
    const start = r.triggerNs && BigInt(r.triggerNs)
    const after = selected.filter(e => start && BigInt(e.atNs) > start)
    if (!start || selected.some(e => observeLoss(e) && BigInt(e.atNs) <= start))
      reasons.push('Missing trigger or premature loss')
    const owners = after.filter(e => e.event === 'activated').map(e => e.owner)
    const keys = after.filter(e => e.event === 'keyLoss' || e.event === 'keyGain').map(e => e.event)
    if (
      owners.join() !== 'target,typist' ||
      keys.join() !== 'keyLoss,keyGain' ||
      after.some(e => e.event === 'editorLoss') ||
      after.filter(e => e.event === 'resignedActive').length !== 1
    )
      reasons.push('Unconfirmed foreground round trip')
  } else if (selected.some(observeLoss)) reasons.push('Unexpected foreground loss')
  return {
    verified: !reasons.length,
    reason: reasons.join(' / '),
    owners: activations.map(e => e.owner),
    external: external.length,
    keyLosses: keyLosses.length,
  }
}

export function requireTypist(snapshot, origin) {
  if (
    !snapshot.active ||
    !snapshot.firstResponder ||
    snapshot.front !== 'typist' ||
    snapshot.timeline.some(e => BigInt(e.atNs) > BigInt(origin) && observeLoss(e))
  )
    throw Error('Typist lost foreground before intervention')
}

// 只有在定位进行中确实切走，收到了终态，且没有任何业务调用或字段聚焦，才能确认保护。
export function verifyLossCancellation(r) {
  const f = r.final
  const timeline = f?.typist.timeline ?? []
  const marker = timeline.find(e => e.event === 'injectedSwitch')
  const loss = timeline.find(e => e.event === 'keyLoss' && marker && BigInt(e.atNs) > BigInt(marker.atNs))
  const interrupt = r.audit?.find(e => e.event === 'interrupt')
  const call = r.calls?.[0]
  const setup = r.fault === 'setup-loss'
  const before = setup ? r.setupBaseline : r.baseline?.target
  if (!r.auditComplete || !before || !f || !marker || !loss || !interrupt) return { verified: false }
  if (
    !setup &&
    (!call?.startedNs || !call.endedNs || call.abortMs == null || r.calls.length !== 1 || call.op !== 'fill')
  )
    return { verified: false }
  const at = BigInt(loss.atNs)
  const expected = r.axMode === 'electron' ? 'manual_ax,manual_ax_returned,interrupt' : 'interrupt'
  const stage = setup
    ? !r.calls.length &&
      !r.trace.length &&
      r.audit[1]?.event === 'manual_ax_returned' &&
      BigInt(r.audit[1].atNs) < BigInt(marker.atNs)
    : BigInt(call.startedNs) < BigInt(marker.atNs) &&
      at < BigInt(call.endedNs) &&
      r.trace.length === 1 &&
      r.trace[0].decision === 'blocked' &&
      r.trace[0].frame?.windowId === f.target.A.windowId
  const verified =
    stage &&
    r.audit.map(e => e.event).join() === expected &&
    at < BigInt(interrupt.atNs) &&
    BigInt(interrupt.atNs) < BigInt(f.target.atNs) &&
    before.pid === f.target.pid &&
    ['A', 'B'].every(
      k =>
        f.target[k].windowId === before[k].windowId &&
        !f.target[k].changes.length &&
        !f.target[k].text &&
        f.target[k].previews === 0 &&
        f.target[k].status === 'Waiting',
    )
  return { verified, lossToInterruptMs: Number(BigInt(interrupt.atNs) - at) / 1e6 }
}
