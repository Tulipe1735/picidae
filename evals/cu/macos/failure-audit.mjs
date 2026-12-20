// 只读复核首批 76 条记录。不把后续复测、真人或探针并入原分母。
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { measurements, validate } from './analyze.mjs'

const report = new URL('../../../results/cu/macos-failure-audit.md', import.meta.url)
const classes = {
  focus: ['前台变化，来源未定', '含基线前失焦和额外失焦。两轮还暴露了夹具取消滞后。'],
  adapter: ['适配器时序', '几何异步或最小化时 AX 超时，未得到预期的过期重定位或中止回执。'],
  fixture: ['夹具未触发', '最小化指令后应用未证实状态变化，无法测试中止。'],
  setup: ['启动异常，来源未定', '建立基线前遇到无效 AX 对象，未到达预定干预点。'],
  exposure: ['框架 AX 能力边界', '启用状态未知或缺少渲染树，不能据此放宽写入保护。'],
  overlap: ['实验覆盖不足', '内容和业务核验通过，按压调用内没有前台编辑事件。'],
  ambiguity: ['视觉歧义', '真实定位器返回拒绝。同名控件的内部标识未在画面中显示。'],
}

export function readOriginal() {
  return ['tree', 'semantic', 'mock', 'terra'].flatMap(group =>
    readFileSync(new URL('./macos-p0/' + group + '.jsonl', report), 'utf8')
      .trim()
      .split('\n')
      .map(line => {
        const r = JSON.parse(line)
        if (group !== (r.scenario === 'm2' ? 'tree' : (r.locator ?? 'semantic'))) throw Error('Mixed locator groups')
        return r
      }),
  )
}

// 先做整数纳秒差，再输出相对时间。缺失证据不可代入零值。
const ms = (start, end, digits = 1) => (Number(BigInt(end) - BigInt(start)) / 1e6).toFixed(digits)
const between = (a, b, c) => BigInt(a) < BigInt(b) && BigInt(b) < BigInt(c)
const settings = [
  'framework',
  'electronAX',
  'scenario',
  'routing',
  'locator',
  'fault',
  'phase',
  'trigger',
  'typing',
  'delayMs',
]

