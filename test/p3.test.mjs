import assert from 'node:assert/strict'
import test from 'node:test'
import {analyze,rate} from '../evals/p3/analyze.mjs'
import summary from '../results/p3/summary.json' with {type:'json'}

test('P3 artifacts reproduce frozen plans, randomization and reported aggregates',()=>{
 assert.deepEqual(analyze(),summary)
 assert.throws(()=>rate(1,0))
 assert.throws(()=>rate(10,9))
 assert.ok(Math.abs(rate(0,9).ci95[1]-0.29915)<0.0001)
 assert.equal(rate(9,9).ci95[1],1)
})
test('P3 counts independent defects, retaining blocked and permissive checks',()=>{
 const {runs,metrics,groups,audit,comparisons}=summary.web
 assert.equal(runs,88)
 for(const arm of ['D','V']){
  const key='defect/'+arm+'/directed'
  assert.deepEqual(metrics[key].verified,rate(4,9))
  assert.deepEqual(metrics[key].blocked,rate(2,9))
  assert.equal(metrics['negative/'+arm+'/directed'].falseFail.n,5)
  assert.ok(groups[key].find(x=>x.id==='zero6').falsePass)
  assert.equal(comparisons.joint[arm].p,0.125)
 }
 assert.deepEqual(audit.filter(x=>x.overlap).map(x=>x.id),['pt13'])
})
test('P3 distinguishes fixture outcomes, dispatch mistakes and visual uncertainty',()=>{
 const {windows:w,feedback}=summary
 assert.equal(w.Full.pairs['edit/take'].bad,0)
 assert.equal(w.noGuard.pairs['edit/take'].bad,2)
 assert.equal(w.noStale.pairs['edit/move'].bad,2)
 assert.equal(w.noTargeting.pairs['edit/overlap'].bad,2)
 assert.equal(w.Full.totals.complete,12)
 assert.equal(w.Full.totals.uncertain,10)
 assert.equal(feedback.Full.totals.uncertain,0)
})
