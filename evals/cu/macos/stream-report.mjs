// 按独立终端运行目录归档，仅纳入合成试次，不改写原始报告。
import { readFileSync, readdirSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { archiveTrial, verifyPass } from './analyze.mjs'
import { classifyInterference, summarizeInterference } from './interference.mjs'
import { cases } from './stream-trials.mjs'
import { parseOptions } from './options.mjs'
import { terraOptions } from './matrix.mjs'

const read = file => JSON.parse(readFileSync(file, 'utf8'))
const archive = fileURLToPath(new URL('../../../results/cu/macos-stream/', import.meta.url))
const groups = ['mock', 'semantic', 'terra']
const sum = (rows, field) => rows.reduce((total, r) => total + r[field], 0)
const count = n => Number.isSafeInteger(n) && n >= 0
function collect(dirs, dest) {
  const rows = []
  const plan = []
  const warnings = {}
  for (const [batch, dir] of dirs.entries()) {
    const names = readdirSync(dir)
      .filter(n => /^\d\d-/.test(n))
      .sort()
    if (!names.length) throw Error('No terminal trials')
    const schedule = join(dir, 'cases.json')
    const scheduled = existsSync(schedule) ? read(schedule) : null
    const annotations = join(dir, 'confirmations.json')
    const confirmed = existsSync(annotations) ? read(annotations) : {}
    for (const [i, n] of names.entries()) {
      const id = batch + 1 + '/' + n
      const done = read(join(dir, n, 'terminal.json'))
      const raw = read(join(dir, n, 'report.json'))
      if (
        n !== String(i).padStart(2, '0') + '-' + done.name ||
        done.passed !== raw.passed ||
        (scheduled && scheduled[i] !== done.name)
      )
        throw Error('Terminal evidence mismatch ' + id)
      const r = archiveTrial(raw, id)
      plan.push({ id, group: r.locator ?? 'semantic', worker: r.version.workerSha256 })
      if (confirmed[n]) warnings[id] = confirmed[n]
      rows.push(r)
    }
    if (Object.keys(confirmed).some(n => !names.includes(n))) throw Error('Unknown annotation')
  }
  const report = renderStream(rows, plan, warnings)
  mkdirSync(dest, { mode: 0o700 })
  const save = (name, body) => writeFileSync(join(dest, name), body, { flag: 'wx' })
  save('manifest.json', JSON.stringify({ plan, warnings }, null, 2) + '\n')
  for (const g of groups)
    save(
      g + '.jsonl',
      rows
        .filter(r => (r.locator ?? 'semantic') === g)
        .map(r => JSON.stringify(r) + '\n')
        .join(''),
    )
  save('metrics.md', report)
}

export function readStream(dir = archive) {
  const { plan, warnings } = read(join(dir, 'manifest.json'))
  const rows = groups.flatMap(g =>
    readFileSync(join(dir, g + '.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => {
        const r = JSON.parse(line)
        if ((r.locator ?? 'semantic') !== g) throw Error('Mixed locator groups')
        return r
      }),
  )
  return { plan, rows, warnings }
}

export function streamEvidence(r, entry, warnings = []) {
  const name = r.id.split('/')[1].slice(3)
  const reject = () => {
    throw Error('Inconsistent stream evidence ' + r.id)
  }
  if (!Object.hasOwn(cases, name)) reject()
  const args = cases[name] + (/^(swiftui|electron)/.test(name) ? ' ' + terraOptions : '')
  const opts = parseOptions(args.split(' '))
  if (
    !r.host?.appleTerminal ||
    !r.host.tty ||
    r.caps?.captureBackend !== 'SCStream' ||
    r.version.workerSha256 !== entry.worker ||
    entry.group !== (r.locator ?? 'semantic') ||
    r.framework !== opts.framework ||
    r.routing !== opts.routing ||
    r.locator !== opts.locator ||
    r.scenario !== opts.values.scenario ||
    r.fault !== opts.fault ||
    r.phase !== opts.phase ||
    r.trigger !== opts.trigger ||
    r.typing !== (r.scenario === 'm5' ? opts.values.typing : 'none')
  )
    reject()
  const events = r.stream ?? []
  const stops = events.filter(s => s.event === 'stop')
  const frames = r.trace.filter(t => t.frame)
  if (
    r.locator === 'terra' &&
    r.calls.length &&
    (r.model?.name !== opts.values.model ||
      r.model.protocol !== 'responses' ||
      r.calls.some(c => c.returnedModel && c.returnedModel !== r.model.name))
  )
    reject()
  if (
    events.length !== 2 * stops.length ||
    (!r.locator && events.length) ||
    (r.calls.length > 0 && !stops.length) ||
    frames.length !== r.calls.length
  )
    reject()
  for (const [i, stop] of stops.entries()) {
    const start = events[2 * i]
    if (
      start.event !== 'start' ||
      events[2 * i + 1] !== stop ||
      start.windowId !== r.initialB?.A.windowId ||
      stop.windowId !== start.windowId ||
      BigInt(stop.atNs) <= BigInt(start.atNs) ||
      (i && BigInt(start.atNs) <= BigInt(stops[i - 1].atNs)) ||
      ![stop.contentFrames, stop.duplicates ?? 0, stop.idle, stop.copies, stop.checks, stop.polls].every(count) ||
      (r.passed && (start.code || stop.error || stop.stopCode || !stop.contentFrames || !stop.copies))
    )
      reject()
  }
  if (
    frames.some(
      t =>
        t.frame.windowId !== r.initialB.A.windowId ||
        !events.some(s => s.event === 'start' && s.width === t.frame.width && s.height === t.frame.height),
    )
  )
    reject()
  const evidence = classifyInterference({ ...r, recordingWarnings: warnings })
  if (r.passed) {
    if (
      !r.auditComplete ||
      !evidence.strictPassed ||
      r.workerExit?.code !== 0 ||
      r.workerExit.signal ||
      (r.scenario === 'm5' &&
        (!r.metrics.inputMatches ||
          r.final.typist.chars !== (r.typing === 'burst' ? 1440 : 480) ||
          !r.calls.every(c =>
            r.final.typist.changes.some(
              e => BigInt(e.atNs) > BigInt(c.startedNs) && BigInt(e.atNs) < BigInt(c.endedNs),
            ),
          ))) ||
      (['resize', 'restore'].includes(r.fault) && r.trace[0]?.decision !== 'stale')
    )
      reject()
    verifyPass(r)
  }
  return {
    id: r.id,
    group: entry.group,
    streams: stops.length,
    calls: r.calls.length,
    copies: sum(stops, 'copies'),
    content: sum(stops, 'contentFrames'),
    duplicates: sum(
      stops.map(s => ({ n: s.duplicates ?? 0 })),
      'n',
    ),
    observed: r.trace.reduce((n, t) => n + (t.observed ?? 0), 0),
    evidence,
    r,
  }
}

export function renderStream(rows, plan, warnings) {
  const byId = new Map(rows.map(r => [r.id, r]))
  if (
    !rows.length ||
    rows.length !== byId.size ||
    plan.length !== rows.length ||
    new Set(plan.map(t => t.id)).size !== plan.length ||
    Object.keys(warnings).some(id => !byId.has(id))
  )
    throw Error('Missing or duplicate trial')
  const all = plan.map(entry => streamEvidence(byId.get(entry.id), entry, warnings[entry.id]))
  const lines = [
    '# 独立 Terminal 的 SCStream 逐轮复核',
    '',
    '按实际执行批次保留失败。通知进程激活是代理信号，首次授权与频繁录屏提醒仅接受人工确认。未确认不代表没有弹窗。早期未启用去重的试次只记录原始图像帧数。',
    '',
  ]
  for (const group of groups) {
    const part = all.filter(row => row.group === group)
    if (!part.length) continue
    const s = summarizeInterference(part.map(({ r }) => ({ ...r, recordingWarnings: warnings[r.id] ?? [] })))
    lines.push(
      '## ' + { terra: '真实 Terra', mock: '模拟定位', semantic: '纯 AX' }[group],
      '',
      '严格通过 ' +
        s.strictPasses +
        '/' +
        s.trials +
        '，启动 ' +
        sum(part, 'streams') +
        ' 条流，定位 ' +
        sum(part, 'calls') +
        ' 次。系统通知激活 ' +
        s.counts.notificationCenterActivations +
        ' 次，人工确认首次授权 ' +
        s.counts.initialAuthorizations +
        ' 次，频繁录屏提醒 ' +
        s.counts.frequentWarnings +
        ' 次。',
      '',
      '| 轮次 | 流 | 带图回调 | 字节重复 | 向 Rust 拷贝 | 定位 | 派发 | 接管后 | 非预期失焦 | 输入 | 按压内编辑 | 严格结果 |',
      '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|',
    )
    for (const e of part) {
      const {
        r,
        evidence: { counts: c },
      } = e
      const verdict = c.initialAuthorizations
        ? '首次授权'
        : c.frequentWarnings
          ? '录屏预警'
          : c.notificationCenterActivations
            ? '通知待核实'
            : r.passed
              ? r.scenario === 'm4'
                ? '通过，中止'
                : '通过'
              : r.metrics?.failures?.includes('No foreground text change during AXPress')
                ? '覆盖不足'
                : (r.error ?? '失败')
      lines.push(
        '| ' +
          [
            e.id,
            e.streams,
            e.content + e.duplicates,
            r.stream?.some(s => s.event === 'stop' && s.duplicates == null) ? null : e.duplicates,
            e.copies,
            e.calls,
            r.auditComplete ? r.audit.filter(a => a.event === 'dispatch').length : null,
            r.metrics?.newDispatchesAfterTakeover,
            c.keyLosses == null ? null : Math.max(0, c.keyLosses - c.expectedTakeovers),
            r.scenario === 'm5' ? r.final?.typist.chars : null,
            r.metrics?.inputChangesDuringCall?.click,
            verdict,
          ]
            .map(n => n ?? '—')
            .join(' | ') +
          ' |',
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, dest, ...dirs] = process.argv.slice(2)
  if (mode === '--collect' && dest && dirs.length) collect(dirs, dest)
  else if (mode && mode !== '--check')
    throw Error('Usage: stream-report.mjs --collect NEW_DEST RUN ... | --check [ARCHIVE]')
  const { plan, rows, warnings } = readStream(dest)
  if (renderStream(rows, plan, warnings) !== readFileSync(join(dest ?? archive, 'metrics.md'), 'utf8'))
    throw Error('Summary mismatch')
  console.log(rows.length + ' terminal trials verified')
}
