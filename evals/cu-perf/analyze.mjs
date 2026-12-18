import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { scenarios, key, readTrials } from './design.mjs'
import { describe, paired, resamples, seed } from './stats.mjs'
import { report } from './report.mjs'

const directory = process.argv[2] ?? fileURLToPath(new URL('../../results/cu-perf', import.meta.url))
const rows = readTrials(directory + '/trials.jsonl')
const index = new Map(rows.map(r => [key(r), r]))
assert.equal(index.size, rows.length, 'Duplicate trial')
const n = 15
const headline = {
  'cold-start-read': 'coldStartMs',
  'tier1-semantic': 'workflowMs',
  'tier2-noise-gate': 'workflowMs',
  'tier2-canvas-restore': 'workflowMs',
  'takeover-preempt': 'preemptMs',
}

function metrics(r) {
  const out = {}
  if (r.typed !== undefined) Object.assign(out, { typed: r.typed, focusChanges: r.focusChanges })
  if (r.backend === 'global-xdotool') return out
  const metric = headline[r.scenario]
  out[metric] = r[metric]
  out.peakRssMb = r.peakRssKb / 1024
  if (r.workflowMs !== undefined) {
    out.observedFrames = r.observedFrames
    if (r.trace.some(e => e.tier === 2)) {
      const wait = r.trace.reduce((ms, e) => ms + (e.modelMs ?? 0) + (e.settleMs ?? 0), 0)
      out.locateAndSettlePercent = (100 * wait) / r.workflowMs
    }
    out.staleRetries = r.staleRetries
    out.maxNoiseMad = r.maxNoiseMad
  }
  if (r.misdispatches !== undefined) out.misdispatches = r.misdispatches
  for (const event of r.trace) {
    const prefix = event.decision === 'stale' ? 'stale' : event.op
    if (event.tier === 2) {
      // captureMs includes PNG encoding on both workers. The round trip also
      // includes pipe transport, base64 serialization and Node JSON decoding.
      out[prefix + '.prepareMs'] = event.captureMs
      out[prefix + '.prepareRoundTripMs'] = event.frame.prepareRoundTripMs
      out[prefix + '.locateMs'] = event.modelMs
      if (event.decision === 'blocked') continue
      out[prefix + '.commitGateMs'] = event.gateMs
      out[prefix + '.observedFrames'] = event.observed
      out[prefix + '.inFlightFrames'] = event.observed - 1
      out[prefix + '.maxNoiseMad'] = event.maxNoiseMad
    } else {
      out[prefix + '.gateMs'] = event.gateMs
    }
    if (event.decision === 'dispatched') {
      out[prefix + '.dispatchMs'] = event.dispatchMs
      out[prefix + '.settleMs'] = event.settleMs
    }
  }
  return out
}

function group(scenario, backend) {
  return Array.from({ length: n }, (_, i) => {
    const id = key({ scenario, backend, runIndex: i + 1 })
    const row = index.get(id)
    assert(row, 'Missing ' + id)
    return row
  })
}
function summarize(trials) {
  const values = trials.map(metrics)
  const metricsByName = Object.fromEntries(Object.keys(values[0]).map(name => [name, values.map(v => v[name])]))
  const stats = { n: trials.length, passCount: trials.filter(r => r.pass).length }
  if (trials[0].scenario === 'takeover-preempt')
    stats.zeroMisdispatchCount = trials.filter(r => r.misdispatches === 0).length
  if (trials[0].typed !== undefined) {
    stats.focusLossCount = trials.filter(r => r.focusChanges > 0).length
    stats.exactTextCount = trials.filter(r => r.exactText).length
  }
  stats.metrics = Object.fromEntries(Object.entries(metricsByName).map(([name, xs]) => [name, describe(xs)]))
  return { stats, metricsByName }
}

const summary = {
  design: {
    pairs: n,
    resamples,
    seed,
    ratio: 'Python p50 / Rust p50',
    difference: 'Python minus Rust',
    rssUnit: 'MiB',
  },
  scenarios: {},
}
for (const scenario of scenarios) {
  const rust = summarize(group(scenario, 'rust'))
  const python = summarize(group(scenario, 'python'))
  const comparisons = {}
  for (const [name, xs] of Object.entries(rust.metricsByName)) {
    if (name.endsWith('Ms') || name === 'peakRssMb') comparisons[name] = paired(xs, python.metricsByName[name])
  }
  const result = { headline: headline[scenario], rust: rust.stats, python: python.stats, paired: comparisons }
  if (scenario === 'tier1-semantic') result['global-xdotool'] = summarize(group(scenario, 'global-xdotool')).stats
  summary.scenarios[scenario] = result
}
assert.equal(rows.length, n * (scenarios.length * 2 + 1), 'Unexpected trials')
const failures = rows.filter(r => !r.pass)
assert.equal(failures.length, 0, 'Failed invariants in ' + failures.map(key).join(', '))
const markdown = report(summary)
writeFileSync(directory + '/summary.json', JSON.stringify(summary, null, 2) + '\n')
writeFileSync(directory + '/README.md', markdown)
console.log('Analyzed ' + rows.length + ' trials')
