import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { audit, readOriginal, renderAudit } from '../evals/cu/macos/failure-audit.mjs'

test('all 23 strict failures are classified exactly once and reproduce the report byte for byte', () => {
  const original = readOriginal()
  const failures = audit(original.reverse())
  assert.equal(original.length, 76)
  assert.equal(failures.length, 23)
  assert.deepEqual(
    failures.map(r => r.id).sort(),
    original
      .filter(r => !r.passed)
      .map(r => r.id)
      .sort(),
  )
  const counts = {}
  for (const r of failures) counts[r.group] = (counts[r.group] ?? 0) + 1
  assert.deepEqual(counts, { focus: 10, adapter: 3, fixture: 2, setup: 2, exposure: 2, overlap: 3, ambiguity: 1 })
  assert.deepEqual(
    Buffer.from(renderAudit(failures)),
    readFileSync(new URL('../results/cu/macos-failure-audit.md', import.meta.url)),
  )
  assert.deepEqual(original, readOriginal().reverse())
})

test('first-loss evidence distinguishes in-flight fills, post-fill focus loss, and coverage-only retries', () => {
  const failures = audit(readOriginal())
  assert.deepEqual(
    failures.filter(r => r.lateFill).map(r => r.id),
    ['series/appkit-local', 'terra2/swiftui-m5'],
  )
  const lookup = id => failures.find(r => r.id === id)
  assert.match(lookup('terra3/swiftui-m5').evidence, /1237\.9/)
  assert.match(lookup('terra2/electron-m4').evidence, /43\.7/)
  assert.match(lookup('terra3/electron-m5').evidence, /0\.078/)
  assert.match(lookup('terra2/electron-m5').retries[0], /terra3\/electron-m5.*未通过/)
  assert.deepEqual(lookup('terra/appkit-qualified').retries, [])
})

test('missing failure evidence, extra dispatch or duplicate rows cannot support a diagnosis', () => {
  const records = readOriginal()
  assert.throws(() => audit(records.slice(1)), /Missing/)
  assert.throws(() => audit([...records, records[0]]), /duplicate/)
  const original = records.find(r => r.id === 'terra2/swiftui-m5')
  original.auditComplete = false
  assert.throws(() => audit(records), /failure evidence/)
  original.auditComplete = true
  original.audit.push(original.audit.at(-2))
  assert.throws(() => audit(records), /failure evidence/)
  original.audit.pop()
  original.final.typist.focusEvents.pop()
  assert.throws(() => audit(records), /failure evidence/)
})
