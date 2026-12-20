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
    target: { role: 'target', pid: 3, active: false, atNs: at(1), focusEvents: [], A: doc(10), B: doc(11) },
    typist: {
      role: 'typist',
      pid: 4,
      windowId: 12,
      active: true,
      keyWindow: 'Picidae Typist',
      firstResponder: true,
      atNs: at(1),
      text: '',
      composing: false,
      changes: [],
      focusEvents: [],
      editorFocusEvents: [],
      focusLosses: 0,
      editorFocusLosses: 0,
    },
  }
  const final = structuredClone(baseline)
  const { target, typist } = final
  target.atNs = typist.atNs = at(20)
  target.A.text = 'Sample'
  target.A.changes.push({ kind: 'text', atNs: at(7), length: 6 })
  const data = {
    takeover,
    typing: takeover ? 'none' : 'human',
    baseline,
    final,
    audit: pair('fill', 5),
    trace: [action('fill')],
  }
  if (takeover) {
    data.triggerNs = at(8)
    data.interrupted = 'User takeover'
    data.audit.push({ event: 'interrupt', atNs: at(9) })
    target.focusEvents.push(
      { event: 'gain', window: 'Picidae A', atNs: at(10) },
      { event: 'loss', window: 'Picidae A', atNs: at(13) },
    )
    typist.focusLosses = 1
    typist.focusEvents.push(
      { event: 'loss', window: 'Picidae Typist', atNs: at(9) },
      { event: 'gain', window: 'Picidae Typist', atNs: at(14) },
    )
  } else {
    data.audit.push(...pair('click', 10))
    data.trace.push(action('click'))
    target.A.status = 'Ready Sample'
    target.A.previews = 1
    target.A.changes.push({ kind: 'preview', atNs: at(12), length: 6 })
    data.expected = typist.text = 'abc'
    typist.changes = [2, 8, 11].map((n, i) => ({ atNs: at(n), kind: 'text', length: i + 1 }))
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
  for (const event of sibling.final.target.focusEvents) event.window = 'Picidae B'
  assert.equal(assessTrial(sibling).passed, true)

  const closed = { ...trial(true), trigger: 'closeA', interrupted: 'Window disappeared' }
  closed.final.target.focusEvents = []
  closed.final.typist.focusEvents = []
  closed.final.typist.focusLosses = 0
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

function frameworkTrial(framework, takeover, electronAX = 'manual') {
  const t = trial(takeover)
  t.framework = framework
  t.baseline.target.role = t.final.target.role = framework
  t.baseline.target.B.firstResponder = true
  t.final.target.B.firstResponder = framework !== 'swiftui'
  const swift = framework === 'swiftui'
  t.axMode = swift ? 'swiftui' : electronAX === 'manual' ? 'electron' : 'standard'
  if (!swift) {
    t.electronAX = electronAX
    t.baseline.target.requestedAX = t.final.target.requestedAX = electronAX === 'app'
  }
  t.final.target.A.changes[0].source = swift ? 'binding' : 'input'
  const event = swift ? 'field_focus' : 'manual_ax'
  const stamp = swift ? 3 : -2
  const op = swift ? 'fill' : null
  if (t.axMode !== 'standard')
    t.audit.unshift({ event, op, atNs: at(stamp) }, { event: event + '_returned', op, atNs: at(stamp + 1) })
  return t
}

test('SwiftUI and Electron require independent model updates and scoped AX preparation', () => {
  for (const framework of ['swiftui', 'electron']) {
    for (const takeover of [false, true]) {
      const make = () => frameworkTrial(framework, takeover)
      assert.equal(assessTrial(make()).passed, true)
      for (const corrupt of [
        t => t.audit.shift(),
        t => {
          t.audit[0].atNs = at(13)
        },
        t => {
          t.final.target.role = 'other'
        },
        t => {
          t.final.target.A.changes = []
        },
        t => {
          t.final.target.A.changes[0].atNs = at(3)
        },
        t => {
          t.final.target.B.changes.push({ kind: 'text', length: 0, atNs: at(5) })
        },
        t => {
          t.audit.push({ event: 'field_focus', atNs: at(16) })
        },
      ]) {
        const t = make()
        corrupt(t)
        assert.equal(assessTrial(t).passed, false, String(corrupt))
      }
    }
  }
  const bad = frameworkTrial('swiftui', false)
  bad.final.target.A.changes[0].source = 'AXValue'
  assert.equal(assessTrial(bad).passed, false)
})

test('SwiftUI requires checked field focus during input, preceding model and preview effects', () => {
  for (const mutate of [
    d => {
      d.axMode = 'standard'
      d.audit.splice(0, 2)
    },
    d => {
      d.audit[1].op = 'click'
    },
    d => {
      d.final.typist.changes[0].atNs = at(4)
    },
    d => {
      d.final.target.A.changes[0].atNs = at(13)
    },
    d => {
      d.final.target.A.changes[0].atNs = at(11)
    },
    d => {
      delete d.baseline.target.B.firstResponder
    },
    d => {
      delete d.final.target.A.changes[1].atNs
    },
    d => {
      d.final.target.A.changes[1].length = 0
    },
    d => {
      d.final.target.A.changes.reverse()
    },
  ]) {
    const d = frameworkTrial('swiftui', false)
    mutate(d)
    assert.equal(assessTrial(d).passed, false, String(mutate))
  }
})

test('Electron distinguishes manual, default, and app AX paths and requires renderer-side text evidence', () => {
  for (const path of ['manual', 'default', 'app']) {
    for (const source of ['input', 'change', 'snapshot']) {
      const d = frameworkTrial('electron', false, path)
      d.final.target.A.changes[0].source = source
      assert.equal(assessTrial(d).passed, true)
    }
    for (const mutate of [
      d => {
        d.axMode = d.axMode === 'electron' ? 'standard' : 'electron'
      },
      d => {
        d.electronAX = 'other'
      },
      d => {
        delete d.axMode
      },
      d => {
        d.baseline.target.requestedAX = d.final.target.requestedAX = path !== 'app'
      },
      d => {
        d.final.target.A.changes[0].source = 'click'
      },
      d => {
        d.final.target.A.changes[0].source = 'binding'
      },
      d => {
        delete d.final.target.A.changes[0].source
      },
    ]) {
      const d = frameworkTrial('electron', false, path)
      mutate(d)
      assert.equal(assessTrial(d).passed, false, String(mutate))
    }
  }
})

test('M4 rejects Typist interference before takeover and missing or reversed focus evidence', () => {
  for (const mutate of [
    d => {
      d.final.typist.focusEvents[0].atNs = at(7)
    },
    d => {
      d.final.typist.focusEvents.reverse()
    },
    d => {
      d.final.target.focusEvents[1].window = 'Picidae B'
    },
    d => {
      d.final.target.focusEvents.pop()
    },
    d => {
      delete d.final.typist.focusEvents
    },
    d => {
      d.final.typist.editorFocusLosses++
    },
    d => {
      d.final.typist.active = false
    },
    d => {
      d.final.typist.text = 'x'
    },
    d => {
      d.baseline.typist.composing = true
    },
  ]) {
    const d = frameworkTrial('swiftui', true)
    mutate(d)
    assert.equal(assessTrial(d).passed, false, String(mutate))
  }
})

test('M5 requires committed input and a consistent focus history even if the final string matches', () => {
  for (const mutate of [
    d => {
      delete d.typing
    },
    d => {
      d.final.typist.composing = true
    },
    d => {
      d.final.typist.changes.at(-1).length--
    },
    d => {
      d.final.typist.editorFocusEvents.push({ event: 'loss', atNs: at(8) })
    },
    d => {
      d.baseline.typist.focusEvents.push({ event: 'gain', atNs: at(0) })
    },
    d => {
      d.final.typist.focusEvents.push({ event: 'loss', atNs: at(8) })
    },
  ]) {
    const d = trial(false)
    mutate(d)
    assert.equal(assessTrial(d).passed, false, String(mutate))
  }
  const legacy = trial(false)
  delete legacy.baseline.typist.composing
  delete legacy.final.typist.composing
  assert.equal(assessTrial(legacy).passed, true)
})
