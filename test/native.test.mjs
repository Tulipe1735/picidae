import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from '../src/cli.ts'
import { visualLocator } from '../src/grounding.ts'
import { nativePlatform, openNativeWindow, windowPerformer } from '../src/native.ts'
import { triageRow } from '../src/triage.ts'

const step = { op: 'fill', target: 'Title', value: 'local text' }
const point = { status: 'visible', x: 42, y: 21 }
const frame = seq => ({ seq, revision: seq, width: 100, height: 60, captureMs: 4, png: Buffer.from('image').toString('base64') })

test('grounding sends an isolated Responses request and rejects malformed output', async t => {
  assert.throws(() => visualLocator({ endpoint: 'http://external.invalid' }), /HTTPS/)
  let response
  const locate = visualLocator({ model: 'test' })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.pathname, '/v1/responses')
    assert.equal(options.redirect, 'error')
    const request = JSON.parse(options.body)
    assert.equal(request.store, false)
    assert.equal(request.model, 'test')
    assert.equal(request.text.format.strict, true)
    const [text, image] = request.input[0].content
    assert.deepEqual(JSON.parse(text.text), { op: 'fill', target: 'Title', width: 720, height: 480 })
    assert.equal(image.image_url, 'data:image/png;base64,cG5n')
    assert.doesNotMatch(options.body, /local text|secret-check/)
    return Response.json(response)
  })
  const call = () => locate({ ...step, checks: ['secret-check'], width: 720, height: 480, png: Buffer.from('png') })
  const part = { type: 'output_text', text: JSON.stringify(point) }
  response = { status: 'incomplete', output: [{ type: 'message', content: [part] }] }
  await assert.rejects(call(), /complete CU/)
  response.status = 'completed'
  assert.equal((await call()).x, 42)
  part.text = JSON.stringify({ ...point, op: 'press' })
  await assert.rejects(call(), /Invalid CU/)
})

test('tiered routing uses Tier 1 semantic fast path with zero VLM calls when available', async () => {
  const trace = []
  let vlmCalls = 0
  const perform = windowPerformer({
    trace,
    routing: 'tiered',
    locate: async () => {
      vlmCalls++
      return point
    },
    request: async (command, args) => {
      assert.equal(command, 'act_semantic')
      assert.equal(args.value, step.value)
      return { decision: 'dispatched', tier: 1, track: 'atspi', dispatchMs: 2, observed: 0 }
    },
  })
  await perform(step)
  assert.equal(vlmCalls, 0)
  assert.equal(trace.length, 1)
  assert.equal(trace[0].tier, 1)
  assert.equal(trace[0].decision, 'dispatched')
  assert.doesNotMatch(JSON.stringify(trace), /local text/)
})

test('tiered routing escalates to Tier 2 vision when Tier 1 returns fallback', async () => {
  const trace = []
  const commands = []
  const perform = windowPerformer({
    trace,
    routing: 'tiered',
    locate: async input => {
      assert.equal(input.value, undefined)
      return point
    },
    request: async (command, args) => {
      commands.push(command)
      if (command === 'act_semantic') return { decision: 'fallback', tier: 1, reason: 'Missing semantic control' }
      if (command === 'prepare') return frame(1)
      if (command === 'commit') {
        assert.equal(args.seq, 1)
        assert.equal(args.value, step.value)
        return { decision: 'dispatched', tier: 2, track: 'atspi', observed: 5 }
      }
      throw Error('Unexpected command')
    },
  })
  await perform(step)
  assert.deepEqual(commands, ['act_semantic', 'prepare', 'commit'])
  assert.deepEqual(trace.map(t => [t.tier, t.decision]), [[1, 'fallback'], [2, 'dispatched']])
})

