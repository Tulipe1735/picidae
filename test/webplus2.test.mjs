import test from 'node:test'
import assert from 'node:assert/strict'
import {audit} from '../evals/webplus2/analyze.mjs'
import summary from '../results/webplus2/summary.json' with {type:'json'}
import {combine} from '../evals/webplus2/combine.mjs'
import combined from '../results/webplus-combined.json' with {type:'json'}

test('second Web extension recomputes from frozen records and stays separate from the first extension',()=>{
  const actual=audit()
  assert.deepEqual(actual,summary)
  assert.equal(actual.P0.n,3)
  assert.equal(actual.P3.n,3)
  assert.equal(actual.P0.totals.global.joint,0)
  assert.equal(actual.P0.totals.directed.joint,2)
  assert.equal(actual.P3.totals.directed.joint,2)
  assert.equal(actual.P0.paired.global.p,0.5)
  assert.equal(actual.P0.paired.locator.p,1)
  assert.deepEqual(actual.P0.rows.find(r=>r.id==='vue-expense').directed.verdicts,['BLOCKED','BLOCKED'])
  assert.deepEqual(actual.P3.rows.find(r=>r.id==='contact').directed.verdicts,['BLOCKED','BLOCKED'])
  assert.equal(actual.withFirstExtension.P0.n,6)
  assert.equal(actual.withFirstExtension.P3.n,6)
  assert.equal(actual.withFirstExtension.P0.paired.global.p,0.25)
})

test('combined secondary counts combine original nine with both extension blocks without hiding scope',()=>{
  const actual=combine()
  assert.deepEqual(actual,combined)
  assert.equal(actual.P0.n,15)
  assert.equal(actual.P3.n,15)
  assert.deepEqual(actual.P0.totals.directed,{strict:11,intact:11,joint:8})
  assert.equal(actual.P0.totals.paired.directed_vs_global.p,0.007813)
  assert.equal(actual.P3.totals.directed.joint,7)
  assert.equal(actual.P3.totals.paired.directed_vs_global.p,0.015625)
  assert.equal(actual.P0.locatorExtensionsOnly.totals.joint,3)
})
