import {readFileSync, writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {pathToFileURL} from 'node:url'
import {sha} from '../../src/source.ts'
import {exactMcNemar} from '../compare-deconfounded.mjs'
import cases from './cases.json' with {type:'json'}
import witnesses from '../../results/p0/witness.json' with {type:'json'}

const dir='results/p0/'
const load=name=>JSON.parse(readFileSync(dir+name+'.json','utf8'))
const arms=['D','V','P','B1']
const structured=arms.slice(0,3)
const routes=['global','directed','semantic']
const loads=['idle','typing']
const sides=['parent','fixed']
const key=(...fields)=>fields.join('/')
const sum=(xs,f)=>xs.reduce((s,x)=>s+Number(f(x)),0)
const hash=x=>sha(JSON.stringify(x))

export function score(c,plan,rows,typing){
  if(plan.blocked){
    assert.equal(rows.length,0)
    return {status:'refused',hit:false,joint:false}
  }
  assert.equal(rows.length,2,c.id)
  const [p,f]=sides.map(side=>rows.find(r=>r.side===side))
  for(const r of [p,f]){
    assert.ok(r && ['PASS','FAIL','BLOCKED'].includes(r.verdict))
    if(r.errors.length)assert.equal(r.verdict,'BLOCKED')
    if(r.check)assert.equal(r.verdict,r.errors.length?'BLOCKED':r.check.status)
  }
  const status=f.verdict!=='PASS'?'brokenFixed':p.verdict==='PASS'?'falsePass':p.verdict==='FAIL'?'detected':'unresolved'
  const matching=rows.every(r=>JSON.stringify(r.actual)===JSON.stringify(c.clicks.split(' ')))
  const witness=witnesses.find(w=>w.id===c.id)
  const verified=matching && rows.every(r=>r.observed===witness[r.side])
  const hit=status==='detected'
  const intact=rows.every(r=>r.focusLoss===0 && r.blur===0 && r.received===r.sent && (!typing || r.sent.length>0))
  return {status,hit,matching,verified,joint:hit&&intact,confirmed:hit&&verified}
}

function describe(data){
  const n=data.length
  const counts=Object.fromEntries(['detected','falsePass','brokenFixed','refused','unresolved'].map(k=>[k,sum(data,r=>r.status===k)]))
  assert.equal(Object.values(counts).reduce((x,y)=>x+y),n)
  const result={n,...counts,confirmed:sum(data,r=>!!r.confirmed)}
  if('joint' in data[0])result.joint=sum(data,r=>r.joint)
  return result
}
function paired(a,b,metric){
  assert.deepEqual(a.map(r=>r.id),b.map(r=>r.id))
  const t=exactMcNemar(a,b,r=>r[metric])
  return {...t,delta:(t.aOnly-t.bOnly)/a.length}
}

export function audit(historyOnly=false){
 const h=load('history')
 const selected=cases.filter(c=>witnesses.find(w=>w.id===c.id)?.eligible)
 assert.equal(new Set(cases.map(c=>c.repo)).size,cases.length)
 assert.deepEqual(witnesses.map(w=>w.id),cases.map(c=>c.id))
 assert.equal(h.hashes.length,selected.length)
 const groups={},trials={},versions=new Set(),designs=new Set()
 let historyRows=0,crossRows=0
 for(const c of selected){
   const w=witnesses.find(w=>w.id===c.id)
   assert.equal(w.fixed,c.expected)
   assert.notEqual(w.parent,w.fixed)
   const frozen=load(c.id)
   designs.add(frozen.fingerprint)
   assert.equal(frozen.parent,c.parent)
   assert.equal(frozen.id,c.id)
   assert.equal(frozen.planHash,hash(frozen.plans))
   assert.deepEqual(Object.keys(frozen.plans),arms)
   assert.ok(h.hashes.some(([name,digest])=>name===c.id+'.json'&&digest===frozen.planHash))
   for(const arm of arms){
     const rows=h.rows.filter(r=>r.id===c.id&&r.arm===arm)
     historyRows+=rows.length
     const {joint,...metrics}=score(c,frozen.plans[arm],rows,false)
     const group=key('history',arm)
     groups[group]??=[]
     groups[group].push({id:c.id,...metrics})
   }
   if(historyOnly)continue
   const cross=load(c.id+'.cross')
   versions.add(cross.browser)
   assert.equal(cross.planHash,frozen.planHash)
   let consumed=0
   for(const arm of structured)for(const route of routes)for(const load of loads){
     const rows=cross.rows.filter(r=>r.arm===arm&&r.route===route&&r.load===load)
     for(const r of rows){
       assert.equal(r.geometry.length,4)
       assert.ok(r.geometry.every(Number.isFinite))
       if(r.check){
         const {actual,status,...test}=r.check
         assert.deepEqual(test,frozen.plans[arm].checks[0])
       }
       assert.ok(Number.isInteger(r.focusLoss)&&Number.isInteger(r.blur))
       assert.equal(r.sent,load==='typing'?'xyz'.repeat(r.sent.length/3):'')
       if(r.verdict!=='BLOCKED')assert.equal(r.sent.length,load==='typing'?3*frozen.plans[arm].steps.length:0)
     }
     consumed+=rows.length
     const group=key(arm,route,load)
     groups[group]??=[]
     groups[group].push({id:c.id,...score(c,frozen.plans[arm],rows,load==='typing')})
     trials[group]??=[]
     trials[group].push(...rows)
   }
   assert.equal(consumed,cross.rows.length)
   crossRows+=consumed
 }
 assert.equal(designs.size,1)
 assert.equal(historyRows,h.rows.length)
 if(!historyOnly)assert.equal(versions.size,1)
 const summary={},comparisons={}
 for(const [name,data] of Object.entries(groups)){
   const s=summary[name]=describe(data)
   const runs=trials[name]
   if(runs)Object.assign(s,{runs:runs.length,focusAffected:sum(runs,r=>r.focusLoss>0||r.blur>0),sent:sum(runs,r=>r.sent.length),received:sum(runs,r=>r.received.length)})
 }
 for(const b of arms.slice(1))comparisons['history D vs '+b]=paired(groups['history/D'],groups['history/'+b],'hit')
 if(!historyOnly)for(const load of loads){
   for(const metric of ['hit','joint']){
     const effect=(arm)=>paired(groups[key(arm,'directed',load)],groups[key(arm,'global',load)],metric)
     comparisons[key(load,metric)]={D:effect('D'),V:effect('V'),P:effect('P'),interaction:effect('D').delta-effect('V').delta}
   }
 }
 return {selected:selected.map(c=>c.id),historyBrowser:h.browser,desktopBrowser:[...versions][0],historyRows,crossRows,summary,comparisons,groups}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const partial=process.argv.includes('--history-only')
 const report=audit(partial)
 console.table(report.summary)
 if(!partial)writeFileSync(dir+'summary.json',JSON.stringify(report,null,2)+'\n')
}
