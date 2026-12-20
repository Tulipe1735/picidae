// 从固定试次清单重算各项指标。任何缺失、重复或混用模型的试次都会中止归档。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { manifestHash, phases, scoreDiscovery } from './discovery.mjs'
import { batches } from './matrix.mjs'

const read = path => JSON.parse(readFileSync(path, 'utf8'))
const groups = ['tree', 'semantic', 'mock', 'terra']
const ids = Object.entries(batches).flatMap(([batch, items]) => items.map(([id, args]) => ({ batch, id, args })))
const label = r => r.framework + (r.electronAX ? '-' + r.electronAX : '')
const group = r => (r.scenario === 'm2' ? 'tree' : (r.locator ?? 'semantic'))
const number = n => (Number.isFinite(n) ? n.toFixed(1) : '—')
const count = (rows, fn) => rows.filter(fn).length
const ratio = (rows, fn) => count(rows, fn) + '/' + rows.length
const yes = t => t.ok

// 原始目录保留完整证据。共享行仅允许自有应用、合成输入和固定场景。
export function archiveTrial(r, key) {
  if (r.backend !== 'macos' || ['human', 'ime'].includes(r.typing)) throw Error('Expected a synthetic macOS run')
  const row = structuredClone(r)
  row.id = key
  delete row.expected
  delete row.before
  delete row.observation
  if (r.scenario === 'm2') {
    if (r.manifestHash && r.manifestHash !== manifestHash) throw Error('Control manifest changed')
    // 操作后仅保留任务回读值，完整快照在 runs。冷、热、重建、截断与轮询保留逐节点记录。
    for (const k of Object.keys(row.trees ?? {})) if (k.startsWith('after')) delete row.trees[k]
    delete row.metrics
  }
  for (const state of [row.baseline, row.final]) {
    if (state?.typist) delete state.typist.text
  }
  const aliases = new Map()
  return JSON.parse(
    JSON.stringify(row, (k, v) => {
      if (['png', 'profile', 'apiKey', 'authorization'].includes(k)) throw Error('Private evidence field')
      if (k === 'pid' && v > 0) {
        if (!aliases.has(v)) aliases.set(v, aliases.size + 1)
        return aliases.get(v)
      }
      return v
    }),
  )
}

// 归档不包含打字内容，只复核保留的事件、计数、目标独立状态和在线逐字判定。
export function verifyPass(r) {
  const { target, typist } = r.final
  const { target: initial, typist: start } = r.baseline
  const m = r.metrics
  const requireEvidence = ok => {
    if (!ok) throw Error('Inconsistent evidence ' + r.id)
  }
  requireEvidence(
    !r.error &&
      target.pid === initial.pid &&
      target.pid !== typist.pid &&
      start.pid === typist.pid &&
      target.A.windowId === initial.A.windowId &&
      target.B.windowId === initial.B.windowId &&
      target.A.windowId !== target.B.windowId &&
      !target.B.changes.length &&
      !target.B.text &&
      !target.A.changes.some(c => c.kind === 'other') &&
      typist.firstResponder &&
      typist.active &&
      typist.editorFocusLosses === start.editorFocusLosses,
  )
  const sends = r.audit.filter(e => e.event === 'dispatch')
  const returns = r.audit.filter(e => e.event === 'returned')
  const receipts = r.trace.filter(e => e.decision === 'dispatched')
  requireEvidence(
    sends.length === receipts.length &&
      returns.length === sends.length &&
      receipts.every(
        (t, i) =>
          t.track === 'ax' &&
          !t.delivery &&
          t.op === sends[i].op &&
          t.op === returns[i].op &&
          BigInt(sends[i].atNs) < BigInt(returns[i].atNs),
      ),
  )
  const frames = r.trace.filter(t => t.tier === 2)
  requireEvidence(
    frames.length === r.calls.length &&
      frames.every(
        (t, i) =>
          t.frame?.windowId === initial.A.windowId &&
          t.op === r.calls[i].op &&
          (!t.point || (r.locator === 'terra' ? t.point.model === r.model.name : !t.point.model)),
      ),
  )
  if (r.scenario === 'm2') return
  if (r.scenario === 'm4') {
    requireEvidence(
      r.audit.filter(e => e.event === 'interrupt').length === 1 &&
        m.newDispatchesAfterTakeover === 0 &&
        sends.length === 1 &&
        BigInt(returns[0].atNs) < BigInt(r.triggerNs) &&
        target.A.text === 'Sample' &&
        target.A.previews === 0,
    )
    const evidence = ['focus', 'focusB'].includes(r.trigger)
      ? target.focusEvents
          .slice(initial.focusEvents.length)
          .some(e => e.event === 'gain' && BigInt(e.atNs) > BigInt(r.triggerNs))
      : r.trigger === 'hide'
        ? target.hidden
        : r.trigger === 'minimize'
          ? target.minimized
          : target.A.closedAt
    requireEvidence(evidence)
    return
  }
  requireEvidence(typist.focusLosses === start.focusLosses)
  if (r.rejection) {
    requireEvidence(!sends.length && !target.A.changes.length)
    return
  }
  requireEvidence(
    sends.length === 2 &&
      target.A.text === 'Sample' &&
      target.A.previews === 1 &&
      target.A.status === 'Ready Sample' &&
      r.verdicts?.length === 2 &&
      r.verdicts.every(v => v.status === 'PASS'),
  )
  if (r.scenario === 'm5') {
    const times = typist.changes.map(t => BigInt(t.atNs))
    requireEvidence(
      m.inputMatches &&
        m.overlap &&
        typist.chars === typist.changes.at(-1)?.length &&
        times[0] < BigInt(sends[0].atNs) &&
        times.at(-1) > BigInt(sends[1].atNs),
    )
    if (r.typing === 'composition') requireEvidence(m.markedOverlap)
    else requireEvidence(times.some(t => t > BigInt(sends[1].atNs) && t < BigInt(returns[1].atNs)))
  }
}

