import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { readStream, renderStream, streamEvidence } from '../evals/cu/macos/stream-report.mjs'
import { summarizeInterference } from '../evals/cu/macos/interference.mjs'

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
