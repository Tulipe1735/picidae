import {test} from 'node:test'
import assert from 'node:assert/strict'
import {audit,score} from '../evals/p0/analyze.mjs'
import cases from '../evals/p0/cases.json' with {type:'json'}
import witnesses from '../results/p0/witness.json' with {type:'json'}
import summary from '../results/p0/summary.json' with {type:'json'}

test('all published cross cells and paired effects recompute from frozen plans and observations',()=>{
  assert.deepEqual(audit(),summary)
})

const c=cases.find(c=>c.id==='dec2')
const witness=witnesses.find(w=>w.id===c.id)
function runs(){
  return ['fixed','parent'].map(side=>({
    side, errors:[],verdict:side==='fixed'?'PASS':'FAIL',observed:witness[side],
    actual:c.clicks.split(' '),sent:'xyz',received:'xyz',focusLoss:0,blur:0
  }))
}

test('P0 foreground integrity requires exact input on both sides and retained focus',()=>{
  assert.equal(score(c,{},runs(),true).joint,true)
  for(const patch of [{received:'xzy'},{focusLoss:1},{blur:1},{sent:'',received:''}]){
    const pair=runs()
    Object.assign(pair[1],patch)
    const result=score(c,{},pair,true)
    assert.equal(result.hit,true)
    assert.equal(result.joint,false)
  }
})

test('P0 refuses incomplete pairs, keeps abstentions and audits wrong clicks',()=>{
  const [fixed,parent]=runs()
  assert.throws(()=>score(c,{},[fixed],true))
  assert.throws(()=>score(c,{},[fixed,fixed],true))
  assert.equal(score(c,{blocked:'missing'},[],true).status,'refused')
  assert.equal(score(c,{},[fixed,{...parent,actual:[]}],true).confirmed,false)
  assert.equal(score(c,{},[fixed,{...parent,verdict:'BLOCKED'}],true).hit,false)
})

test('P0 published historical comparisons cover every witness-eligible project',()=>{
  const report=audit(true)
  assert.equal(report.selected.length,witnesses.filter(w=>w.eligible).length)
  for(const s of Object.values(report.summary)){
    assert.equal(s.n,report.selected.length)
    assert.ok(s.detected>=s.confirmed)
    assert.equal('joint' in s,false)
  }
})
