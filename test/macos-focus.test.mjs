import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { inspectForeground, requireTypist, verifyLossCancellation } from '../evals/cu/macos/foreground.mjs'
import { readRows, review, table, trials } from '../evals/cu/macos/focus-review.mjs'
import { typeDuringActions } from '../evals/cu/macos/typing.mjs'
import { windowPerformer } from '../src/native.ts'

test('a premature or additional loss cannot masquerade as the prescribed round trip', () => {
  const data = readRows()
  const early = data.find(r => r.id === 'control/e-switch')
  const ok = data.find(r => r.id === 'control/s-switch')
  assert.ok(early.passed)
  assert.equal(inspectForeground(early).verified, false)
  assert.match(inspectForeground(early).reason, /premature/)
  assert.ok(inspectForeground(ok).verified)
  const events = ok.final.typist.timeline
  events.splice(-1, 0, { event: 'activated', owner: 'other', atNs: String(BigInt(events.at(-1).atNs) - 1n) })
  assert.equal(inspectForeground(ok).verified, false)
  assert.throws(() => requireTypist(ok.final.typist, ok.acquired), /lost foreground/)
})

test('cancellation needs a real key loss inside an active request, native interruption and unchanged documents', () => {
  const source = readRows().find(r => r.id === 'regression/swiftui-loss')
  assert.equal(source.passed, false)
  assert.ok(verifyLossCancellation(source).verified)
  for (const mutate of [
    r => r.audit.pop(),
    r => r.audit.push({ event: 'dispatch' }),
    r => r.final.target.B.changes.push({ kind: 'text' }),
    r => {
      r.calls[0].abortMs = null
    },
    r => {
      r.final.typist.timeline = r.final.typist.timeline.filter(e => e.event !== 'keyLoss')
    },
    r => {
      r.calls[0].endedNs = r.calls[0].startedNs
    },
    r => {
      r.trace[0].frame.windowId = r.final.target.B.windowId
    },
  ]) {
    const r = structuredClone(source)
    mutate(r)
    assert.equal(verifyLossCancellation(r).verified, false)
  }
  const setup = readRows().find(r => r.id === 'repeatFocus/electron-setup')
  assert.ok(verifyLossCancellation(setup).verified)
  setup.audit.shift()
  assert.equal(verifyLossCancellation(setup).verified, false)
})

test('a failed typing lane immediately aborts vision even if the late locator returns a point', async () => {
  const ctl = new AbortController()
  const requests = []
  const started = Promise.withResolvers()
  const locate = async () => {
    started.resolve()
    await new Promise(resolve => ctl.signal.addEventListener('abort', resolve, { once: true }))
    return { x: 1, y: 2, status: 'visible' }
  }
  const perform = windowPerformer({
    routing: 'vision',
    signal: ctl.signal,
    locate,
    request: async cmd => {
      requests.push(cmd)
      return { width: 10, height: 10, png: 'AA==', seq: 1 }
    },
  })
  let count = 0
  const typist = {
    request: async () => {
      if (count === 8) {
        await started.promise
        throw Error('intentional loss')
      }
      count += 8
      return { length: count }
    },
  }
  await assert.rejects(
    typeDuringActions({
      stress: true,
      typist,
      session: { perform },
      expected: 'x'.repeat(48),
      steps: [{ op: 'fill', target: 'Title', value: 'Sample' }],
      check: assert.ok,
      waitFor: async (read, ok) => {
        while (!ok(await read())) await new Promise(r => setImmediate(r))
      },
      cancel: error => ctl.abort(error),
    }),
    /intentional loss/,
  )
  assert.equal(ctl.signal.aborted, true)
  assert.deepEqual(requests, ['prepare'])
})

test('retest reproduces from disjoint collections and rejects gaps or weakened evidence', () => {
  const data = readRows()
  assert.equal(data.length, trials.length)
  const output = readFileSync(new URL('../results/cu/macos-focus/metrics.md', import.meta.url), 'utf8')
  assert.equal(table(review(data.reverse())), output)
  assert.throws(() => review(data.slice(1)), /missing/)
  assert.throws(() => review([...data, data[0]]), /Duplicate/)
  const mixed = structuredClone(data)
  mixed.find(r => r.locator === 'terra').locator = 'mock'
  assert.throws(() => review(mixed), /Incorrect comparison/)
  const late = data.find(r => r.id === 'paired/swiftui-burst')
  late.final.typist.changes = []
  assert.throws(() => review(data), /Invalid input overlap/)
})

test('capture shutdown comparison uses distinct binaries, native interruption and matched window evidence', () => {
  const rows = readRows()
  const evidence = review(rows)
  for (const name of ['compare/pre-swiftui-terra', 'confirm/pre-electron-terra']) {
    const before = evidence.find(e => e.id === name)
    const after = evidence.find(e => e.id === name.replace('pre-', 'post-'))
    assert.notEqual(before.r.version.workerSha256, after.r.version.workerSha256)
    for (const e of [before, after]) {
      assert.equal(e.capturing, true)
      assert.equal(e.r.settleMs, 1000)
      assert.equal(e.r.workerExit.code, 0)
      assert.equal(e.r.metrics.newDispatchesAfterTakeover, 0)
      assert.equal(e.attempts, 1)
    }
    assert.ok(before.r.final.typist.timeline.some(e => e.systemSurface === 'com.apple.UserNotificationCenter'))
    assert.equal(before.strict, false)
    assert.equal(after.strict, true)
  }
  const changed = structuredClone(rows)
  changed.find(r => r.id === 'compare/pre-swiftui-terra').version.workerSha256 = changed.find(
    r => r.id === 'compare/post-swiftui-terra',
  ).version.workerSha256
  assert.throws(() => review(changed), /Incorrect comparison/)
  rows.find(r => r.id === 'confirm/post-electron-terra').settleMs = 250
  assert.throws(() => review(rows), /Insufficient observation/)
})
