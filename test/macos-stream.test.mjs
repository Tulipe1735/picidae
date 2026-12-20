import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { summarizeInterference } from '../evals/cu/macos/interference.mjs'
import { readStream, renderStream, streamEvidence } from '../evals/cu/macos/stream-report.mjs'

test('SCStream frame clock refuses old and pre-image idle events and preserves skipped updates', {
  skip: process.platform !== 'darwin',
}, t => {
  const root = fileURLToPath(new URL('../crates/picidae-native/', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'picidae-clock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const exe = join(dir, 'clock')
  execFileSync(
    'xcrun',
    [
      'swiftc',
      '-swift-version',
      '6',
      '-warnings-as-errors',
      '-parse-as-library',
      'src/macos/Capture.swift',
      'tests/StreamClock.swift',
      '-o',
      exe,
    ],
    { cwd: root },
  )
  execFileSync(exe)
})

test('single-window stream evidence preserves both pilots and separates the first prompt from repeated warnings', () => {
  const { plan, rows, warnings } = readStream()
  assert.equal(
    renderStream(rows.reverse(), plan, warnings),
    readFileSync(new URL('../results/cu/macos-stream/metrics.md', import.meta.url), 'utf8'),
  )
  const summary = summarizeInterference(rows.map(r => ({ ...r, recordingWarnings: warnings[r.id] })))
  assert.equal(summary.trials, 16)
  assert.equal(summary.counts.initialAuthorizations, 1)
  assert.equal(summary.counts.frequentWarnings, 0)
  assert.equal(summary.counts.notificationCenterActivations, 1)
  const real = rows.filter(r => r.locator === 'terra')
  assert.equal(real.length, 10)
  assert.equal(real.filter(r => r.passed).length, 7)
  assert.equal(
    real.reduce((total, r) => total + r.calls.length, 0),
    22,
  )
  for (const r of real) {
    assert.deepEqual(
      r.stream.map(e => e.event),
      ['start', 'stop'],
    )
    assert.equal(r.stream[0].windowId, r.baseline.target.A.windowId)
    assert.equal(r.stream[1].stopCode, 0)
    assert.equal(r.stream[1].error, 0)
    assert.equal(r.stream[0].width, 800)
  }
  assert.ok(rows.some(r => !r.locator && r.passed && r.stream.length === 0))
  for (const name of ['restore', 'resize']) {
    const r = rows.find(r => r.fault === name)
    assert.deepEqual(
      r.trace.map(e => e.decision),
      ['stale', 'dispatched', 'dispatched'],
    )
    assert.equal(r.stream.length, 2)
  }
})

test('stream review rejects wrong owner, missing stop, copy-count corruption, relabelled partial results and mixed groups', () => {
  const { plan, rows, warnings } = readStream()
  const r = rows.find(t => t.framework === 'swiftui' && t.scenario === 'm3')
  for (const mutate of [
    d => d.stream.pop(),
    d => {
      d.host.tty = false
    },
    d => {
      d.stream[1].copies = -1
    },
    d => {
      d.stream[1].stopCode = -3817
    },
    d => {
      d.stream[0].windowId = d.baseline.target.B.windowId
    },
    d => {
      d.locator = 'mock'
    },
    d => {
      d.trace[0].frame.width = 0
    },
    d => {
      d.audit = []
    },
  ]) {
    const trial = structuredClone(r)
    mutate(trial)
    assert.throws(() =>
      streamEvidence(
        trial,
        plan.find(e => e.id === trial.id),
      ),
    )
  }
  assert.throws(() => renderStream(rows.slice(1), plan, warnings))
  const failed = rows.find(t => t.typing === 'sustained')
  failed.passed = true
  failed.metrics.passed = true
  assert.throws(() => renderStream(rows, plan, warnings))
})

function warning(r, category = 'frequent') {
  return {
    source: 'human',
    kind: 'screen_recording_warning',
    confirmed: true,
    category,
    atNs: r.calls[0].startedNs,
  }
}

test('collect preserves an online pass and demotes it only in the annotated review', t => {
  const root = mkdtempSync(join(tmpdir(), 'picidae-annotations-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const script = fileURLToPath(new URL('../evals/cu/macos/stream-report.mjs', import.meta.url))
  const original = readStream().rows.find(r => r.id === '2/01-smoke')
  const note = warning(original)
  const dir = join(root, '00-smoke')
  const dest = join(root, 'archive')
  mkdirSync(dir)
  writeFileSync(join(dir, 'report.json'), JSON.stringify(original))
  writeFileSync(join(dir, 'terminal.json'), JSON.stringify({ name: 'smoke', passed: true }))
  writeFileSync(join(root, 'cases.json'), JSON.stringify(['smoke']))
  writeFileSync(join(root, 'confirmations.json'), JSON.stringify({ '00-smoke': [note, note] }))
  execFileSync(process.execPath, [script, '--collect', dest, root])
  execFileSync(process.execPath, [script, '--check', dest])
  const { plan, rows, warnings } = readStream(dest)
  assert.equal(rows.length, 1)
  const evidence = streamEvidence(rows[0], plan[0], warnings[rows[0].id])
  assert.equal(evidence.onlinePassed, true)
  assert.equal(evidence.r.passed, true)
  assert.equal(evidence.r.interference.strictPassed, true)
  assert.equal(evidence.strictPassed, false)
  assert.equal(evidence.evidence.counts.frequentWarnings, 1)
  const md = renderStream(rows, plan, warnings)
  assert.match(md, /在线通过 1\/1，严格通过 0\/1/)
  assert.match(md, /在线通过，复核未通过，录屏预警/)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')), original)
})

test('a confirmation cannot excuse corrupted online evidence or erase a prior failure', () => {
  const { rows, plan, warnings } = readStream()
  const passed = rows.find(r => r.id === '2/03-swiftui')
  const failed = rows.find(r => r.id === '2/07-swiftui-typing')
  const byId = r => plan.find(t => t.id === r.id)
  const annotated = { ...warnings, [failed.id]: [warning(failed)] }
  const failure = streamEvidence(failed, byId(failed), annotated[failed.id])
  assert.equal(failure.onlinePassed, false)
  assert.equal(failure.strictPassed, false)
  assert.match(renderStream(rows, plan, annotated), /覆盖不足，录屏预警/)
  for (const mutate of [
    d => {
      d.audit = []
    },
    d => {
      d.interference.strictPassed = false
    },
    d => {
      d.final.target.B.changes.push({ kind: 'text' })
    },
    d => {
      d.stream[1].stopCode = -3817
    },
    d => {
      d.final.typist.timeline = []
    },
    d => {
      d.metrics.passed = false
    },
    d => {
      d.verdicts[0].status = 'FAIL'
    },
  ]) {
    const bad = structuredClone(passed)
    mutate(bad)
    assert.throws(() => streamEvidence(bad, byId(bad), [warning(passed)]))
  }
})

test('conflicting or invalid annotations remain in the denominator while out-of-range markers are ignored', () => {
  const { rows, plan, warnings } = readStream()
  const r = rows.find(r => r.id === '2/03-swiftui')
  const entry = plan.find(t => t.id === r.id)
  const before = structuredClone(r)
  const conflicts = [warning(r), warning(r, 'initial_authorization')]
  for (const marks of [conflicts, conflicts.toReversed(), null, [{}]]) {
    const result = streamEvidence(r, entry, marks)
    assert.equal(result.onlinePassed, true)
    assert.equal(result.strictPassed, false)
    assert.equal(result.evidence.recordingWarning, 'unknown')
    const md = renderStream(rows, plan, { ...warnings, [r.id]: marks })
    assert.match(md, /在线通过 7\/10，严格通过 6\/10/)
    assert.match(md, /确认冲突或证据不足/)
  }
  const outside = [r.acquired, r.final.typist.atNs].map(atNs => ({ ...warning(r), atNs }))
  const ignored = streamEvidence(r, entry, outside)
  assert.equal(ignored.strictPassed, true)
  assert.equal(ignored.evidence.counts.confirmedWarnings, 0)
  assert.equal(ignored.evidence.outsideWarnings, 2)
  assert.match(renderStream(rows, plan, { ...warnings, [r.id]: outside }), /忽略区间外标记 2 条/)
  assert.deepEqual(r, before)
})
