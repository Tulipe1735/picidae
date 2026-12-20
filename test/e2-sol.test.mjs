import test from 'node:test'
import assert from 'node:assert/strict'
import history from '../results/e2-sol/history.json' with {type:'json'}
import plans from '../results/e2-sol/plans.json' with {type:'json'}
import copy from '../results/e2-sol/copy.json' with {type:'json'}
import suite from '../evals/real-historical-bugs.json' with {type:'json'}

test('E2 reports every eligible pair, including plans that could not be generated',()=>{
  const ids=suite.filter(c=>c.id!=='beauty-lines').map(c=>c.id).sort()
  assert.deepEqual(history.perCase.map(c=>c.id).sort(),ids)
  assert.deepEqual(plans.map(c=>c.id).sort(),ids)
  for(const key of ['B1','B2','B3','B4','B5']){
    const counts = Object.fromEntries(Object.keys(history.counts[key]).map(k=>[k,0]))
    for(const c of history.perCase){
      const row=c.arms[key]
      counts[row.cat]++
      if(row.cat==='discriminating')assert.deepEqual([row.parent,row.fixed],['FAIL','PASS'])
    }
    assert.deepEqual(counts,history.counts[key])
    assert.equal(history.metrics[key].totalReplays,2*(ids.length-counts.refusal-counts.invalid))
  }
  for(const c of plans){
    assert.deepEqual(c.plans.B4,c.plans.B5)
    if(c.plans.B4)assert.deepEqual(c.plans.B3.checks,c.plans.B4.checks)
  }
})

test('matched copy experiment retains blocked tasks and checks semantic reversals',()=>{
  assert.equal(copy.records.length,6)
  assert.deepEqual(copy.records.filter(c=>c.blocked).map(c=>c.id.slice(0,4)),['RN11'])
  for(const c of copy.records.filter(c=>!c.blocked)){
    for(const engine of ['playwright','picidae']){
      for(const v of ['clean','copy','reversal']){
        const row=c.versions[v][engine]
        assert.equal(row.status,v==='reversal'?'FAIL':'PASS')
        assert.equal(row.checks.find(x=>x.kind==='meaning').status,row.status)
        assert.ok(row.checks.filter(x=>x.kind!=='meaning').every(x=>x.status==='PASS'))
      }
    }
  }
})
