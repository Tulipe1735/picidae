import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { render, validate, archiveTrial, measurements } from '../evals/cu/macos/analyze.mjs'
import { scoreDiscovery, scoreTree } from '../evals/cu/macos/discovery.mjs'
import { batches, terraOptions } from '../evals/cu/macos/matrix.mjs'
import { parseOptions } from '../evals/cu/macos/options.mjs'
import { mockPoint, assessRejection, visualEvidence } from '../evals/cu/macos/vision.mjs'
import { windowPerformer } from '../src/native.ts'

const read = name => readFileSync(new URL('../results/cu/macos-p0/' + name, import.meta.url), 'utf8')
const rows = () =>
  ['tree', 'mock', 'semantic', 'terra'].flatMap(g =>
    read(g + '.jsonl')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line)),
  )

test('macOS trial options keep real, mock, offline, and PID experiments distinct', () => {
  for (const [batch, entries] of Object.entries(batches))
    for (const [, args] of entries) {
      const command = args + (batch.startsWith('terra') ? ' ' + terraOptions : '')
      const opt = parseOptions(command.split(' '))
      assert.equal(opt.locator === 'terra', batch.startsWith('terra'))
    }
  for (const cmd of [
    '--scenario m3 --locator terra',
    '--scenario m3 --locator mock --model terra',
    '--scenario m3 --locator terra --model terra --fault wrong',
    '--scenario m3 --routing semantic --delay-ms 50',
    '--scenario m3 --routing tiered --fault restore',
    '--scenario m3 --event-probe key',
    '--scenario probe --event-probe key --framework electron',
    '--scenario m5 --inspect-skylight',
    '--scenario m4 --phase mid --routing semantic',
  ])
    assert.throws(() => parseOptions(cmd.split(' ')), /Invalid|Use/)
})

test('discovery uses independent identifiers and keeps missing, duplicate, foreign and partial observations', () => {
  const button = {
    role: 'AXButton',
    identifier: 'preview',
    name: 'Preview',
    owned: true,
    bounds: [5, 5, 80, 20],
    actions: ['AXPress'],
  }
  const score = (nodes, partial = false) =>
    scoreTree({ pid: 5, title: 'Picidae A', partial, nodeCount: nodes.length, nodes }, 'appkit', 5)
  assert.equal(score([]).length, 17)
  const preview = rows => rows.find(c => c.id === 'preview')
  assert.equal(preview(score([])).located, 'missing')
  assert.equal(preview(score([button])).located, 'unique')
  assert.equal(preview(score([button], true)).located, 'incomplete')
  assert.equal(preview(score([{ ...button, identifier: 'left' }])).located, 'wrong')
  assert.equal(preview(score([{ ...button, owned: false }])).located, 'wrong')
  assert.equal(preview(score([button, { ...button, identifier: 'right' }])).located, 'ambiguous')
  assert.equal(scoreTree(undefined, 'swiftui', 5).filter(c => c.group).length, 4)
  const r = rows().find(r => r.id === 'series/tree-appkit')
  assert.ok(scoreDiscovery(r).passed)
  r.audit.pop()
  assert.equal(scoreDiscovery(r).passed, false)
})

test('archive reproduces independently of order, rejecting missing, mixed and unverified trials', () => {
  const records = rows()
  assert.equal(render(validate(records.reverse())), read('metrics.md'))
  assert.throws(() => validate(records.slice(1)), /duplicate/)
  assert.throws(() => validate([...records, records[0]]), /duplicate/)
  const r = records.find(r => r.id === 'terra/appkit')
  r.locator = 'mock'
  assert.throws(() => validate(records), /Trial mismatch/)
  r.locator = 'terra'
  r.trace[0].frame.windowId = r.final.target.B.windowId
  assert.throws(() => validate(records), /Inconsistent evidence/)
  assert.throws(() => archiveTrial({ ...r, typing: 'human' }, 'x'), /synthetic/)
})

test('macOS negative probes and slow AX preemption require independent evidence', () => {
  const data = rows()
  const rejection = data.find(r => r.id === 'series/appkit-rebuild')
  assert.ok(assessRejection(rejection).passed)
  rejection.auditComplete = false
  assert.equal(assessRejection(rejection).passed, false)
  assert.equal(measurements(rejection).dispatches, null)
  const slow = data.find(r => r.id === 'series/appkit-slow')
  assert.ok(slow.metrics.interruptDuringQuery)
  slow.final.target.slowQuery = []
  visualEvidence(slow, slow.metrics)
  assert.equal(slow.metrics.passed, false)
})

test('mock coordinates scale with physical width, rejecting non-visible or out-of-frame points before commit', async () => {
  for (const scale of [1, 2]) {
    const p = mockPoint({ framework: 'appkit' }, { width: 400 * scale, height: 186 * scale, op: 'fill' })
    assert.deepEqual(p, { x: 150 * scale, y: 99 * scale, status: 'visible' })
  }
  for (const point of [
    null,
    { status: 'blocked', x: 1, y: 1 },
    { status: 'visible', x: 8, y: 0 },
    { status: 'visible', x: -1, y: 1 },
  ]) {
    let discarded = 0
    const trace = []
    const perform = windowPerformer({
      routing: 'vision',
      trace,
      locate: async () => point,
      discard: () => discarded++,
      request: async cmd => {
        assert.equal(cmd, 'prepare')
        return { png: 'AA==', width: 8, height: 8, seq: 11 }
      },
    })
    await assert.rejects(perform({ op: 'click', target: 'Preview' }), /Invalid visual target/)
    assert.equal(discarded, 1)
    assert.equal(trace[0].decision, 'blocked')
  }
})

test('visual AX uncertain delivery retains tier and prohibits following writes', async () => {
  const events = []
  const trace = []
  const perform = windowPerformer({
    routing: 'tiered',
    trace,
    locate: async () => ({ status: 'visible', x: 3, y: 2 }),
    request: async cmd => {
      events.push(cmd)
      if (cmd === 'act_semantic') return { decision: 'fallback', track: 'ax' }
      if (cmd === 'prepare') return { png: 'AA==', seq: 5, width: 8, height: 8 }
      return { tier: 2, track: 'ax', decision: 'dispatched', delivery: 'uncertain' }
    },
  })
  for (let i = 0; i < 2; i++) await assert.rejects(perform({ op: 'click', target: 'Preview' }), /uncertain/)
  assert.deepEqual(events, ['act_semantic', 'prepare', 'commit'])
  assert.equal(trace.at(-1).tier, 2)
  assert.equal(trace.at(-1).delivery, 'uncertain')
})
