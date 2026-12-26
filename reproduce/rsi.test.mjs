import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {split,experiment} from './rsi.mjs'

const row = (n,split,ground_truth)=>({split,id:n,ground_truth,source:'synthetic',
  facts:{files:{demo:{bytes:n}}}})
const rows=[row(3,'dev','PASS'),row(6,'dev','FAIL'),row(8,'dev','FAIL'),row(10007,'holdout','FAIL'),row(5,'transfer','PASS')]
const logic = n=>({conditions:[{kind:'lte',requirement:'Limit',expected:String(n),source:'/files/demo/bytes'}],probes:[]})
test('duplicate candidates cannot cross partitions',()=>{
  assert.throws(()=>split([...rows,{...rows[0],id:21,split:'holdout'}]),/Duplicate/)
})
test('two revisions and blind self refinement never receive holdout or transfer',async t=>{
  const root=mkdtempSync(join(tmpdir(),'picidae-rsi-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  writeFileSync(join(root,'cases.json'),JSON.stringify(rows))
  writeFileSync(join(root,'R0.json'),JSON.stringify({version:1,intent:'At most five bytes',revision:0,
    parent:null,counterexamples:[],...logic(10)}))
  let calls=0
  const result=await experiment(root,join(root,'output'),async (_,data)=>{
    assert.equal(data.examples.length,calls<2?3:0)
    assert.ok(!JSON.stringify(data).includes('10007'))
    return JSON.stringify(logic([7,5,10,10][calls++]))
  })
  assert.equal(calls,4)
  assert.deepEqual(result.rsi2.dev.map(r=>r.verdict),['PASS','FAIL','FAIL'])
  assert.equal(result.self2.dev[1].verdict,'PASS')
  assert.equal(result.rsi2.transfer[0].verdict,'PASS')
})
