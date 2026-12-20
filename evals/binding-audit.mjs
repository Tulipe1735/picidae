import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha } from '../src/source.ts'

const [original,five,six] = process.argv.slice(2)
const ids = ['calc-decimal','calc-percent','calc-leading','calc-repeat']
const digest = x => sha(JSON.stringify(x))
const results = ids.map(id=>{
  const raw = readFileSync(join(original,id+'.frozen.json'))
  const source = JSON.parse(raw)
  const rows = [five,six].map((dir,index)=>{
    const frozen = readFileSync(join(dir,id+'.frozen.json'))
    const plan = JSON.parse(frozen)
    const replay = JSON.parse(readFileSync(join(dir,id+'.browser.json')))
    assert.equal(replay.frozenFileSha256,sha(frozen))
    assert.equal(plan.ablation.original,sha(raw))
    assert.equal(plan.ablation.bindingFiles,5+index)
    assert.deepEqual(plan.split,source.split)
    assert.deepEqual(plan.retrieval.top,source.retrieval.top)
    assert.deepEqual(plan.shared.isolatedOracle.value,source.shared.isolatedOracle.value)
    if(!index)assert.equal(plan.retrieval.sourceHash,source.retrieval.sourceHash)
    const panel = plan.retrieval.source.filter(line=>line.startsWith('src/component/ButtonPanel.js:'))
    const b4 = plan.arms.B4
    const pair = replay.arms.B4
    if(b4.plan){
      assert.deepEqual(b4.plan.cases[0].checks,source.shared.isolatedOracle.value)
      for(const side of ['parent','fixed'])assert.equal(pair[side].planSha256,digest(b4.plan))
    }
    return {files:5+index,sourceHash:plan.retrieval.sourceHash,panelLines:panel.length,error:b4.error,
      steps:b4.plan?.cases[0].steps,parent:pair?.parent.status,fixed:pair?.fixed.status}
  })
  return {id,original:sha(raw),splitHash:digest(source.split),top:source.retrieval.top,checks:source.shared.isolatedOracle.value,rows}
})
console.log(JSON.stringify(results,null,2))
