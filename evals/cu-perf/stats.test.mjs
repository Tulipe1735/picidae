import assert from 'node:assert/strict'
import test from 'node:test'
import { describe, paired, signedRank } from './stats.mjs'

test('interpolated percentiles and sample standard deviation', () => {
  assert.deepEqual(describe([3, 2, 1, 4, 5]), {
    n: 5,
    min: 1,
    p25: 2,
    p50: 3,
    p75: 4,
    iqr: 2,
    p95: 4.8,
    max: 5,
    mean: 3,
    sd: Math.sqrt(2.5),
  })
})
test('exact two-sided signed ranks account for zeros, ties and symmetry', () => {
  assert.deepEqual(signedRank([0, 0]), { nonzeroPairs: 0, wPlus: 0, wMinus: 0, p: 1 })
  assert.deepEqual(signedRank([0, -1, 1, 3]), { nonzeroPairs: 3, wPlus: 4.5, wMinus: 1.5, p: 0.75 })
  assert.equal(signedRank([1, -2, 3, -4]).p, 0.875)
  assert.equal(signedRank(Array(15).fill(-3)).p, 2 / 2 ** 15)
})
test('paired resampling preserves the offset and distinguishes the ratio of medians', () => {
  const xs = [1, 2, 3, 4, 7]
  const result = paired(
    xs,
    xs.map(x => x + 2),
  )
  assert.deepEqual(result.ci95, [2, 2])
  assert.equal(result.medianRatio, 5 / 3)
  assert.equal(result.medianDifference, 2)
  assert.equal(paired([0, 0, 2], [2, 3, 4]).medianRatio, null)
  const a = [1, 12, 3, 6, 5]
  assert.deepEqual(paired(xs, a), paired(xs, a))
})