function classify(r) {
  const check = ok => {
    if (!ok) throw Error('Missing or inconsistent failure evidence ' + r.id)
  }
  check(r.final?.typist?.focusEvents?.length && r.final?.target && r.auditComplete)
  const { target, typist } = r.final
  const { calls, metrics: m } = r
  const { dispatches, after, input, oracle } = measurements(r)
  const stamp = (event, op) => r.audit.find(e => e.event === event && (!op || e.op === op))?.atNs
  const events = typist.focusEvents
  const zero = events[0].atNs
  const at = t => ms(zero, t)
  const losses = events.filter(e => e.event === 'loss').map(e => e.atNs)
  const loss = losses[0]
  const first = calls[0]
  check(events[0].event === 'gain' && typist.editorFocusLosses === 0 && !target.B.changes.length)
  check(
    typist.focusLosses === losses.length &&
      events.every(
        (e, i) => e.event === (i % 2 === 0 ? 'gain' : 'loss') && (!i || BigInt(events[i - 1].atNs) < BigInt(e.atNs)),
      ),
  )
  check(
    dispatches === r.audit.filter(e => e.event === 'returned').length &&
      dispatches === r.trace.filter(t => t.decision === 'dispatched').length,
  )
  const result = (group, evidence, diagnosis, lateFill = false) => ({ group, evidence, diagnosis, lateFill })

  if (r.scenario === 'm2') {
    const tasks = m.tasks.filter(t => !t.deny)
    const success = tasks.filter(t => t.ok).length
    const warm = '热读结束 ' + r.trees.warm.sinceSpawnMs.toFixed(1) + '，操作 ' + success + '/' + tasks.length
    if (r.framework === 'swiftui') {
      const notes = r.trees.rebuilt.nodes.find(n => n.identifier === 'notes')
      check(
        notes?.owned &&
          notes.writable &&
          notes.enabled === null &&
          tasks.find(t => t.target === 'Notes')?.reason === 'Inactive or changed AX control',
      )
      return result('exposure', warm, 'Notes 可写，AXEnabled 未知。阻断符合保护条件。')
    }
    const polls = Object.keys(r.trees).filter(k => k.startsWith('poll')).length
    check(r.electronAX === 'default' && !m.phases.warm.some(c => c.found) && r.firstAvailableMs === null && !dispatches)
    return result('exposure', warm, '默认组轮询 ' + polls + ' 次未读到 Title。manual、app 是不同模式对照。')
  }
  if (r.error?.includes('AXTitle failed (-25202)')) {
    check(!r.baseline && !r.trace.length && !calls.length && !dispatches && !r.triggerNs && !r.disturbance)
    return result(
      'setup',
      '末次采样 ' + at(typist.atNs) + '，未调用定位器',
      'AXTitle 无效对象。缺少证据判断对象失效原因。',
    )
  }
  if (r.error?.includes('geometry mismatch')) {
    const i = r.fault === 'move' ? 0 : 2
    const sizes = [r.baseline.target, r.disturbance, r.restored].filter(Boolean).map(s => s.frame[i])
    check(r.disturbance && !dispatches && sizes[0] !== sizes[1])
    return result(
      'adapter',
      (i ? '宽度 ' : '横坐标 ') + sizes.join('→') + ' 点，定位结束 ' + at(first.endedNs),
      'AX 与 SCWindow 几何不一致，零派发，未转为 stale。',
    )
  }
  if (r.interrupted === 'No independent invalidation') {
    check(r.trigger === 'minimize' && target.minimized === false && !stamp('interrupt'))
    return result(
      'fixture',
      '触发后 ' + ms(r.triggerNs, target.atNs) + ' 仍未最小化',
      '原报告记录旧夹具缺少可最小化样式。无有效接管时刻。',
    )
  }
  if (r.interrupted?.includes('AXWindows failed (-25204)')) {
    check(target.minimized && !stamp('interrupt') && after === null && dispatches === 1 && stamp('returned', 'fill'))
    return result(
      'adapter',
      '触发后 ' + ms(r.triggerNs, target.invalidatedAt) + ' 确认最小化',
      'AXWindows 超时。只有填写记录，缺少原生中止记录。',
    )
  }
  if (r.trace.at(-1)?.point?.status === 'blocked') {
    check(r.fault === 'qualified' && dispatches === 1 && target.A.previews === 0)
    return result(
      'ambiguity',
      '定位 ' + ms(first.startedNs, first.endedNs) + '，只填值',
      '两个 Preview，模型返回 blocked。alias 单按钮对照不能替代此题。',
    )
  }
  if (m?.failures?.includes('No foreground text change during AXPress')) {
    const begin = stamp('dispatch', 'click')
    const end = stamp('returned', 'click')
    check(
      !loss &&
        m.inputMatches &&
        oracle === 'PASS/PASS' &&
        BigInt(begin) < BigInt(end) &&
        m.overlap &&
        m.failures.length === 1 &&
        !typist.changes.some(c => between(begin, c.atNs, end)),
    )
    return result(
      'overlap',
      input + '，AXPress ' + ms(begin, end, 3),
      '按压期间 0 次编辑。两条 Oracle 通过，仍未达并发要求。',
    )
  }

  check(loss && !target.active && typist.firstResponder)
  if (r.setupFocus?.windowLosses) {
    check(events[2]?.event === 'gain' && BigInt(stamp('manual_ax_returned')) < BigInt(loss))
    check(!dispatches && !calls.length && !r.setupFocus.targetEvents)
    return result(
      'focus',
      '启用 AX 返回后 ' + ms(stamp('manual_ax_returned'), loss) + ' 失焦，持续 ' + ms(loss, events[2].atNs),
      '准备阶段目标无焦点事件。无法归因于启用 AX。',
    )
  }
  if (r.error === 'Unexpected foreground') {
    check(!r.baseline.typist.active && !r.triggerNs && !dispatches)
    return result(
      'focus',
      '失焦 ' + at(loss) + '，基线 ' + at(r.baseline.typist.atNs),
      '建立基线时 Typist 已不在前台。未触发最小化。',
    )
  }
  if (r.error === 'Visual decision expired') {
    check(r.delayMs === 31000 && !dispatches && between(first.startedNs, loss, first.endedNs))
    return result(
      'focus',
      '失焦 ' + at(loss) + '，定位结束 ' + at(first.endedNs),
      '等待中失焦。31 秒延迟另触发帧龄保护，零派发。',
    )
  }
  if (r.scenario === 'm4') {
    check(events[2]?.event === 'gain')
    const gain = events[2].atNs
    check(
      losses.length === 2 &&
        !typist.active &&
        after === 0 &&
        stamp('interrupt') &&
        between(r.triggerNs, loss, gain) &&
        target.focusEvents.some(e => e.event === 'gain' && between(r.triggerNs, e.atNs, gain)) &&
        BigInt(stamp('returned', 'fill')) < BigInt(r.triggerNs) &&
        dispatches === 1 &&
        BigInt(gain) < BigInt(losses[1]) &&
        !target.focusEvents.some(e => e.event === 'gain' && BigInt(e.atNs) > BigInt(gain)),
    )
    return result(
      'focus',
      '切回 ' + at(gain) + '，再过 ' + ms(gain, losses[1]) + ' 失焦',
      '预期切换之外又失焦一次，目标未再获焦。接管后新增派发 0。',
    )
  }
  check(r.error === 'Typist is not the foreground editor' && dispatches === 1 && target.A.text === 'Sample')
  const fill = stamp('dispatch', 'fill')
  if (between(first.startedNs, loss, first.endedNs)) {
    check(events[2]?.event === 'gain' && between(loss, events[2].atNs, fill))
    const focus = stamp('field_focus')
    check(r.framework !== 'swiftui' || between(loss, focus, fill))
    const prep = focus ? '，字段聚焦 ' + at(focus) : ''
    return result(
      'focus',
      '失焦 ' + at(loss) + '，恢复 ' + at(events[2].atNs) + prep + '，填写 ' + at(fill),
      '等待定位时失焦，随后仍填值。' + input + '，夹具未及时取消。',
      true,
    )
  }
  check(calls.length === 1 && BigInt(loss) > BigInt(stamp('returned', 'fill')))
  return result(
    'focus',
    '填值返回后 ' + ms(stamp('returned', 'fill'), loss) + ' 失焦',
    '等待后续输入，尚未请求点击。' + input + '，失焦来源未知。',
  )
}

