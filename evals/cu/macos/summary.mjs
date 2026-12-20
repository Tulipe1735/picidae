// 从本地试次中提取可共享证据，省略键入内容、逐键时间戳、路径和窗口标识。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

function summarize(directory) {
  const r = JSON.parse(readFileSync(join(directory, 'report.json'), 'utf8'))
  if (r.backend !== 'macos' || !['m4', 'm5'].includes(r.scenario)) throw Error('Expected an AppKit report')
  const m = r.metrics ?? {}
  const changed = r.final?.typist?.changes ?? []
  const target = r.final?.target
  const attempts = r.audit.filter(e => e.event === 'dispatch')
  const lengths = attempts.map(e => changed.filter(t => BigInt(t.atNs) < BigInt(e.atNs)).at(-1)?.length ?? 0)
  return {
    scenario: r.scenario,
    trigger: r.trigger,
    typing: r.typing,
    macOS: r.os,
    arch: r.arch,
    passed: r.passed,
    reason: r.error ?? m.failures?.join(' / '),
    operations: attempts.map(e => e.op),
    returned: r.audit.filter(e => e.event === 'returned').length,
    interruption: r.interrupted,
    triggerToInterruptionMs: m.abortMs,
    newDispatchesAfterTakeover: m.newDispatchesAfterTakeover,
    previewCount: target?.A.previews,
    siblingEdits: target?.B.changes.length,
    unexpectedTargetGains: r.scenario === 'm5' ? m.targetGains : undefined,
    focusLosses: m.focusLosses,
    editorFocusLosses: m.editorFocusLosses,
    input:
      r.scenario === 'm5'
        ? {
            expected: r.expected.length,
            received: r.final?.typist.chars,
            matched: m.inputMatches,
            lengthsAtDispatch: lengths,
            overlap: m.overlap,
            changesDuringCall: m.inputChangesDuringCall,
          }
        : undefined,
    oracle: r.verdicts?.map(v => ({ kind: v.kind, status: v.status })),
  }
}
const dirs = process.argv.slice(2)
if (!dirs.length || new Set(dirs).size !== dirs.length) throw Error('Provide distinct trial directories')
console.log(JSON.stringify(dirs.map(summarize), null, 2))
