import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assessTrial, inputWindow } from '../evals/cu/macos/evidence.mjs'
import { manualProgress, matchesGeneratedPrefix } from '../evals/cu/macos/typing.mjs'

const at = i => String(10n ** 17n + BigInt(i))
const base = 'abcdefgh12345678ijklmnop23456789qrstuvwx34567890'
const document = windowId => ({ windowId, text: '', previews: 0, status: 'Waiting', changes: [] })
const text = (i, length) => ({ atNs: at(i), kind: 'text', length })

function trial(mode) {
  const takeover = mode === 'takeover'
  const manual = ['human', 'ime'].includes(mode)
  const expected = manual
    ? mode === 'ime'
      ? '你好世界'
      : 'abcd'
    : mode === 'takeover'
      ? base.slice(0, 4)
      : base.repeat(mode === 'burst' ? 30 : 10)
  const baseline = {
    target: { role: 'target', pid: 1, active: false, atNs: at(1), A: document(1), B: document(2), focusEvents: [] },
    typist: {
      role: 'typist',
      pid: 2,
      windowId: 3,
      active: true,
      firstResponder: true,
      keyWindow: 'Picidae Typist',
      front: 'typist',
      composing: false,
      atNs: at(1),
      started: manual,
      text: '',
      changes: [],
      focusEvents: [],
      focusLosses: 0,
      editorFocusEvents: [],
      editorFocusLosses: 0,
      typingReadyAt: null,
      generatedKeyDowns: 0,
      localKeyDowns: 0,
      transferAttempts: 0,
      composingAt: [],
      markedTransitions: [],
    },
  }
  const final = structuredClone(baseline)
  const { target, typist } = final
  target.atNs = typist.atNs = at(20000)
  typist.text = expected
  typist.changes = Array.from(expected, (_, i) => text(10 + i * 10, i + 1))
  typist.localKeyDowns = expected.length
  if (manual) typist.typingReadyAt = at(2)
  else typist.generatedKeyDowns = expected.length
  if (mode === 'ime') {
    typist.composingAt = [at(23)]
    typist.markedTransitions = [
      { atNs: at(21), active: true },
      { atNs: at(26), active: false },
    ]
  }
  target.A.text = 'Sample'
  target.A.changes = [text(13, 6)]
  const r = {
    scenario: takeover ? 'm4' : 'm5',
    typing: mode,
    typingEvidenceVersion: 2,
    takeover,
    baseline,
    final,
    expected,
    trace: [],
    audit: [],
  }
  const pair = (op, t) => {
    r.trace.push({ op, track: 'ax', tier: 1, decision: 'dispatched' })
    r.audit.push({ event: 'dispatch', op, atNs: at(t) }, { event: 'returned', op, atNs: at(t + 4) })
  }
  pair('fill', 12)
  if (!takeover) {
    pair('click', 28)
    target.A.previews = 1
    target.A.status = 'Ready Sample'
    target.A.changes.push({ atNs: at(31), kind: 'preview', length: 6 })
  } else {
    Object.assign(r, {
      trigger: 'focusB',
      phase: 'mid',
      issuedCount: 4,
      triggerNs: at(41),
      interrupted: 'User takeover',
    })
    r.audit.push({ event: 'interrupt', atNs: at(43) })
    target.focusEvents = ['gain', 'loss'].map((event, i) => ({ event, window: 'Picidae B', atNs: at(44 + i) }))
    typist.focusEvents = ['loss', 'gain'].map((event, i) => ({ event, window: 'Picidae Typist', atNs: at(44 + i) }))
    typist.focusLosses = 1
  }
  return r
}

test('M5 exact keyboard counts, unrounded call windows and both original loads', () => {
  assert.equal(base.length, 48)
  for (const mode of ['burst', 'sustained', 'stress']) {
    const r = trial(mode)
    const metric = assessTrial(r)
    assert.equal(metric.passed, true)
    assert.equal(metric.inputTelemetry.generatedKeys, mode === 'burst' ? 1440 : 480)
    assert.equal(metric.inputWindow.click.edits, 1)
    r.audit[3].atNs = at(30)
    assert.equal(assessTrial(r).passed, false)
    r.audit[3].atNs = at(32)
    r.final.typist.changes.splice(21, 1)
    assert.equal(assessTrial(r).passed, false)
  }
  assert.deepEqual(inputWindow([10n, 20n], 10n, 20n), { durationNs: '10', edits: 0, gapBeforeNs: '0', gapAfterNs: '0' })
  assert.equal(inputWindow([10n, 9n], 10n, 20n), null)
})

test('M5 manual trial excludes paste, premature changes and synthetic typing', () => {
  const clean = trial('human')
  assert.ok(assessTrial(clean).passed)
  assert.equal(manualProgress(clean.final.typist), 4)
  for (const key of ['transferAttempts', 'generatedKeyDowns', 'typingReadyAt', 'localKeyDowns']) {
    const t = trial('human')
    t.final.typist[key] = key === 'typingReadyAt' ? at(12) : 1
    assert.equal(assessTrial(t).passed, false)
  }
  const composing = trial('ime')
  assert.ok(assessTrial(composing).passed)
  assert.equal(manualProgress({ ...composing.final.typist, composing: true }), 0)
  assert.throws(() => manualProgress({ ...composing.final.typist, transferAttempts: 1 }))
  composing.final.typist.markedTransitions.pop()
  assert.equal(assessTrial(composing).passed, false)
})

test('M4 takeover requires the actual issued prefix and completed fill between early and final edits', () => {
  const r = trial('takeover')
  assert.ok(assessTrial(r).passed)
  assert.equal(matchesGeneratedPrefix(base + 'a', 49), true)
  for (const mutate of [
    t => {
      t.typing = 'none'
    },
    t => {
      t.issuedCount = 1
    },
    t => {
      t.trigger = 'focus'
    },
    t => {
      t.phase = 'early'
    },
    t => {
      t.expected = t.final.typist.text = 'dcba'
    },
    t => {
      t.final.typist.changes[1].length = 3
    },
    t => {
      t.final.typist.changes.at(-1).atNs = at(41)
    },
    t => {
      t.final.typist.changes[0].atNs = at(12)
    },
  ]) {
    const row = trial('takeover')
    mutate(row)
    assert.equal(assessTrial(row).passed, false)
  }
})