test('vision routing re-observes a stale frame once and keeps input value local', async () => {
  let seq = 0
  const trace = []
  const perform = windowPerformer({
    trace,
    routing: 'vision',
    locate: async input => {
      assert.equal(input.value, undefined)
      assert.equal(input.png.toString(), 'image')
      return point
    },
    request: async (command, args) => {
      if (command === 'prepare') return frame(++seq)
      assert.equal(args.seq, seq)
      assert.equal(args.value, step.value)
      return { decision: seq === 1 ? 'stale' : 'dispatched', tier: 2 }
    },
  })
  await perform(step)
  assert.deepEqual(trace.map(t => t.decision), ['stale', 'dispatched'])
  assert.doesNotMatch(JSON.stringify(trace), /local text|aW1hZ2U=/)
})

test('takeover cancels a late model result even if the locator ignores abort', async () => {
  const control = new AbortController()
  const perform = windowPerformer({
    trace: [],
    routing: 'vision',
    signal: control.signal,
    request: async command => {
      assert.equal(command, 'prepare')
      return frame(1)
    },
    locate: async () => {
      control.abort(Error('User takeover'))
      return point
    },
  })
  await assert.rejects(perform(step), /User takeover/)
})

test('delivery errors are never retried and concurrent actions are refused', async () => {
  let sent = 0
  const perform = windowPerformer({
    trace: [],
    routing: 'vision',
    locate: async () => point,
    request: async command => {
      if (command === 'prepare') return frame(1)
      sent++
      throw Error('Delivery unknown')
    },
  })
  const first = perform(step)
  await Promise.all([
    assert.rejects(perform(step), /pending/),
    assert.rejects(first, /Delivery unknown/),
  ])
  assert.equal(sent, 1)
})

test('vision routing has a bounded refresh budget and rejects a blocked pixel fill', async () => {
  let attempts = 0
  const stalePerform = windowPerformer({
    trace: [],
    routing: 'vision',
    locate: async () => point,
    request: async command => {
      if (command === 'prepare') return frame(++attempts)
      return { decision: 'stale', tier: 2 }
    },
  })
  await assert.rejects(stalePerform(step), /repeatedly changed/)
  assert.equal(attempts, 2)

  const blockedPerform = windowPerformer({
    trace: [],
    routing: 'vision',
    locate: async () => point,
    request: async command => command === 'prepare'
      ? frame(1)
      : { decision: 'blocked', tier: 2, track: 'x11_pixel', reason: 'Unmappable character' },
  })
  await assert.rejects(blockedPerform(step), /Unmappable character/)
})

for (const delivery of ['confirmed_visual', 'uncertain']) {
  test(`no AT-SPI tree falls back to one pixel dispatch with ${delivery} delivery`, async () => {
    const trace = []
    const commands = []
    const perform = windowPerformer({
      trace,
      locate: async () => point,
      request: async (command, args) => {
        commands.push(command)
        if (command === 'act_semantic') return { decision: 'fallback', reason: 'No AT-SPI accessibility tree' }
        if (command === 'prepare') return frame(1)
        assert.equal(command, 'commit')
        assert.equal(args.value, step.value)
        return { decision: 'dispatched', track: 'x11_pixel', delivery, pointerUnchanged: true }
      },
    })
    const event = await perform(step)
    assert.deepEqual(commands, ['act_semantic', 'prepare', 'commit'])
    assert.equal(trace[0].reason, 'No AT-SPI accessibility tree')
    assert.equal(trace[1], event)
    assert.equal(event.tier, 2)
    assert.equal(event.track, 'x11_pixel')
    assert.equal(event.delivery, delivery)
    assert.equal(event.pointerUnchanged, true)
    assert.doesNotMatch(JSON.stringify(trace), /local text/)
  })
}