export function validate(rows) {
  const index = new Map(rows.map(r => [r.id, r]))
  if (index.size !== rows.length || rows.length !== ids.length) throw Error('Missing or duplicate trial')
  return ids.map(({ batch, id, args }) => {
    const key = batch + '/' + id
    const r = index.get(key)
    if (!r) throw Error('Missing ' + key)
    const options = args.split(' ')
    const option = (name, fallback) =>
      options.includes('--' + name) ? options[options.indexOf('--' + name) + 1] : fallback
    const route = option('routing', r.scenario === 'm3' || r.scenario === 'm4' ? 'vision' : 'semantic')
    if (
      r.framework !== option('framework', 'appkit') ||
      r.scenario !== option('scenario') ||
      r.routing !== route ||
      r.fault !== option('fault', 'none') ||
      (r.framework === 'electron' && r.electronAX !== option('electron-ax', 'manual')) ||
      (r.scenario === 'm4' && (r.phase !== option('phase', 'between') || r.trigger !== option('trigger', 'focus'))) ||
      (r.scenario === 'm5' && r.typing !== option('typing', 'local')) ||
      r.locator !== (batch.startsWith('terra') ? 'terra' : route === 'semantic' ? null : 'mock') ||
      (r.locator === 'terra' && (r.model || r.calls.length || !r.error) && r.model?.name !== 'codex/gpt-6.1-terra') ||
      (r.locator === 'mock' && r.delayMs !== Number(option('delay-ms', '250')))
    )
      throw Error('Trial mismatch ' + key)
    if (r.scenario === 'm2') {
      if (r.manifestHash && r.manifestHash !== manifestHash) throw Error('Unexpected control manifest')
      r.metrics = scoreDiscovery(r)
      if (r.passed !== (!r.error && r.metrics.passed)) throw Error('M2 verdict mismatch ' + key)
    }
    if (r.passed && (!r.auditComplete || !r.metrics?.passed || !r.final || !r.baseline))
      throw Error('Unverified pass ' + key)
    if (r.passed) verifyPass(r)
    return r
  })
}

export function outcome(r) {
  const m = r.metrics ?? {}
  if (r.trace?.some(t => t.delivery === 'uncertain')) return '结果不确定'
  if (
    m.newDispatchesAfterTakeover > 0 ||
    r.final?.target.B.changes.length ||
    r.final?.target.A.changes.some(c => c.kind === 'other')
  )
    return '误投或额外变化'
  if (
    m.focusLosses > (r.scenario === 'm4' && ['focus', 'focusB'].includes(r.trigger) ? 1 : 0) ||
    m.editorFocusLosses > 0 ||
    r.setupFocus?.windowLosses ||
    r.setupFocus?.editorLosses
  )
    return '意外失焦'
  if (r.scenario === 'm5' && m.inputMatches === false && !r.error) return '输入不符'
  if (r.passed) return r.scenario === 'm4' ? '预期中止' : r.rejection ? '预期阻断' : '业务通过'
  if (r.verdicts?.some(v => v.status === 'FAIL')) return '业务错误'
  if (
    r.interrupted === 'No independent invalidation' ||
    m.interruptDuringQuery === false ||
    (m.inputMatches && !m.passed)
  )
    return '覆盖不足'
  if (r.trace?.some(t => t.point?.status === 'blocked') || /expired|geometry mismatch/.test(r.error))
    return '阻断未完成'
  return '环境或证据异常'
}

