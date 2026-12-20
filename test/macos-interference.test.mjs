import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readRows } from '../evals/cu/macos/focus-review.mjs'
import { classifyInterference, pauseForCapture, summarizeInterference } from '../evals/cu/macos/interference.mjs'

const time = i => String(10n ** 17n + BigInt(i))
const proxy = i => ({
  event: 'activated',
  owner: 'other',
  systemSurface: 'com.apple.UserNotificationCenter',
  atNs: time(i),
})
const human = i => ({ source: 'human', kind: 'screen_recording_warning', confirmed: true, atNs: time(i) })
const sample = (...timeline) => ({
  passed: true,
  acquired: time(2),
  baseline: { typist: { atNs: time(6) } },
  final: {
    typist: {
      active: true,
      firstResponder: true,
      front: 'typist',
      atNs: time(12),
      timeline: [{ event: 'keyGain', atNs: time(0) }, ...timeline],
    },
  },
})

test('notification activation is a proxy only and does not expose unrelated app details', () => {
  const r = sample(
    proxy(4),
    { event: 'activated', owner: 'other', systemSurface: 'notificationCenter', atNs: time(7) },
    { event: 'activated', owner: 'other', systemSurface: 'private', atNs: time(8) },
    { event: 'activated', owner: 'worker', atNs: time(9) },
  )
  const result = classifyInterference(r)
  assert.equal(result.recordingWarning, 'proxy_only')
  assert.equal(result.counts.notificationCenterActivations, 1)
  assert.equal(result.counts.otherExternalActivations, 2)
  assert.equal(result.counts.workerActivations, 1)
  assert.equal(result.counts.keyLosses, 0)
  assert.equal(result.strictPassed, false)
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('explicit confirmations deduplicate in the exact open interval and never erase a failure', () => {
  const r = sample(proxy(2), proxy(3), proxy(6), proxy(11), proxy(12), proxy(13))
  r.passed = false
  r.recordingWarnings = [human(2), human(3), human(3), human(6), human(11), human(12), human(13)]
  const before = structuredClone(r)
  const auto = classifyInterference(r)
  assert.equal(auto.recordingWarning, 'confirmed')
  assert.equal(auto.counts.confirmedWarnings, 3)
  assert.equal(auto.counts.notificationCenterActivations, 3)
  assert.equal(auto.strictPassed, false)
  assert.deepEqual(r, before)
  for (const typing of ['human', 'ime']) {
    const result = classifyInterference({ ...r, typing })
    assert.equal(result.counts.notificationCenterActivations, 1)
    assert.equal(result.counts.confirmedWarnings, 1)
    assert.ok(result.events.every(e => e.atNs === time(11)))
  }
  const noMarker = sample()
  assert.equal(classifyInterference(noMarker).recordingWarning, 'unconfirmed')
  assert.equal(classifyInterference({ ...noMarker, recordingWarnings: [human(5)] }).strictPassed, false)
  for (const bad of [
    { ...human(4), confirmed: false },
    { ...human(4), source: 'model' },
    { ...human(4), kind: 'other' },
    { ...human(4), atNs: Number(time(4)) },
    {},
  ]) {
    const result = classifyInterference({ ...noMarker, recordingWarnings: [bad] })
    assert.equal(result.recordingWarning, 'unknown')
    assert.equal(result.counts.confirmedWarnings, null)
    assert.equal(result.strictPassed, false)
  }
})

test('measurement gaps, reversed timelines and unknown ownership cannot establish zero interference', () => {
  for (const row of [
    {},
    { ...sample(), acquired: null },
    { ...sample(), acquired: time(12) },
    sample(proxy(9), proxy(4)),
    sample({ event: 'keyLoss', atNs: 'not a timestamp' }),
    { final: { typist: { atNs: time(10), timeline: [] } }, acquired: time(1) },
  ]) {
    const result = classifyInterference(row)
    assert.equal(result.complete, false)
    assert.equal(result.recordingWarning, 'unknown')
    assert.equal(result.counts.notificationCenterActivations, null)
    assert.equal(result.strictPassed, false)
  }
  const result = classifyInterference(
    sample(
      { event: 'activated', owner: 'unknown', atNs: time(3) },
      { event: 'keyLoss', atNs: time(4), front: 'unknown' },
      { event: 'editorLoss', atNs: time(5) },
    ),
  )
  assert.equal(result.counts.unknownActivations, 1)
  assert.equal(result.counts.unknownLosses, 1)
  assert.equal(result.counts.editorLosses, 1)
  assert.equal(result.complete, false)
  const noEvidence = summarizeInterference([{}])
  assert.equal(noEvidence.observedTrials.keyLosses, 0)
  assert.equal(noEvidence.counts.keyLosses, null)
})

test('target activation requires independent same-document evidence for intended switching', () => {
  const rows = readRows()
  const r = rows.find(e => e.id === 'control/s-switch')
  const expected = classifyInterference(r)
  assert.equal(expected.counts.targetActivations, 1)
  assert.equal(expected.counts.expectedTakeovers, 1)
  assert.equal(expected.strictPassed, true)
  for (const altered of [
    { ...r, trigger: 'focus' },
    { ...r, triggerNs: 'broken' },
    { ...r, triggerNs: r.final.typist.atNs },
  ]) {
    const result = classifyInterference(altered)
    assert.equal(result.counts.expectedTakeovers, 0)
    assert.equal(result.strictPassed, false)
  }
  assert.equal(classifyInterference(rows.find(e => e.id === 'priority/swiftui-typing')).counts.windowOnlyLosses, 1)
  const probe = classifyInterference(rows.find(e => e.id === 'priority/swiftui-loss'))
  assert.equal(probe.counts.injectedLosses, 1)
  assert.equal(probe.counts.windowOnlyLosses, 0)
})

test('the 97 original controls preserve strict verdicts, missing trials and warning provenance', () => {
  const rows = readRows()
  const totals = summarizeInterference(rows)
  assert.equal(totals.trials, 97)
  assert.equal(totals.strictPasses, 53)
  assert.equal(totals.counts.notificationCenterActivations, 7)
  assert.deepEqual(totals.warningStates, { confirmed: 0, proxy_only: 7, unconfirmed: 90, unknown: 0 })
  assert.deepEqual(summarizeInterference(rows.reverse()), totals)
  const withMissing = summarizeInterference([...rows, {}])
  assert.equal(withMissing.observedTrials.keyLosses, 97)
  assert.equal(withMissing.trials, 98)
  assert.equal(withMissing.warningStates.unknown, 1)
})

test('first authorization and frequent recording warnings remain separate, either stops the batch', () => {
  const report = sample(proxy(5))
  assert.equal(pauseForCapture({ interference: classifyInterference(report) }), true)
  report.recordingWarnings = [
    { ...human(5), category: 'initial_authorization' },
    { ...human(8), category: 'frequent' },
  ]
  const result = classifyInterference(report)
  assert.equal(result.counts.confirmedWarnings, 2)
  assert.equal(result.counts.initialAuthorizations, 1)
  assert.equal(result.counts.frequentWarnings, 1)
  assert.equal(pauseForCapture({ stream: [{ error: -3817 }] }), true)
  assert.equal(pauseForCapture({ interference: classifyInterference(sample()) }), false)
  assert.equal(
    classifyInterference({ ...report, recordingWarnings: [human(5), ...report.recordingWarnings] }).complete,
    false,
  )
})

test('conflicting confirmations stay unknown and never select a category by input order', () => {
  const markers = [
    { ...human(5), category: 'initial_authorization' },
    { ...human(5), category: 'frequent' },
  ]
  const r = { ...sample(proxy(4)), recordingWarnings: markers }
  const result = classifyInterference(r)
  assert.deepEqual(result, classifyInterference({ ...r, recordingWarnings: markers.toReversed() }))
  assert.equal(result.recordingWarning, 'unknown')
  assert.equal(result.strictPassed, false)
  assert.equal(result.counts.confirmedWarnings, null)
  assert.equal(result.counts.initialAuthorizations, null)
  assert.equal(result.counts.frequentWarnings, null)
  assert.equal(result.counts.notificationCenterActivations, 1)
  assert.equal(
    result.events.some(e => e.kind === 'confirmed_warning'),
    false,
  )
  const totals = summarizeInterference([sample(), r])
  assert.equal(totals.trials, 2)
  assert.equal(totals.strictPasses, 1)
  assert.equal(totals.observedTrials.confirmedWarnings, 1)
  assert.equal(totals.warningStates.unknown, 1)
})
