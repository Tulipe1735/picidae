import assert from 'node:assert/strict'

const sorted = values => [...values].sort((a, b) => a - b)

// Linear interpolation at (n-1)p, also called Hyndman–Fan type 7.
function quantile(xs, p) {
  const index = (xs.length - 1) * p
  const lo = Math.floor(index)
  return xs[lo] + (xs[Math.ceil(index)] - xs[lo]) * (index - lo)
}
const median = xs => quantile(sorted(xs), 0.5)

export function describe(values) {
  assert(values.length > 1 && values.every(Number.isFinite))
  const xs = sorted(values)
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1))
  const p25 = quantile(xs, 0.25)
  const p75 = quantile(xs, 0.75)
  return {
    n: xs.length,
    min: xs[0],
    p25,
    p50: quantile(xs, 0.5),
    p75,
    iqr: p75 - p25,
    p95: quantile(xs, 0.95),
    max: xs.at(-1),
    mean,
    sd,
  }
}

// Exact conditional sign distribution. Twice the midrank keeps ties integral.
// dp[w] counts sign assignments with positive rank sum w/2.
export function signedRank(deltas) {
  const d = deltas.filter(x => x !== 0).sort((a, b) => Math.abs(a) - Math.abs(b))
  const n = d.length
  assert(n <= 52)
  const total = n * (n + 1)
  const dp = Array(total + 1).fill(0)
  dp[0] = 1
  let positive = 0
  for (let i = 0; i < n; ) {
    let j = i + 1
    while (j < n && Math.abs(d[j]) === Math.abs(d[i])) j++
    const rank = i + 1 + j
    for (; i < j; i++) {
      if (d[i] > 0) positive += rank
      for (let w = total; w >= rank; w--) dp[w] += dp[w - rank]
    }
  }
  const tail = Math.min(positive, total - positive)
  const count = dp.slice(0, tail + 1).reduce((a, b) => a + b, 0)
  return { nonzeroPairs: n, wPlus: positive / 2, wMinus: (total - positive) / 2, p: Math.min(1, (2 * count) / 2 ** n) }
}

export const resamples = 2000
export const seed = 0x51a7
function bootstrap(deltas) {
  // Reuse the same paired indices for every metric, independent of report order.
  let state = seed
  const draw = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return deltas[Math.floor((deltas.length * state) / 2 ** 32)]
  }
  const samples = sorted(Array.from({ length: resamples }, () => median(deltas.map(draw))))
  return [quantile(samples, 0.025), quantile(samples, 0.975)]
}

export function paired(rust, python) {
  assert.equal(rust.length, python.length)
  const deltas = python.map((x, i) => x - rust[i])
  return {
    medianRatio: median(rust) === 0 ? null : median(python) / median(rust),
    medianDifference: median(deltas),
    ci95: bootstrap(deltas),
    wilcoxon: signedRank(deltas),
  }
}