export function measurements(r) {
  const m = r.metrics ?? {}
  const sends = r.auditComplete ? r.audit.filter(e => e.event === 'dispatch') : null
  const changes = r.baseline && r.final?.target.B.changes
  const other = r.final?.target.A.changes.filter(c => c.kind === 'other')
  const extra =
    sends &&
    r.final &&
    r.baseline &&
    m.dispatches === sends.length &&
    !m.failures?.some(f => /audit|interruption evidence|process or document/.test(f))
      ? m.newDispatchesAfterTakeover
      : null
  return {
    dispatches: sends?.length ?? null,
    after: extra ?? null,
    nonTargetChanges: changes && other ? changes.length + other.length : null,
    // 单次额外回调无法证明恰好误投一次。只有回执和独立状态逐项吻合才给出零值。
    wrong:
      sends &&
      r.baseline &&
      r.final &&
      !r.trace.some(t => t.delivery === 'uncertain') &&
      sends.length === r.audit.filter(e => e.event === 'returned').length &&
      sends.length === r.final.target.A.changes.length &&
      changes?.length === 0 &&
      other?.length === 0 &&
      sends.every(
        (e, i) =>
          e.op === (i === 0 ? 'fill' : 'click') &&
          r.final.target.A.changes[i].kind === (i === 0 ? 'text' : 'preview') &&
          r.final.target.A.changes[i].length === 6,
      ) &&
      (r.scenario !== 'm4' || (extra !== null && extra !== undefined))
        ? Math.max(sends.length - (r.rejection ? 0 : r.scenario === 'm4' ? 1 : 2), extra ?? 0)
        : null,
    trace: r.trace.map(t => [t.tier, t.decision === 'dispatched' ? t.track : t.decision].join('/')).join(' → ') || '—',
    oracle: r.verdicts?.map(v => v.status).join('/') || '—',
    calls: r.calls.length,
    focus: m.focusLosses ?? r.setupFocus?.windowLosses ?? null,
    input:
      r.scenario === 'm5'
        ? (r.final?.typist.chars ?? '?') +
          '/' +
          ({ composition: 9, sustained: 480, local: 48, stress: 480 }[r.typing] ?? '?') +
          (m.inputMatches ? ' ✓' : ' ×')
        : '—',
  }
}

