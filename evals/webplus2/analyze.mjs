import assert from 'node:assert/strict'
import {frozenSource} from '../webplus/frozen-source.mjs'
import {readFileSync,writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {sha} from '../../src/source.ts'
import {exactMcNemar} from '../compare-deconfounded.mjs'

const load=file=>JSON.parse(readFileSync('results/'+file+'.json'))
const hash=x=>sha(JSON.stringify(x))
const cases=JSON.parse(readFileSync(new URL('./cases.json',import.meta.url)))
const witnesses=load('webplus2/witness')

export function score(c,w,plan,pair){
  if(plan.blocked){
    assert.equal(pair.length,0)
    return {blocked:true,strict:false,intact:false,joint:false,verified:false}
  }
  assert.equal(pair.length,2)
  const [parent,fixed]=['parent','fixed'].map(s=>pair.find(r=>r.side===s))
  for(const r of [parent,fixed]){
    assert.ok(r&&r.load==='typing'&&r.geometry)
    assert.ok(['PASS','FAIL','BLOCKED','REVIEW'].includes(r.verdict))
    if(r.verdict==='BLOCKED')continue
    assert.deepEqual(r.errors,[])
    const checks=r.checks??[r.check]
    assert.equal(checks.length,plan.checks.length)
    for(const [i,check] of checks.entries()){
      for(const key of ['kind','target','expected'])assert.equal(check[key],plan.checks[i][key])
    }
    assert.equal(r.verdict,checks.some(x=>x.status==='FAIL')?'FAIL':checks.every(x=>x.status==='PASS')?'PASS':'REVIEW')
  }
  const strict=parent.verdict==='FAIL'&&fixed.verdict==='PASS'
  const clicks=Array.isArray(c.clicks)?c.clicks:c.clicks.split(' ')
  const verified=pair.every(r=>hash(r.actual)===hash(clicks)&&hash(r.observed)===hash(w[r.side]))
  const intact=pair.every(r=>r.focusLoss===0&&r.blur===0&&r.sent&&r.sent==='xyz'.repeat(plan.steps.length)&&r.received===r.sent)
  return {verdicts:[parent.verdict,fixed.verdict],strict,intact,joint:strict&&intact,verified}
}

function report(arm){
  const routes=['global','directed','locator']
  const rows=cases.map(c=>{
    const w=witnesses.find(w=>w.id===c.id)
    assert.ok(w.eligible)
    const matches=value=>Array.isArray(value)?value.includes(c.expected):value===c.expected
    assert.ok(matches(w.fixed)&&!matches(w.parent)&&!w.parentErrors&&!w.fixedErrors)
    const frozen=load('webplus2/'+c.id)
    const cross=load('webplus2/'+c.id+'.cross')
    const inputs=['evals/webplus2/generate.mjs','evals/webplus2/cases.json','evals/webplus2/protocol.md']
    assert.equal(frozen.fingerprint,hash([...frozenSource,...inputs.map(f=>sha(readFileSync(f)))]))
    assert.equal(frozen.intent,c.intent)
    assert.equal(cross.browser,'143.0.7499.40')
    assert.equal(frozen.planHash,hash(frozen.plans))
    assert.equal(cross.planHash,frozen.planHash)
    assert.equal(frozen.revision??frozen.parent,c.parent)
    assert.equal(cross.rows.length,['P0','P3'].filter(k=>!frozen.plans[k].blocked).length*2*routes.length)
    const raw=frozen.plans[arm]
    const plan=raw.cases?.[0]??raw
    const row={id:c.id}
    for(const route of routes){
      const pair=cross.rows.filter(r=>r.arm===arm&&r.route===route)
      row[route]=score(c,w,plan,pair)
    }
    return row
  })
  const totals={}
  for(const route of routes){
    const count=k=>rows.filter(r=>r[route][k]).length
    totals[route]={strict:count('strict'),intact:count('intact'),joint:count('joint'),confirmed:rows.filter(r=>r[route].strict&&r[route].verified).length}
  }
  const joint=route=>rows.map(r=>r[route].joint)
  const paired={}
  for(const route of routes.filter(x=>x!=='directed'))paired[route]=exactMcNemar(joint('directed'),joint(route),x=>x)
  return {n:rows.length,totals,paired,rows}
}

function combine(first,second,arm){
  const a=first[arm].rows,b=second[arm].rows
  const rows=[...a,...b]
  const routes=['global','directed','locator']
  const totals={}
  for(const route of routes){
    const count=k=>rows.filter(r=>r[route][k]).length
    totals[route]={strict:count('strict'),intact:count('intact'),joint:count('joint'),confirmed:rows.filter(r=>r[route].strict&&r[route].verified).length}
  }
  const joint=route=>rows.map(r=>r[route].joint)
  const paired={}
  for(const route of routes.filter(x=>x!=='directed'))paired[route]=exactMcNemar(joint('directed'),joint(route),x=>x)
  return {n:rows.length,totals,paired}
}

export function audit(){
  const first=load('webplus/summary')
  const result={P0:report('P0'),P3:report('P3')}
  result.withFirstExtension={P0:combine(first,result,'P0'),P3:combine(first,result,'P3')}
  return result
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const result=audit()
  const out=JSON.stringify(result,null,2)+'\n'
  if(process.argv.includes('--write'))writeFileSync('results/webplus2/summary.json',out)
  else process.stdout.write(out)
}
