// 新对照有独立清单和归档。旧批次中的失败不因复测成功而改判。
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { archiveTrial, verifyPass } from './analyze.mjs'
import { manifestHash, scoreDiscovery } from './discovery.mjs'
import { inspectForeground, verifyLossCancellation } from './foreground.mjs'
import { terraOptions } from './matrix.mjs'
import { pauseForCapture } from './interference.mjs'
import { parseOptions } from './options.mjs'

const read = path => JSON.parse(readFileSync(path, 'utf8'))
const plan = read(new URL('./focus-matrix.json', import.meta.url))
export const trials = Object.entries(plan).flatMap(([batch, items]) =>
  items.map(([name, cmd, real]) => {
    const args = (cmd + (real ? ' ' + terraOptions : '')).split(' ')
    const opts = parseOptions(args)
    const group = opts.control ? 'control' : (opts.locator ?? 'semantic')
    return { batch, name, id: batch + '/' + name, args, opts, group }
  }),
)
const groups = ['control', 'semantic', 'mock', 'terra']
const folder = fileURLToPath(new URL('../../../results/cu/macos-focus', import.meta.url))
const diff = (end, start) => Number(BigInt(end) - BigInt(start)) / 1e6
const isReference = (batch, name) =>
  batch === 'exitCases' || (['compare', 'confirm'].includes(batch) && name.startsWith('pre-'))
const isProbe = r => ['loss', 'setup-loss'].includes(r.fault)

