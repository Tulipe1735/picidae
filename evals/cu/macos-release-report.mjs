// 发布验证仅接受同一份冻结清单。真人归档只输出计数，不导出输入内容、逐键时刻和进程标识。
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { archiveTrial, verifyPass } from './macos/analyze.mjs'
import { scoreDiscovery, manifestHash } from './macos/discovery.mjs'
import { classifyInterference } from './macos/interference.mjs'
import { parseOptions } from './macos/options.mjs'
import { startupProof } from './macos/preemption.mjs'
import { checkRelease, releasePlan } from './macos/release.mjs'

const destination = fileURLToPath(new URL('../../results/cu/macos-release/', import.meta.url))
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const groups = ['semantic', 'mock', 'terra', 'manual']
const group = r => (['human', 'ime'].includes(r.typing) ? 'manual' : (r.locator ?? 'semantic'))
function validate(ok, id) {
  if (!ok) throw Error('Release evidence mismatch ' + id)
}

export function manualRecord(r, id) {
  const f = r.final
  const a = f?.target.A
  const b = f?.target.B
  const m = r.metrics
  const trace = r.trace.map(t => ({
    op: t.op,
    tier: t.tier,
    track: t.track,
    decision: t.decision,
    delivery: t.delivery,
    model: t.point?.model,
    captureMs: t.captureMs,
    modelMs: t.modelMs,
    submitMs: t.requestMs,
    sameWindow: !!a && t.frame?.windowId === a.windowId,
  }))
  const audit = r.audit.filter(t => ['dispatch', 'returned'].includes(t.event))
  const guarded = classifyInterference(r)
  return {
    id,
    framework: r.framework,
    typing: r.typing,
    version: r.version,
    scenario: r.scenario,
    routing: r.routing,
    locator: r.locator,
    model: r.model,
    host: r.host,
    os: r.os,
    arch: r.arch,
    electron: r.initialB?.electron,
    axMode: r.axMode,
    fault: r.fault,
    typingEvidenceVersion: r.typingEvidenceVersion,
    passed: r.passed,
    failures: m?.failures,
    error: r.error
      ? /timed out/i.test(r.error)
        ? 'TIMEOUT'
        : /foreground|focus/i.test(r.error)
          ? 'FOCUS'
          : 'INCOMPLETE'
      : undefined,
    locatorCalls: r.calls.length,
    trace,
    expected: r.expected.length,
    received: f?.typist.chars,
    inputMatches: m?.inputMatches,
    overlap: m?.overlap,
    editsDuringLocation: m?.editsDuringLocation,
    editsDuringCall: m?.inputChangesDuringCall,
    telemetry: m?.inputTelemetry,
    markedUpdates: m?.markedUpdatesDuringActions,
    windowLosses: m?.focusLosses,
    editorLosses: m?.editorFocusLosses,
    targetGains: m?.targetGains,
    siblingEditorChanged: m?.siblingEditorChanged,
    interference: guarded.counts,
    dispatches: r.auditComplete ? audit.filter(t => t.event === 'dispatch').length : null,
    orderedAudit:
      r.auditComplete &&
      audit.map(t => t.event + '-' + t.op).join(',') === 'dispatch-fill,returned-fill,dispatch-click,returned-click' &&
      audit.every((t, i) => !i || BigInt(t.atNs) > BigInt(audit[i - 1].atNs)),
    streams: r.stream?.filter(s => s.event === 'start').length,
    cleanShutdown:
      r.workerExit?.code === 0 &&
      !r.workerExit.signal &&
      r.stream?.length > 0 &&
      r.stream.length % 2 === 0 &&
      r.stream.every(
        (s, i) =>
          s.windowId === a?.windowId &&
          (i % 2 ? s.event === 'stop' && s.error === 0 && s.stopCode === 0 : s.event === 'start' && s.code === 0) &&
          (i === 0 || BigInt(r.stream[i - 1].atNs) < BigInt(s.atNs)),
      ) &&
      r.workerExit.atNs &&
      BigInt(r.stream.at(-1).atNs) <= BigInt(r.workerExit.atNs) &&
      BigInt(r.workerExit.atNs) < BigInt(f.typist.atNs),
    oracle: r.verdicts?.map(v => v.status),
    siblingEdits: b?.changes.length,
    previewCount: a?.previews,
    verified:
      guarded.strictPassed &&
      a?.text === 'Sample' &&
      a.status === 'Ready Sample' &&
      !b?.text &&
      a.windowId === r.baseline?.target.A.windowId &&
      b?.windowId === r.baseline?.target.B.windowId,
  }
}