export function audit(records) {
  const rows = validate(structuredClone(records))
  const failed = rows.filter(r => r.passed === false)
  if (rows.length !== 76 || failed.length !== 23 || rows.some(r => typeof r.passed !== 'boolean'))
    throw Error('Unexpected original trial counts')
  return failed.map(r => {
    // 只列原主表内后续的同参数试次，显式区分不同 worker 构建。
    const retries = rows
      .slice(rows.indexOf(r) + 1)
      .filter(t => settings.every(k => r[k] === t[k]))
      .map(
        t =>
          '`' +
          t.id +
          '` ' +
          (t.passed ? '通过' : '未通过') +
          (t.version.workerSha256 !== r.version.workerSha256 ? '（新构建）' : ''),
      )
    return {
      id: r.id,
      kind: r.locator === 'terra' ? 'Terra' : r.locator === 'mock' ? '模拟' : 'AX',
      retries,
      ...classify(r),
    }
  })
}

export function renderAudit(rows) {
  const lines = [
    '# macOS 首批 23 条未通过试次复核',
    '',
    '范围限[首批主表](macos-p0/metrics.md)中的 76 条自动记录，夹具版本差异见[原报告](macos-p0.md)。保留原始判定，按最直接可核实的失败表现互斥计数。一个试次可能同时暴露多个问题。',
    '',
    '| 主要分组 | AX | 模拟 | Terra | 合计 | 判定边界 |',
    '|---|---:|---:|---:|---:|---|',
  ]
  for (const [key, [name, reason]] of Object.entries(classes)) {
    const items = rows.filter(r => r.group === key)
    lines.push(
      '| ' +
        [name, ...['AX', '模拟', 'Terra'].map(k => items.filter(r => r.kind === k).length), items.length, reason].join(
          ' | ',
        ) +
        ' |',
    )
  }
  lines.push(
    '',
    '## 失焦与派发的先后关系',
    '',
    '三轮 M4 在切回 Typist 后约 41–44 ms 再次失焦，目标没有再获焦。两次 Electron 准备阶段的失焦距 AX 启用返回分别约 1.2 秒和 64 ms，尚未启动视觉定位。三轮仅缺按压内重叠的试次中，按压时间窗均不足 1 ms，常规输入间隔约 27 ms。',
    '',
    '旧记录只跟踪目标和 Typist，未采集接替前台的应用身份。窗口失焦期间，编辑器仍可保持第一响应者。旧数据不足以断定某一框架或其他进程抢焦。',
    '',
    rows
      .filter(r => r.lateFill)
      .map(r => '`' + r.id + '`')
      .join('、') +
      ' 两轮在视觉等待期间先失焦，恢复后仍派发填值，A 实际变成 Sample。旧夹具只在下一次等待输入计数时处理输入异常，未及时取消在途动作。SwiftUI 这轮的字段聚焦晚于失焦，无法解释此前的失焦。另一轮 SwiftUI 在填值返回后才失焦。两者应分开分析。',
    '',
    '## 逐条证据',
    '',
    '时间单位为毫秒。无特别说明时，以 Typist 首次获得窗口焦点为零点。M2 热读结束时间从创建 worker 前起算。复测只列[旧清单](../../evals/cu/macos/matrix.json)内后续同参数记录，不替换原结果。新构建表示 worker 摘要已变，同一 worker 下夹具也可能变更。',
    '',
    '| 原试次 | 组别 | 主要分组 | 关键时间与状态 | 判断及限制 | 同参数后续试次 |',
    '|---|---|---|---|---|---|',
  )
  for (const r of rows)
    lines.push(
      '| ' +
        ['`' + r.id + '`', r.kind, classes[r.group][0], r.evidence, r.diagnosis, r.retries.join('、') || '—'].join(
          ' | ',
        ) +
        ' |',
    )
  lines.push('', '运行 `node evals/cu/macos/failure-audit.mjs` 离线核对本页。加 `--print` 将重算结果输出到标准输出。')
  return lines.join('\n') + '\n'
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const md = renderAudit(audit(readOriginal()))
  if (process.argv[2] === '--print') process.stdout.write(md)
  else if (!readFileSync(report).equals(Buffer.from(md))) throw Error('Stale failure audit')
  else console.log('Verified original 23 failures against 76 records')
}