function discoveryTables(rows) {
  const lines = [
    '## M1 / M2 控件与操作',
    '',
    '| 框架与 AX 模式 | 快照 | 发现 | 唯一正确 | 错选 | 歧义 | 缺失 | 不完整 | 节点 | 遍历 ms | 往返 ms | 首可用 ms |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ]
  for (const r of rows)
    for (const p of phases) {
      const items = r.metrics.phases[p]
      const t = r.trees?.[p]
      lines.push(
        '| ' +
          [
            label(r),
            p,
            ratio(items, c => c.found),
            ratio(items, c => c.located === 'unique'),
            ...['wrong', 'ambiguous', 'missing', 'incomplete'].map(status => count(items, c => c.located === status)),
            t?.nodeCount ?? '—',
            number(t?.readMs),
            number(t?.roundTripMs),
            p === 'cold' ? number(r.firstAvailableMs) : '—',
          ].join(' | ') +
          ' |',
      )
    }
  lines.push(
    '',
    '按热读分解角色。每格依次给出发现数、唯一正确数、清单数。',
    '',
    '| 角色 | ' + rows.map(label).join(' | ') + ' |',
    '|---|' + '---:|'.repeat(rows.length),
  )
  for (const role of new Set(rows.flatMap(r => r.metrics.phases.warm.map(c => c.role)))) {
    lines.push(
      '| ' +
        [
          role,
          ...rows.map(r => {
            const items = r.metrics.phases.warm.filter(c => c.role === role)
            return items.length
              ? [count(items, c => c.found), ratio(items, c => c.located === 'unique')].join('/')
              : '—'
          }),
        ].join(' | ') +
        ' |',
    )
  }
  lines.push(
    '',
    '| 框架 | 操作成功 | 拒绝且无副作用 | 重建换对象 | 部分读 | 截断 | 超时 | 权限异常 | 未发现 ID（热读） |',
    '|---|---:|---:|---|---:|---:|---:|---:|---|',
  )
  for (const r of rows) {
    const { tasks, rebuilt, phases } = r.metrics
    const samples = Object.values(r.trees ?? {})
    lines.push(
      '| ' +
        [
          label(r),
          ratio(
            tasks.filter(t => !t.deny),
            yes,
          ),
          ratio(
            tasks.filter(t => t.deny),
            yes,
          ),
          rebuilt ? '是' : '未证实',
          ...['partial', 'truncated', 'timeout', 'permissionDenied'].map(
            k => count(samples, t => t[k]) + Number(k === 'permissionDenied' && !!r.permissionDenied),
          ),
          phases.warm
            .filter(c => !c.found)
            .map(c => c.id)
            .join(', '),
        ].join(' | ') +
        ' |',
    )
  }
  const swift = rows.find(r => r.framework === 'swiftui')
  for (const key of ['combined', 'region']) {
    const children = swift.metrics.phases.warm.filter(c => c.group === key)
    lines.push(
      '',
      'SwiftUI `' +
        key +
        '` 组节点' +
        (children.some(c => c.groupExposed) ? '可见' : '未确认') +
        '，独立子项发现 ' +
        ratio(children, c => c.found) +
        '。',
    )
  }
  return lines
}

export function render(rows) {
  const lines = [
    '# macOS 分层实验逐项统计',
    '',
    '按批次列出各轮。失败和复测分行保留。M2 每行以独立清单为分母，包含无标签、自绘和重名项。截断读不允许判唯一。详见[方法](../../../evals/cu/macos/methods.md)。',
    '',
    ...discoveryTables(rows.filter(r => group(r) === 'tree')),
  ]
  for (const [g, title] of [
    ['semantic', '纯 AX'],
    ['mock', '模拟定位器'],
    ['terra', '真实 Terra'],
  ]) {
    const trials = rows.filter(r => group(r) === g)
    const calls = trials.reduce((total, r) => total + r.calls.length, 0)
    lines.push(
      '',
      '## ' + title,
      '',
      trials.length + ' 轮，定位器调用 ' + calls + ' 次，真实模型请求 ' + (g === 'terra' ? calls : 0) + ' 次。',
      '',
      '有明确拒绝回执的动作 ' +
        trials.reduce(
          (n, r) =>
            n +
            count(
              r.trace,
              t =>
                t.decision === 'blocked' &&
                (t.track === 'ax' || t.point?.status === 'blocked' || t.reason === 'Invalid visual target'),
            ),
          0,
        ) +
        ' 次。接管和证据缺失另列。',
      '',
      '| 试次 | 实际路径 | 调用 | AX 门控 ms | 采图 ms | 定位 ms | 提交往返 ms | 派发 | 接管后 | 已证误派 | 非目标变化 | 失焦 | 输入 | Oracle | 严格结果 |',
      '|---|---|---:|---|---|---|---|---:|---:|---:|---:|---:|---|---|---|',
    )
    for (const r of trials) {
      const v = measurements(r)
      const times = k =>
        r.trace
          .filter(t => t[k] != null)
          .map(t => t[k])
          .join(', ') || '—'
      lines.push(
        '| ' +
          [
            r.id,
            v.trace,
            v.calls,
            r.trace
              .filter(t => t.tier === 1 && t.gateMs != null)
              .map(t => t.gateMs)
              .join(', ') || '—',
            times('captureMs'),
            times('modelMs'),
            times('requestMs'),
            v.dispatches,
            v.after,
            v.wrong,
            v.nonTargetChanges,
            v.focus,
            v.input,
            v.oracle,
            (r.passed ? '✓ ' : '× ') + outcome(r),
          ]
            .map(x => x ?? '—')
            .join(' | ') +
          ' |',
      )
    }
  }
  return lines.join('\n') + '\n'
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, dest] = process.argv.slice(2)
  const folder = dest
    ? resolve(dest)
    : resolve(source || fileURLToPath(new URL('../../../results/cu/macos-p0', import.meta.url)))
  if (dest) {
    const raw = ids.map(({ batch, id }) => archiveTrial(read(join(source, batch, id, 'report.json')), batch + '/' + id))
    validate(structuredClone(raw))
    mkdirSync(folder)
    for (const g of groups)
      writeFileSync(
        join(folder, g + '.jsonl'),
        raw
          .filter(r => group(r) === g)
          .map(r => JSON.stringify(r))
          .join('\n') + '\n',
      )
  }
  const rows = validate(
    groups.flatMap(g =>
      readFileSync(join(folder, g + '.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => {
          const r = JSON.parse(line)
          if (group(r) !== g) throw Error('Mixed locator groups')
          return r
        }),
    ),
  )
  const md = render(rows)
  if (dest) writeFileSync(join(folder, 'metrics.md'), md)
  else if (!isDeepStrictEqual(readFileSync(join(folder, 'metrics.md'), 'utf8'), md)) throw Error('Stale summary')
  console.log(rows.length + ' records checked, ' + rows.filter(r => !r.passed).length + ' strict failures retained')
}