function checkManual(r) {
  if (!r.passed) return
  const presses = r.trace.filter(t => t.decision === 'dispatched')
  const k = r.telemetry
  validate(
    r.verified &&
      !r.error &&
      !r.failures.length &&
      r.orderedAudit &&
      r.cleanShutdown &&
      r.typingEvidenceVersion === 2 &&
      r.expected === (r.typing === 'human' ? 24 : 17) &&
      r.locatorCalls === r.trace.length &&
      r.inputMatches &&
      r.expected === r.received &&
      r.overlap &&
      !r.windowLosses &&
      !r.editorLosses &&
      r.targetGains === 0 &&
      r.siblingEdits === 0 &&
      r.previewCount === 1 &&
      same(r.oracle, ['PASS', 'PASS']) &&
      k.generatedKeys === 0 &&
      k.transferAttempts === 0 &&
      Number.isSafeInteger(k.localKeys) &&
      k.localKeys > 0 &&
      (r.typing === 'human'
        ? k.markedIntervals === 0 && k.localKeys >= r.expected
        : k.markedIntervals > 0 && r.markedUpdates > 0) &&
      r.editsDuringLocation.length === r.trace.length &&
      r.editsDuringLocation.every(n => n > 0) &&
      r.trace.every(t => t.tier === 2 && t.sameWindow && t.model === r.model.name) &&
      presses.length === 2 &&
      presses[0].op === 'fill' &&
      presses[1].op === 'click' &&
      presses.every(t => t.track === 'ax' && !t.delivery),
    r.id,
  )
}

