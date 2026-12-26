import assert from 'node:assert/strict'
import {frozenSource} from './frozen-source.mjs'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {sha} from '../../src/source.ts'
import {exactMcNemar} from '../compare-deconfounded.mjs'
import cases from './cases.json' with {type:'json'}
import original from '../p0/cases.json' with {type:'json'}
import witnesses from '../../results/webplus/witness.json' with {type:'json'}
import prior from '../../results/p0/witness.json' with {type:'json'}

const load=file=>JSON.parse(readFileSync('results/'+file+'.json'))
const hash=x=>sha(JSON.stringify(x))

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

function report(control,arm,newer=false){
  const projects=control?original.filter(c=>prior.some(w=>w.id===c.id&&w.eligible)):cases
  const routes=control?['directed','locator']:['global','directed','locator']
  assert.equal(new Set(projects.map(c=>c.repo)).size,projects.length)
  const rows=projects.map(c=>{
    const w=(control?prior:witnesses).find(w=>w.id===c.id)
    assert.ok(w.eligible)
    if(!control){
      const matches=value=>Array.isArray(value)?value.includes(c.expected):value===c.expected
      assert.ok(matches(w.fixed)&&!matches(w.parent)&&!w.parentErrors&&!w.fixedErrors)
    }
    const frozen=load((control?'p0/':'webplus/')+c.id)
    const cross=load('webplus/'+(newer?'chrome157/':'')+(control?'control-':'')+c.id+'.cross')
    if(!control){
      const inputs=['evals/webplus/generate.mjs','evals/webplus/cases.json','evals/webplus/protocol.md']
      assert.equal(frozen.fingerprint,hash([...frozenSource,...inputs.map(f=>sha(readFileSync(f)))]))
      assert.equal(frozen.intent,c.intent)
    }
    assert.equal(cross.browser,newer?'157.0.8103.78':'143.0.7499.40')
    assert.equal(frozen.planHash,hash(frozen.plans))
    assert.equal(cross.planHash,frozen.planHash)
    assert.equal(frozen.revision??frozen.parent,c.parent)
    const arms=control?['D']:['P0','P3']
    assert.equal(cross.rows.length,arms.filter(k=>!frozen.plans[k].blocked).length*2*routes.length)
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

export function audit(){
  const repos=new Set(original.map(c=>c.repo.toLowerCase()))
  assert.ok(cases.every(c=>!repos.has(c.repo.toLowerCase())))
  const build=newer=>({P0:report(false,'P0',newer),P3:report(false,'P3',newer),originalP0:report(true,'D',newer)})
  return {...build(false),chrome157:build(true)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)console.log(JSON.stringify(audit(),null,2))
