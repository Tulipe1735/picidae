import test from 'node:test'
import assert from 'node:assert/strict'
import {audit,score} from '../evals/webplus/analyze.mjs'
import summary from '../results/webplus/summary.json' with {type:'json'}

test('both extensions and the visible Playwright control recompute from the frozen records',()=>{
  const actual=audit()
  assert.deepEqual(actual,summary)
  assert.equal(actual.originalP0.n,9)
  assert.equal(actual.P0.n,3)
  assert.equal(actual.P3.rows.find(r=>r.id==='cart').directed.blocked,true)
  assert.deepEqual(actual.P0.rows.map(r=>r.id),actual.P3.rows.map(r=>r.id))
})

test('a missing probe, blur or wrong click cannot masquerade as verified interference-free detection',()=>{
  const c={clicks:['Create task']}
  const w={parent:'',fixed:'Empty'}
  const plan={steps:[{}],checks:[{}]}
  const rows=['parent','fixed'].map((side,i)=>{
    const verdict=i?'PASS':'FAIL'
    return {side,load:'typing',geometry:[0,0,900,640],verdict,errors:[],check:{status:verdict},
      sent:'xyz',received:'xyz',focusLoss:0,blur:0,observed:w[side],actual:c.clicks}
  })
  const result=patch=>score(c,w,plan,[rows[0],{...rows[1],...patch}])
  assert.equal(result({}).joint,true)
  for(const patch of [{blur:1},{focusLoss:1},{received:'xy'},{sent:'x',received:'x'}]){
    assert.equal(result(patch).strict,true)
    assert.equal(result(patch).joint,false)
  }
  assert.equal(result({actual:['Delete']}).verified,false)
  assert.equal(score(c,w,{blocked:'no binding'},[]).joint,false)
  assert.throws(()=>score(c,w,plan,[rows[0],rows[0]]))
})