export function verifyRelease(rows, frozen) {
  const ids = new Map(rows.map(r => [r.id, r]))
  validate(rows.length === ids.size && ids.size === releasePlan.length && same(releasePlan, frozen.plan), 'plan')
  return releasePlan.map(t => {
    const r = ids.get(t.id)
    const o = parseOptions(t.args.split(' '))
    validate(
      r &&
        r.framework === o.framework &&
        r.scenario === o.values.scenario &&
        r.locator === o.locator &&
        r.routing === o.routing &&
        r.fault === o.fault &&
        r.trigger === o.trigger &&
        r.phase === o.phase &&
        r.axMode === o.axMode &&
        r.typing ===
          ((o.takeover && o.values.typing !== 'takeover') || o.discovery || o.visualTrial ? 'none' : o.values.typing) &&
        r.host?.appleTerminal &&
        r.host.tty &&
        r.version.workerSha256 === frozen.hashes['picidae-native'] &&
        r.version.fixtureSha256 === frozen.hashes[t.fixture] &&
        r.version.planSha256 === frozen.inputs['evals/cu/plan.json'],
      t.id,
    )
    if (r.locator === 'terra' && (r.passed || r.model))
      validate(r.model?.name === o.values.model && r.model.protocol === 'responses' && !r.model.remoteUpload, r.id)
    if (t.manual) {
      checkManual(r)
      return r
    }
    if (o.discovery) {
      validate(r.manifestHash === manifestHash, t.id)
      r.metrics = scoreDiscovery(r)
    }
    const start = r.fault === 'stream-start'
    if (start && r.passed) validate(!r.error && r.foreground.verified && startupProof(r).passed, r.id)
    if (!r.passed) return r
    validate(
      !r.error &&
        r.metrics?.passed &&
        r.auditComplete &&
        classifyInterference(r).strictPassed &&
        r.workerExit.code === 0 &&
        !r.workerExit.signal &&
        r.stream.length % 2 === 0 &&
        (r.calls.length || start ? r.stream.length >= 2 : r.stream.length === 0) &&
        r.stream.every(
          (s, i) =>
            s.windowId === r.initialB.A.windowId &&
            (i % 2 ? s.event === 'stop' && s.stopCode === 0 && s.error === 0 : s.event === 'start' && s.code === 0),
        ),
      r.id,
    )
    if (start) {
      const [open, close] = r.stream
      validate(
        r.audit[0].captureInFlight === true &&
          BigInt(open.startedCallbackNs) <= BigInt(open.atNs) &&
          BigInt(open.atNs) < BigInt(close.atNs) &&
          BigInt(close.atNs) <= BigInt(r.workerExit.atNs) &&
          [r.baseline, r.final].every(s => s.typist.chars === 0 && !s.typist.changes.length),
        r.id,
      )
    } else verifyPass(r)
    if (r.typing === 'takeover') {
      const edits = r.final.typist.changes
      validate(
        r.metrics.inputMatches &&
          r.metrics.overlap &&
          edits.length === r.issuedCount &&
          edits.every((e, i) => e.length === i + 1 && BigInt(e.atNs) < BigInt(r.triggerNs)) &&
          BigInt(edits[0].atNs) < BigInt(r.audit.find(e => e.event === 'dispatch').atNs) &&
          BigInt(edits.at(-1).atNs) > BigInt(r.audit.find(e => e.event === 'returned').atNs),
        r.id,
      )
    }
    if (o.values.scenario === 'm5') {
      const telemetry = r.metrics.inputTelemetry
      validate(
        r.typingEvidenceVersion === 2 &&
          telemetry.transferAttempts === 0 &&
          telemetry.localKeys === telemetry.generatedKeys &&
          r.final.typist.chars === { local: 48, composition: 9, sustained: 480, burst: 1440 }[r.typing] &&
          (o.composition
            ? r.metrics.markedOverlap
            : r.calls.every(c =>
                r.final.typist.changes.some(
                  e => BigInt(e.atNs) > BigInt(c.startedNs) && BigInt(e.atNs) < BigInt(c.endedNs),
                ),
              )),
        r.id,
      )
    }
    return r
  })
}

// 同一构建的真人补测只作为附录，不允许覆盖或更换主表分母。
export function verifySupplement(extra, rows, frozen) {
  const ids = new Set()
  for (const r of extra) {
    const item = releasePlan.find(t => t.id === r.id && t.manual)
    const original = rows.find(t => t.id === r.id)
    validate(item && original && !original.passed && !ids.has(r.id), r.id)
    ids.add(r.id)
    validate(
      [
        'framework',
        'typing',
        'locator',
        'axMode',
        'scenario',
        'routing',
        'fault',
        'typingEvidenceVersion',
        'expected',
      ].every(k => r[k] === original[k]) &&
        r.host?.appleTerminal &&
        r.host.tty &&
        r.version.workerSha256 === frozen.hashes['picidae-native'] &&
        r.version.fixtureSha256 === frozen.hashes.Fixture &&
        r.version.planSha256 === frozen.inputs['evals/cu/plan.json'] &&
        r.model?.name === original.model?.name &&
        r.model?.protocol === 'responses' &&
        !r.model.remoteUpload,
      r.id,
    )
    checkManual(r)
  }
  return extra
}