test('uncertain AX writes forbid later steps and automatic retries', async () => {
  const trace = []
  const perform = windowPerformer({
    trace,
    request: async () => ({ track: 'ax', decision: 'dispatched', delivery: 'uncertain' }),
    locate: async () => assert.fail('AX may have already changed the target'),
  })
  await assert.rejects(perform(step), /uncertain/)
  await assert.rejects(perform({ op: 'click', target: 'Preview' }), /uncertain/)
  assert.equal(trace.length, 1)
  assert.equal(trace[0].decision, 'dispatched')
  const triage = triageRow({ status: 'PASS', trace })
  assert.equal(triage.category, 'NEEDS_REVIEW')
  assert.equal(triage.healable, false)
})

test('takeover preserves earlier receipts and window changes do not invalidate plans', () => {
  const trace = [{ op: 'fill', track: 'ax', decision: 'dispatched' }, { op: 'click', decision: 'blocked' }]
  const stopped = triageRow({ status: 'BLOCKED', errors: ['User takeover'], trace })
  assert.equal(stopped.category, 'ENV_BLOCKED')
  assert.match(stopped.headline, /recorded dispatches: 1/)
  const missing = triageRow({ status: 'BLOCKED', errors: ['User takeover'] })
  assert.doesNotMatch(missing.headline, /0 dispatch/)
  for (const reason of ['Native window repeatedly changed', 'Window changed', 'target_roi_changed']) {
    const row = triageRow({ status: 'BLOCKED', errors: [reason] })
    assert.equal(row.category, 'ENV_BLOCKED')
    assert.equal(row.healable, false)
  }
})

test('native platform and routing validation precede worker creation', () => {
  assert.equal(nativePlatform('darwin'), 'macos')
  assert.equal(nativePlatform('win32'), 'win32')
  assert.equal(nativePlatform('linux'), 'x11')
  assert.throws(() => openNativeWindow({ platform: 'wayland' }), /platform/)
  for (const platform of ['x11', 'win32', 'macos']) {
    assert.throws(() => openNativeWindow({ platform, routing: 'unknown' }), /routing/)
    assert.throws(() => openNativeWindow({ platform, routing: 'vision' }), /locator/)
  }
})

test('enhanced AX modes require an explicit positive macOS pid before spawning', () => {
  for (const axMode of ['', 'manual', 'SwiftUI', null]) {
    assert.throws(() => openNativeWindow({ platform: 'macos', pid: 99, axMode }), /Invalid --ax-mode/)
  }
  for (const axMode of ['swiftui', 'electron']) {
    for (const platform of ['x11', 'win32']) {
      assert.throws(() => openNativeWindow({ platform, pid: 99, axMode }), /--platform macos/)
    }
    for (const pid of [undefined, 0, -1, 1.5, NaN, 2 ** 31]) {
      assert.throws(() => openNativeWindow({ platform: 'macos', title: 'Picidae A', pid, axMode }), /positive --pid/)
    }
  }
})

test('CLI rejects unknown AX mode, invalid pid, web and configured or explicit CDP', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-ax-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = (...args) => runCli(['run', '--repo', dir, '--plan', 'evals/cu/plan.json', '--out', dir, '--platform', 'macos', ...args])
  await assert.rejects(run('--ax-mode', 'invalid'), /Invalid --ax-mode/)
  await assert.rejects(run('--ax-mode', 'swiftui', '--window', 'Doc'), /positive --pid/)
  await assert.rejects(run('--ax-mode', 'electron', '--pid', '0'), /positive --pid/)
  await assert.rejects(run('--ax-mode', 'swiftui', '--pid', '1e2'), /positive --pid/)
  await assert.rejects(run('--ax-mode', 'electron', '--pid', '99', '--target', 'web'), /native desktop/)
  await assert.rejects(run('--ax-mode', 'swiftui', '--pid', '99', '--cdp-endpoint', 'invalid'), /cannot be used with CDP/)
  writeFileSync(join(dir, 'picidae.config.json'), JSON.stringify({ desktop: { cdpEndpoint: 'invalid' } }))
  await assert.rejects(run('--ax-mode', 'electron', '--pid', '99'), /cannot be used with CDP/)
})

