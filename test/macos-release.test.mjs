import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { table, verifyRelease, readRelease } from '../evals/cu/macos-release-report.mjs'
import { releasePlan } from '../evals/cu/macos/release.mjs'
import { startupProof } from '../evals/cu/macos/preemption.mjs'

test('frozen release retains all trials, including failures, and rejects swapped builds', () => {
  const { rows, frozen } = readRelease()
  assert.equal(releasePlan.filter(t => t.manual).length, 4)
  assert.equal(rows.length, releasePlan.length)
  assert.equal(
    table(verifyRelease(rows.reverse(), frozen)),
    readFileSync(new URL('../results/cu/macos-release/metrics.md', import.meta.url), 'utf8'),
  )
  assert.throws(() => verifyRelease([...rows, rows[0]], frozen), /plan/)
  assert.throws(() => verifyRelease(rows.slice(1), frozen), /plan/)
  rows[0].version.workerSha256 = 'not-frozen'
  assert.throws(() => verifyRelease(rows, frozen), /mismatch/)
})

test('start cancellation requires the actual callback boundary, no dispatch and a clean stop', () => {
  const { rows } = readRelease()
  const r = rows.find(t => t.id === 'start-cancel')
  assert.ok(startupProof(r).passed)
  for (const mutate of [
    d => {
      d.stream[0].startedCallbackNs = null
    },
    d => {
      d.stream[0].startedCallbackNs = d.audit[0].atNs
    },
    d => {
      d.stream[1].stopCode = 6
    },
    d => {
      d.workerExit.code = 2
    },
    d => {
      d.final.target.B.changes.push({ kind: 'text' })
    },
    d => {
      d.audit.push({ event: 'dispatch', op: 'fill' })
    },
  ]) {
    const other = structuredClone(r)
    mutate(other)
    assert.ok(!startupProof(other).passed)
  }
})

test('human publication has no typed content, window IDs, or event timestamps', () => {
  const { rows } = readRelease()
  const manual = rows.filter(r => r.typing === 'human' || r.typing === 'ime')
  assert.equal(manual.length, 4)
  assert.doesNotMatch(
    JSON.stringify(manual),
    /"(text|atNs|windowId|pid|changes|timeline|composingAt|startedNs|point|png)"|picidae 1234|你好世界|\/Users\//,
  )
  for (const row of manual.filter(r => r.passed)) {
    assert.equal(row.telemetry.generatedKeys, 0)
    assert.equal(row.telemetry.transferAttempts, 0)
    assert.equal(row.received, row.expected)
    if (row.typing === 'ime') assert.ok(row.telemetry.markedIntervals > 0 && row.markedUpdates > 0)
  }
})

test('manual retries are distinct, same-build, sanitized and cannot promote initial failures', async () => {
  const { verifySupplement } = await import('../evals/cu/macos-release-report.mjs')
  const { rows, frozen } = readRelease()
  const extra = JSON.parse(
    readFileSync(new URL('../results/cu/macos-release/manual-supplement.json', import.meta.url), 'utf8'),
  )
  assert.equal(verifySupplement(extra, rows, frozen).length, 3)
  assert.doesNotMatch(
    JSON.stringify(extra),
    /"(text|atNs|windowId|pid|changes|timeline|composingAt|startedNs|point|png)"|picidae 1234|你好世界|\/Users\//,
  )
  assert.equal(rows.filter(r => ['human', 'ime'].includes(r.typing) && r.passed).length, 1)
  assert.throws(() => verifySupplement([...extra, extra[0]], rows, frozen))
  for (const mutate of [
    r => {
      r.version.fixtureSha256 = 'different'
    },
    r => {
      r.telemetry.transferAttempts = 1
    },
    r => {
      r.editsDuringLocation[0] = 0
    },
    r => {
      r.trace[0].sameWindow = false
    },
  ]) {
    const bad = structuredClone(extra)
    mutate(bad[0])
    assert.throws(() => verifySupplement(bad, rows, frozen))
  }
})
