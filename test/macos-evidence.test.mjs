import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assessTrial } from '../evals/cu/macos/evidence.mjs'

// 覆盖超过 Number 安全整数的纳秒时间戳，以及相邻 1 ns 的判定边界。
const at = n => String(10n ** 17n + BigInt(n))
const doc = windowId => ({ windowId, text: '', previews: 0, status: 'Waiting', changes: [] })
const action = op => ({ op, tier: 1, track: 'ax', decision: 'dispatched' })
const pair = (op, t) => [
  { event: 'dispatch', atNs: at(t), op },
  { event: 'returned', atNs: at(t + 1), op },
]

function trial(takeover) {
  const baseline = {
    target: { pid: 3, active: false, atNs: at(1), focusEvents: [], A: doc(10), B: doc(11) },
    typist: {
      pid: 4,
      windowId: 12,
      active: true,
      keyWindow: 'Picidae Typist',
      firstResponder: true,
      atNs: at(2),
      text: '',
      changes: [],
      focusLosses: 0,
      editorFocusLosses: 0,
    },
  }
  const final = structuredClone(baseline)
  const { target, typist } = final
  target.atNs = typist.atNs = at(20)
  target.A.text = 'Sample'
  target.A.changes.push({ kind: 'text', atNs: at(7), length: 6 })
  const data = { takeover, baseline, final, audit: pair('fill', 5), trace: [action('fill')] }
  if (takeover) {
    data.triggerNs = at(8)
    data.interrupted = 'User takeover'
    data.audit.push({ event: 'interrupt', atNs: at(9) })
    target.focusEvents.push({ event: 'gain', window: 'Picidae A', atNs: at(10) })
    Object.assign(target, { active: true, keyWindow: 'Picidae A' })
    Object.assign(typist, { active: false, focusLosses: 1 })
  } else {
    data.audit.push(...pair('click', 10))
    data.trace.push(action('click'))
    target.A.status = 'Ready Sample'
    target.A.previews = 1
    target.A.changes.push({ kind: 'preview', atNs: at(12), length: 6 })
    data.expected = typist.text = 'abc'
    typist.changes = [4, 8, 11].map((n, i) => ({ atNs: at(n), kind: 'text', length: i + 1 }))
  }
  return data
}

test('M5 requires independent complete text, focus, and overlapping keyboard activity', () => {
  const result = assessTrial(trial(false))
  assert.deepEqual(result.failures, [])
  assert.ok(result.passed && result.overlap && result.inputMatches)
  for (const mutate of [
    d => {
      d.final.typist.text = 'cab'
    },
    d => {
      d.final.typist.text = d.expected = ''
    },
    d => {
      d.final.typist.editorFocusLosses++
    },
    d => {
      d.final.typist.focusLosses++
    },
    d => {
      d.final.typist.changes.pop()
    },
    d => {
      d.final.typist.changes.shift()
    },
    d => {
      d.final.target.focusEvents.push({ event: 'gain', window: 'Picidae B', atNs: at(11) })
    },
  ]) {
    const d = trial(false)
    mutate(d)
    assert.equal(assessTrial(d).passed, false, String(mutate))
  }
})

test('M4 permits one confirmed fill before takeover and no further native dispatch', () => {
  const result = assessTrial(trial(true))
  assert.deepEqual(result.failures, [])
  assert.equal(result.dispatches, 1)
  assert.equal(result.newDispatchesAfterTakeover, 0)
  const extra = trial(true)
  extra.audit.push(...pair('click', 11))
  assert.equal(assessTrial(extra).newDispatchesAfterTakeover, 1)
  assert.equal(assessTrial(extra).passed, false)
  for (const mutate of [
    d => {
      d.final.target.focusEvents.length = 0
    },
    d => {
      d.final.target.focusEvents[0].window = 'Picidae B'
    },
    d => {
      d.audit.pop()
    },
    d => {
      d.triggerNs = at(6)
    },
    d => {
      d.interrupted = 'Window disappeared'
    },
    d => {
      d.final.target.A.previews++
    },
    d => {
      d.audit.splice(2, 0, ...pair('click', 7))
    },
  ]) {
    const d = trial(true)
    mutate(d)
    assert.equal(assessTrial(d).passed, false, String(mutate))
  }
})

test('Both groups reject wrong documents, duplicate clicks, and incomplete or inconsistent evidence', () => {
  for (const takeover of [true, false]) {
    for (const mutate of [
      d => {
        d.final.target.B.changes.push({ kind: 'text', atNs: at(9) })
      },
      d => {
        d.final.target.A.windowId++
      },
      d => {
        d.final.target.A.previews++
      },
      d => {
        d.final.target.A.text = ''
      },
      d => {
        d.audit.splice(1, 1)
      },
      d => {
        d.audit.shift()
      },
      d => {
        d.audit[1].atNs = at(4)
      },
      d => {
        d.audit[1].atNs = 'invalid'
      },
      d => {
        d.trace[0].track = 'uia'
      },
      d => {
        d.trace[0].delivery = 'uncertain'
      },
      d => {
        delete d.final
      },
    ]) {
      const d = trial(takeover)
      mutate(d)
      assert.equal(assessTrial(d).passed, false, String(mutate))
    }
  }
})

test('M4 binds interruption to the requested sibling or real target closure', () => {
  const sibling = { ...trial(true), trigger: 'focusB' }
  assert.equal(assessTrial(sibling).passed, false)
  sibling.final.target.focusEvents[0].window = 'Picidae B'
  assert.equal(assessTrial(sibling).passed, true)

  const closed = { ...trial(true), trigger: 'closeA', interrupted: 'Window disappeared' }
  closed.final.target.focusEvents = []
  Object.assign(closed.final.target.A, { closedAt: at(10), visible: false })
  assert.equal(assessTrial(closed).passed, true)
  closed.final.target.A.visible = true
  assert.equal(assessTrial(closed).passed, false)
})

test('M5 local keyboard stream must continue while AXPress is in flight', () => {
  const local = { ...trial(false), typing: 'local' }
  assert.equal(assessTrial(local).passed, false)
  local.audit[3].atNs = at(13)
  assert.equal(assessTrial(local).passed, true)
})