test('CLI forwards only opted-in AX modes to the native worker', { skip: process.platform === 'win32' }, t => {
  const dir = mkdtempSync(join(tmpdir(), 'picidae-ax-args-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const worker = join(dir, 'worker.mjs')
  writeFileSync(worker, `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
writeFileSync(process.env.ARGS, JSON.stringify(process.argv.slice(2)))
let done = false
for await (const line of createInterface({ input: process.stdin })) {
  const {command, op} = JSON.parse(line)
  if (op === 'click') done = true
  console.log(JSON.stringify(command === 'read'
    ? {hasA11y:true, fields:{Title:done?'Sample':''}, text:done?'Ready Sample':'Waiting'}
    : {decision:'dispatched', track:'ax'}))
}`, { mode: 0o755 })
  for (const mode of [undefined, 'standard', 'swiftui', 'electron']) {
    const out = join(dir, mode ?? 'default')
    const extra = mode ? ['--ax-mode', mode] : []
    const run = spawnSync(process.execPath, [
      'src/cli.ts', 'run', '--repo', dir, '--plan', 'evals/cu/plan.json', '--out', out,
      '--platform', 'macos', '--pid', '99', '--window', 'Picidae A', ...extra,
    ], { encoding: 'utf8', env: { ...process.env, PICIDAE_NATIVE_BIN: worker, ARGS: out + '.json' }, timeout: 8000 })
    assert.equal(run.status, 0, run.stderr)
    const args = JSON.parse(readFileSync(out + '.json', 'utf8'))
    assert.deepEqual(args, [
      'worker', '--platform', 'macos', '--pid', '99', '--title', 'Picidae A', '--title-pattern', '', '--process-name', '',
      ...(mode === 'standard' ? [] : extra),
    ])
  }
})

test('overlay binds physical bounds and shows semantic action feedback without the fill value', async () => {
  const effects = []
  const box = [10, 12, 50, 20]
  const windowRect = [-300, 140, 480, 240]
  await windowPerformer({
    emitOverlay: event => effects.push(event),
    request: async () => ({ decision: 'dispatched', box, windowRect, track: 'uia' }),
  })(step)
  assert.deepEqual(effects.map(e => e.event), ['locate', 'bind', 'move', 'fill', 'done'])
  assert.deepEqual(effects[1].rect, windowRect)
  assert.deepEqual(effects[2], { event: 'move', x: 35, y: 22, tier: 1, box, label: 'Fill Title' })
  assert.doesNotMatch(JSON.stringify(effects), /local text/)
})

test('overlay only plays click after a fresh vision dispatch and ignores display failures', async () => {
  const effects = []
  let seq = 0
  const perform = windowPerformer({
    routing: 'vision', locate: async () => point,
    emitOverlay(event) {
      effects.push(event)
      if (event.event === 'click') throw Error('broken overlay pipe')
      if (event.event === 'move') return Promise.reject(Error('overlay exited'))
    },
    request: async command => command === 'prepare' ? frame(++seq)
      : { decision: seq === 1 ? 'stale' : 'dispatched', reason: 'window_changed' },
  })
  assert.equal((await perform({ op: 'click', target: 'Preview' })).decision, 'dispatched')
  assert.deepEqual(effects.map(e => e.event), ['locate', 'stale', 'locate', 'move', 'click', 'done'])
  assert.equal(effects[3].x, point.x)
  assert.equal(effects[3].tier, 2)
})

test('overlay reports takeover immediately and never plays a late action', async () => {
  const effects = []
  const controller = new AbortController()
  const perform = windowPerformer({
    routing: 'vision', signal: controller.signal,
    emitOverlay: e => effects.push(e.event),
    request: async () => frame(1),
    locate: async () => {
      controller.abort(Error('User takeover'))
      assert.deepEqual(effects, ['locate', 'takeover'])
      return point
    },
  })
  await assert.rejects(perform(step), /User takeover/)
  assert.deepEqual(effects, ['locate', 'takeover', 'done'])
})
