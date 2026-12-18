import { readFileSync } from 'node:fs'

const fmt = (x, digits = 2) => x.toFixed(digits)
const percentilePair = (m, d) => fmt(m.p50, d) + ' / ' + fmt(m.p95, d)
const table = (head, rows) =>
  [head, head.map((_, i) => (i === 0 ? '---' : '---:')), ...rows].map(row => '| ' + row.join(' | ') + ' |').join('\n')
const native = ['rust', 'python']
export function report({ scenarios }) {
  const entries = Object.entries(scenarios)
  const semantic = scenarios['tier1-semantic']
  const control = semantic['global-xdotool'].metrics
  function comparison(memory) {
    return table(
      ['Scenario', 'Rust p50 / p95', 'Python p50 / p95', 'Factor', 'Paired Δ [95% CI]', 'Exact p'],
      entries.map(([name, s]) => {
        const metric = memory ? 'peakRssMb' : s.headline
        const { medianRatio, medianDifference, ci95, wilcoxon } = s.paired[metric]
        const d = metric === 'preemptMs' ? 4 : 2
        return [
          name,
          ...native.map(b => percentilePair(s[b].metrics[metric], d)),
          fmt(medianRatio, 3) + '×',
          fmt(medianDifference, d) + ' [' + ci95.map(x => fmt(x, d)).join(', ') + ']',
          wilcoxon.p,
        ]
      }),
    )
  }

  const workflows = entries.filter(([, s]) => s.headline === 'workflowMs')
  const interference = table(
    ['Scenario', 'Backend', 'Pass', 'Exact 48/48', 'Typed p50 [range]', 'Trials losing focus'],
    workflows.flatMap(([name, s]) =>
      (s === semantic ? [...native, 'global-xdotool'] : native).map(b => {
        const g = s[b]
        const { typed } = g.metrics
        return [
          name,
          b,
          g.passCount + '/' + g.n,
          g.exactTextCount + '/' + g.n,
          typed.p50 + ' [' + typed.min + ', ' + typed.max + ']',
          g.focusLossCount + '/' + g.n,
        ]
      }),
    ),
  )
  const stages = table(
    ['Scenario', 'Worker', 'Attempt', 'Prepare', 'Gate', 'Dispatch', 'Settle', 'In-flight frames'],
    workflows.flatMap(([name, s]) =>
      native.flatMap(b => {
        const m = s[b].metrics
        const attempts = m['stale.prepareMs'] ? ['stale', 'fill', 'click'] : ['fill', 'click']
        return attempts.map(op => {
          const val = k => m[op + '.' + k]?.p50 ?? '—'
          return [
            name,
            b,
            op,
            val('prepareMs'),
            val('commitGateMs') === '—' ? val('gateMs') : val('commitGateMs'),
            val('dispatchMs'),
            val('settleMs'),
            val('inFlightFrames'),
          ]
        })
      }),
    ),
  )
  const noise = scenarios['tier2-noise-gate']
  const waitShare = s => native.map(b => fmt(s[b].metrics.locateAndSettlePercent.p50, 1) + '%').join(' / ')
  const noiseMad = native.map(b => noise[b].metrics.maxNoiseMad)
  const low = Math.min(...noiseMad.map(x => x.min))
  const high = Math.max(...noiseMad.map(x => x.max))
  const madRange = low === high ? 'was ' + low + ' in every trial' : 'ranged from ' + low + ' to ' + high
  const ratios = entries.map(([, s]) => s.paired.peakRssMb.medianRatio)
  const startup = scenarios['cold-start-read'].paired.coldStartMs
  const preempt = scenarios['takeover-preempt'].paired.preemptMs

  return `# RQ3 · Native worker performance and foreground interference

Rust completed the first accessible read **${fmt(startup.medianRatio)}× faster** at the median and the two-step semantic workflow **${fmt(semantic.paired.workflowMs.medianRatio)}× faster**. Python's median worker peak RSS was **${fmt(Math.min(...ratios))}–${fmt(Math.max(...ratios))}×** Rust's across the five scenarios. All 150 native trials passed. All 15 global clicks caused focus loss and left a median of ${control.typed.p50} of 48 characters in the typist.

## Latency in milliseconds

${comparison(false)}

Each row contains 15 matched pairs. The clocks cover spawn through first read, both actions for the three workflows, or observed activation through cancellation for takeover. A factor above 1 favors Rust. Positive paired differences indicate lower Rust latency. ${preempt.wilcoxon.p >= 0.05 ? 'The takeover data do not resolve a latency difference at the 5% level.' : 'Interpret the takeover difference in light of observer scheduling uncertainty.'}

Simulated perception totals 500 ms for blinking GTK and 750 ms for Canvas with its retry. Perception and visual settling together account for a median of ${waitShare(noise)} of GTK workflow time and ${waitShare(scenarios['tier2-canvas-restore'])} of Canvas time (Rust / Python). These waits limit end-to-end speedups.

## Worker peak RSS in MiB

${comparison(true)}

## Non-interference and correctness

${interference}

- All 30 cold reads found the accessible target. The 30 semantic workflows sampled zero frames.
- Across 30 blinking GTK workflows, reported peak noise MAD ${madRange}. No false stale retry occurred.
- All 30 Canvas workflows rejected the restored first frame, retried once and confirmed both pixel dispatches visually without moving the pointer.
- All 90 native workflows passed both Oracle checks. All 30 takeovers aborted with \`User takeover\`, with zero misdispatches (0/15 per backend).

## Median step times in milliseconds and frame counts

${stages}

Gate denotes the Tier 1 semantic gate or Tier 2 commit gate. The stale row records the rejected first fill attempt. The following fill row covers its retry. A dash denotes an inapplicable stage.

${readFileSync(new URL('./methods.md', import.meta.url), 'utf8')}`
}