export function table(rows) {
  const out = [
    '# macOS P0 冻结构建逐轮表',
    '',
    '按用途分组，刻意拒绝和接管只计各自的保护验收。启动期取消要求回调前中止、实际停流和零业务派发。真人仅保留脱敏摘要。',
    '',
  ]
  for (const key of groups) {
    const part = rows.filter(r => group(r) === key)
    out.push(
      '## ' + { semantic: '语义与控件', mock: '模拟定位', terra: '真实 Terra 自动', manual: '真实 Terra 真人' }[key],
      '',
      '严格通过 ' + part.filter(r => r.passed).length + '/' + part.length + '。',
      '',
      '| ID | 调用 | 派发 | 接管后新增 | 输入长度 | 按压内编辑 | 失焦 | 验收 |',
      '|---|---:|---:|---:|---:|---:|---:|---|',
    )
    for (const r of part) {
      const m = r.metrics ?? {}
      const why =
        r.error ??
        r.failures?.[0] ??
        m.failures?.[0] ??
        m.tasks
          ?.filter(t => !t.ok)
          .map(t => t.target)
          .join(', ') ??
        '未通过'
      out.push(
        '| ' +
          [
            r.id,
            r.calls?.length ?? r.locatorCalls,
            r.dispatches ?? (r.auditComplete ? r.audit.filter(e => e.event === 'dispatch').length : null),
            m.newDispatchesAfterTakeover,
            r.typing === 'none' ? null : (r.received ?? r.final?.typist.chars),
            r.editsDuringCall?.click ?? m.inputChangesDuringCall?.click,
            r.windowLosses ?? m.focusLosses ?? r.foreground?.keyLosses,
            r.passed ? '通过' : '未通过 · ' + why,
          ]
            .map(x => x ?? '—')
            .join(' | ') +
          ' |',
      )
    }
    out.push('')
  }
  return out.join('\n')
}

export function readRelease(dir = destination) {
  const rows = groups.flatMap(k =>
    readFileSync(join(dir, k + '.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => {
        const r = JSON.parse(line)
        validate(group(r) === k, k)
        return r
      }),
  )
  return { rows, frozen: read(join(dir, 'frozen.json')) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, folder, raw, extra] = process.argv.slice(2)
  const dir = resolve(folder ?? destination)
  if (action === '--collect' && folder && raw) {
    const frozen = checkRelease(resolve(raw))
    const rows = releasePlan.map(t => {
      const r = read(join(raw, t.id, 'report.json'))
      return t.manual ? manualRecord(r, t.id) : archiveTrial(r, t.id)
    })
    const report = table(verifyRelease(structuredClone(rows), frozen))
    let supplement = []
    if (extra) {
      validate(same(checkRelease(resolve(extra)), frozen), 'supplement build')
      supplement = readdirSync(extra)
        .filter(n => existsSync(join(extra, n, 'report.json')))
        .map(n => manualRecord(read(join(extra, n, 'report.json')), n))
      validate(supplement.length > 0, 'empty supplement')
      verifySupplement(supplement, rows, frozen)
    }
    mkdirSync(dir)
    if (supplement.length)
      writeFileSync(join(dir, 'manual-supplement.json'), JSON.stringify(supplement, null, 2) + '\n')
    writeFileSync(join(dir, 'frozen.json'), JSON.stringify(frozen, null, 2) + '\n')
    for (const k of groups)
      writeFileSync(
        join(dir, k + '.jsonl'),
        rows
          .filter(r => group(r) === k)
          .map(r => JSON.stringify(r))
          .join('\n') + '\n',
      )
    writeFileSync(join(dir, 'metrics.md'), report)
  } else if (action && action !== '--check') throw Error('Use --collect NEW_ARCHIVE RAW_DIRECTORY or --check [ARCHIVE]')
  const { rows, frozen } = readRelease(dir)
  validate(table(verifyRelease(rows, frozen)) === readFileSync(join(dir, 'metrics.md'), 'utf8'), 'summary')
  const supplement = join(dir, 'manual-supplement.json')
  if (existsSync(supplement))
    console.log(verifySupplement(read(supplement), rows, frozen).length + ' separate manual retries checked')
  console.log(rows.length + ' release trials checked')
}