export function review(rows) {
  const index = new Map(rows.map(r => [r.id, r]))
  if (index.size !== trials.length || index.size !== rows.length) throw Error('Duplicate or missing comparison')
  // 先验证二进制指纹，绝不能只用目录名判断版本。
  const pre = index.get('exitCases/swiftui-mock')?.version.workerSha256
  const post = index.get('drain/swiftui-mock')?.version.workerSha256
  if (!pre || !post || pre === post) throw Error('No distinct worker builds')
  return trials.map(({ id, opts, group, batch, name }) => {
    const r = index.get(id)
    if (
      !r ||
      (['exitCases', 'drain', 'ab', 'compare', 'confirm', 'verify'].includes(batch) &&
        r.version.workerSha256 !== (isReference(batch, name) ? pre : post)) ||
      r.framework !== opts.framework ||
      r.scenario !== opts.values.scenario ||
      r.locator !== opts.locator ||
      r.axMode !== opts.axMode ||
      r.fault !== opts.fault ||
      r.routing !== opts.routing ||
      r.trigger !== opts.trigger ||
      r.phase !== opts.phase ||
      (r.returnMs ?? 0) !== Number(opts.values['return-ms'] ?? 0) ||
      (r.scenario === 'm5' && r.typing !== opts.values.typing) ||
      (r.framework === 'electron' && r.electronAX !== opts.electronAX) ||
      (group === 'mock' && r.delayMs !== opts.delayMs) ||
      (group === 'terra' &&
        r.calls.length &&
        (r.model?.name !== opts.values.model ||
          r.model?.protocol !== 'responses' ||
          r.calls.some(c => c.returnedModel && c.returnedModel !== r.model.name))) ||
      (group !== 'terra' && r.model) ||
      (group === 'control' && (r.trace.length || r.audit.length || r.calls.length))
    )
      throw Error('Incorrect comparison ' + id)
    if (
      ['compare', 'confirm'].includes(batch) &&
      r.triggerNs &&
      r.passed &&
      !(
        r.settleMs >= 1000 &&
        r.workerExit?.code === 0 &&
        r.workerExit.atNs &&
        diff(r.final.typist.atNs, r.calls.at(-1).endedNs) > 990
      )
    )
      throw Error('Insufficient observation ' + id)
    const fg = inspectForeground(r)
    const probe = isProbe(r) ? verifyLossCancellation(r) : null
    if (r.cancellation?.verified && !probe?.verified) throw Error('Unverified cancellation ' + id)
    if (r.scenario === 'm2') {
      if (r.manifestHash !== manifestHash) throw Error('Manifest mismatch ' + id)
      r.metrics = scoreDiscovery(r)
    }
    // 早期无 worker 对照曾误把干预前的失焦当作预期失焦。保留在线判定并另列复核结果。
    if (r.passed && (!r.metrics?.passed || r.error || probe || (!fg.verified && !id.startsWith('control/'))))
      throw Error('Unverified success ' + id)
    if (
      r.passed &&
      group === 'control' &&
      (!r.final ||
        !r.baseline ||
        r.final.target.B.changes.length ||
        r.final.target.A.changes.length ||
        r.final.typist.chars !== (r.typing === 'sustained' ? 480 : 0))
    )
      throw Error('Invalid control evidence ' + id)
    if (r.passed && group !== 'control') {
      if (!r.auditComplete) throw Error('Missing audit ' + id)
      if (r.workerExit && (r.workerExit.code !== 0 || r.workerExit.signal)) throw Error('Unclean worker exit ' + id)
      if (
        r.scenario === 'm5' &&
        (!r.calls.every(c =>
          r.final.typist.changes.some(e => BigInt(e.atNs) > BigInt(c.startedNs) && BigInt(e.atNs) < BigInt(c.endedNs)),
        ) ||
          r.final.typist.chars !== { burst: 1440, local: 48, sustained: 480 }[r.typing])
      )
        throw Error('Invalid input overlap ' + id)
      verifyPass(r)
    }
    const strict = r.passed && fg.verified
    const attempts = r.auditComplete ? r.audit.filter(e => e.event === 'dispatch') : null
    const typist = r.final?.typist
    const keys =
      typist?.timeline.filter(e => e.event === 'keyLoss' && r.acquired && BigInt(e.atNs) > BigInt(r.acquired)) ?? []
    const extra = keys[1]
    const gain =
      extra &&
      typist.timeline.find(
        e => e.event === 'keyGain' && BigInt(e.atNs) > BigInt(keys[0].atNs) && BigInt(e.atNs) < BigInt(extra.atNs),
      )
    const call = r.calls.find(
      c => keys[0] && BigInt(c.startedNs) < BigInt(keys[0].atNs) && BigInt(keys[0].atNs) < BigInt(c.endedNs),
    )
    const interrupted = r.audit.find(e => e.event === 'interrupt')
    const firstLoss = keys[0]
    const lag = interrupted && firstLoss && diff(interrupted.atNs, firstLoss.atNs)
    const click = attempts?.find(e => e.op === 'click')
    const end = r.audit.find(e => e.event === 'returned' && e.op === 'click')
    const issue = probe
      ? probe.verified
        ? '注入失焦，取消已核实'
        : '注入或取消证据不足'
      : !fg.verified
        ? fg.external
          ? '额外进程激活'
          : firstLoss?.active
            ? '仅窗口失焦'
            : '前台证据异常'
        : strict
          ? '通过'
          : r.metrics?.failures?.includes('No foreground text change during AXPress')
            ? '按压内无编辑'
            : r.scenario === 'm2'
              ? r.metrics.tasks.find(t => !t.ok)?.reason
              : r.trace.some(t => t.point?.status === 'blocked')
                ? '模型拒绝'
                : (r.error ?? r.interrupted ?? '未通过')
    return {
      id,
      group,
      strict,
      exitMs: interrupted && r.workerExit?.atNs ? diff(r.workerExit.atNs, interrupted.atNs) : null,
      build: r.version.workerSha256 === pre ? '旧' : r.version.workerSha256 === post ? '新' : '—',
      capturing: interrupted?.captureInFlight,
      issue,
      fg,
      probe,
      keys,
      call: call?.op,
      lag,
      extraMs: gain ? diff(extra.atNs, gain.atNs) : null,
      attempts: attempts?.length ?? null,
      pressUs: click && end ? Math.round(diff(end.atNs, click.atNs) * 1000) : null,
      r,
    }
  })
}

export function table(rows) {
  const lines = [
    '# 前台失焦调查逐轮记录',
    '',
    '旧批次见[失败审计](../macos-failure-audit.md)。新对照单独统计。仅记录进程角色与系统组件分类。构建列依照二进制摘要，ab 的 pre、post 实测均为新构建，以 compare 和 confirm 比较两版。退出耗时从中止到 Node 观测进程退出。额外失焦时间从切回 Typist 开始计。按压耗时取相邻原生尝试和返回的时间差。空格用破折号标记。',
    '',
  ]
  for (const group of groups) {
    const set = rows.filter(e => e.group === group)
    lines.push(
      '## ' + { control: '无 worker 对照', semantic: 'AX 诊断', mock: '模拟定位', terra: '真实 Terra' }[group],
      '',
      set.length +
        ' 轮，定位请求 ' +
        set.reduce((n, e) => n + e.r.calls.length, 0) +
        ' 次。故意失焦的负对照保留 M5 失败并单列取消证据。',
      '',
      '| 试次 | 构建 | 中止时采图 | 退出 ms | 激活顺序 | 失焦数 | 再失焦 ms | 调用 | 派发 | 接管后 | 字符数 | AXPress μs | 调用内编辑 | 严格复核 |',
      '|---|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---|',
    )
    for (const e of set) {
      const { r, fg } = e
      lines.push(
        '| ' +
          [
            e.id,
            e.build,
            e.capturing == null ? null : e.capturing ? '是' : '否',
            e.exitMs?.toFixed(2),
            fg.owners?.join(' → ') || '—',
            fg.keyLosses,
            e.extraMs?.toFixed(2),
            r.calls.length,
            e.attempts,
            r.metrics?.newDispatchesAfterTakeover,
            r.typing !== 'none' ? r.final?.typist.chars : null,
            e.pressUs,
            r.metrics?.inputChangesDuringCall?.click,
            (e.strict ? '✓ ' : '× ') + e.issue,
          ]
            .map(x => x ?? '—')
            .join(' | ') +
          ' |',
      )
    }
    lines.push('')
  }
  return lines.join('\n')
}

export function readRows(dir = folder) {
  return groups.flatMap(g =>
    readFileSync(join(dir, g + '.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => {
        const r = JSON.parse(line)
        if (trials.find(t => t.id === r.id)?.group !== g) throw Error('Mixed groups')
        return r
      }),
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, root, dest] = process.argv.slice(2)
  if (action === '--run' && root) {
    if (!dest) throw Error('Specify the pre-drain reference binary as the last argument')
    mkdirSync(root, { mode: 0o700 })
    for (const { batch, name, args, group } of trials) {
      mkdirSync(join(root, batch), { recursive: true })
      const real = group === 'terra'
      const res = spawnSync(
        real ? join(homedir(), '.local/bin/picidae-terra') : process.execPath,
        [
          ...(real ? ['exec', process.execPath] : []),
          fileURLToPath(new URL('../macos.mjs', import.meta.url)),
          ...args,
          '--out',
          join(root, batch, name),
        ],
        {
          stdio: 'inherit',
          env: isReference(batch, name) ? { ...process.env, PICIDAE_NATIVE_BIN: resolve(dest) } : process.env,
        },
      )
      if (res.error || res.signal) throw res.error ?? Error(res.signal)
      if (res.status !== 0) process.exitCode = 1
      if (pauseForCapture(read(join(root, batch, name, 'report.json'))))
        throw Error('Batch stopped after a system notification or capture interruption')
    }
  } else if (action === '--collect' && root && dest) {
    const raw = trials.map(({ id }) => archiveTrial(read(join(root, id, 'report.json')), id))
    const checked = review(structuredClone(raw))
    mkdirSync(dest)
    for (const g of groups)
      writeFileSync(
        join(dest, g + '.jsonl'),
        raw
          .filter((r, i) => checked[i].group === g)
          .map(r => JSON.stringify(r))
          .join('\n') + '\n',
      )
    writeFileSync(join(dest, 'metrics.md'), table(checked))
  } else if (!action || action === '--check') {
    const data = review(readRows(root))
    if (table(data) !== readFileSync(join(root ?? folder, 'metrics.md'), 'utf8')) throw Error('Summary mismatch')
    console.log(data.length + ' trials verified')
  } else throw Error('Use --run NEW_ROOT REFERENCE_BINARY, --collect ROOT NEW_OUT or --check [OUT]')
}
