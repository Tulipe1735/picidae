import assert from 'node:assert/strict'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {sha} from '../../src/source.ts'
import {exactMcNemar} from '../compare-deconfounded.mjs'
import cases from './cases.json' with {type:'json'}
import witness from '../../results/p3/witness.json' with {type:'json'}
import {mulberry32} from '../compare-b0.mjs'
import {shuffleArms} from '../compare-p0.mjs'
const dir='results/p3/'
const read=f=>readFileSync(dir+f,'utf8')
const json=f=>JSON.parse(read(f+'.json'))
const sum=(a,f)=>a.reduce((n,x)=>n+Number(f(x)),0)
const hash=x=>sha(JSON.stringify(x))
const count=(a,f)=>a.filter(f).length
export function rate(k,n){
 assert.ok(Number.isInteger(n)&&Number.isInteger(k)&&k>=0&&k<=n&&n>0)
 const z=1.95996398454,p=k/n,d=1+z*z/n
 const center=(p+z*z/(2*n))/d
 const half=z*Math.sqrt((p*(1-p)+z*z/(4*n))/n)/d
 return {k,n,p,ci95:[Math.max(0,center-half),Math.min(1,center+half)]}
}
function pair(a,b,key){
 assert.deepEqual(a.map(r=>r.id),b.map(r=>r.id))
 const test=exactMcNemar(a,b,x=>x[key])
 return {...test,riskDifference:(test.aOnly-test.bOnly)/a.length}
}
function assess(c,plan,rows,w){
 if(plan.blocked){
   assert.equal(rows.length,0)
   return {id:c.id,blocked:true,reason:plan.blocked}
 }
 assert.equal(rows.length,2)
 const [p,f]=['parent','fixed'].map(s=>rows.find(r=>r.side===s))
 for(const r of [p,f]){
   assert.ok(r&&['PASS','FAIL','BLOCKED','REVIEW'].includes(r.verdict))
   assert.equal(r.load,'typing')
   if(r.verdict!=='BLOCKED'){
     assert.deepEqual(r.checks.map(({status,actual,...check})=>check),plan.cases[0].checks)
     assert.equal(r.verdict,r.checks.some(x=>x.status==='FAIL')?'FAIL':r.checks.every(x=>x.status==='PASS')?'PASS':'REVIEW')
     assert.equal(r.sent,'xyz'.repeat(plan.cases[0].steps.length))
   }
 }
 const matching=rows.every(r=>r.actual.join(' ')===c.clicks)
 const intact=rows.every(r=>r.sent.length>0&&r.sent===r.received&&!r.focusLoss&&!r.blur)
 const strict=!c.negative&&p.verdict==='FAIL'&&f.verdict==='PASS'
 return {id:c.id,parent:p.verdict,fixed:f.verdict,strict,
  verified:strict&&matching&&rows.every(r=>r.observed===w[r.side]),
  falsePass:!c.negative&&p.verdict==='PASS',falseFail:f.verdict==='FAIL'||(!!c.negative&&p.verdict==='FAIL'),
  blocked:rows.some(r=>r.verdict==='BLOCKED'),uncertain:rows.some(r=>r.verdict==='REVIEW'),
  matching,intact,joint:strict&&intact,sent:sum(rows,r=>r.sent.length),received:sum(rows,r=>r.received.length)}
}
const eligible=cases.filter(c=>witness.some(w=>w.id===c.id&&w.eligible))
export function web(){
 assert.deepEqual(witness.map(w=>w.id),cases.map(c=>c.id))
 const groups={},audit=[],versions=new Set(),fingerprints=new Set()
 const rng=mulberry32(42)
 let runs=0
 for(const c of eligible){
   const w=witness.find(x=>x.id===c.id)
   assert.equal(w.fixed,c.expected)
   assert.equal(w.parent===c.expected,!!c.negative)
   const f=json(c.id),cross=json(c.id+'.cross'),pilot=json('pilot/'+c.id)
   assert.equal(f.revision,c.parent)
   assert.equal(f.intent,pilot.intent)
   assert.equal(f.snapshot,pilot.snapshot)
   assert.equal(f.planHash,hash(f.plans))
   assert.equal(cross.planHash,f.planHash)
   versions.add(cross.browser);fingerprints.add(f.fingerprint)
   assert.deepEqual(Object.keys(f.plans).sort(),['D','V'])
   const events=(a,event)=>f.trace.find(r=>r.arm===a&&r.event===event)?.data
   const goals=events('D','goals')
   assert.deepEqual(events('V','goals'),goals)
   assert.deepEqual(events('V','intent'),events('D','intent'))
   assert.ok(f.trace.filter(t=>t.stage==='oracle').every(t=>!t.fields.includes('source')))
   for(const t of f.trace.filter(t=>t.stage==='actor')){
     assert.equal(t.fields.includes('expectedOutcome'),t.arm==='V')
     assert.equal(t.fields.includes('plannedChecks'),t.arm==='V')
   }
   const task=goals.tasks[0]
   audit.push({id:c.id,trigger:task.trigger,outcome:task.outcome,overlap:task.trigger.includes(task.outcome),
     firstSourceEqual:['D','V'].map(a=>f.trace.find(t=>t.arm===a&&t.stage==='actor')?.sourceHash).every((v,i,a)=>v&&v===a[0]),
     check:events('D','intent')[0].checks,pilotBlocked:Object.values(pilot.plans).every(p=>p.blocked)})
   const keys=[]
   for(const [arm,plan] of Object.entries(f.plans)){
     if(!plan.blocked){
       assert.deepEqual(plan.cases[0].checks,events(arm,'intent')[0].checks)
       assert.equal(plan.revision,c.parent)
       for(const route of ['global','directed'])for(const side of ['parent','fixed'])keys.push([arm,route,side])
     }
     for(const route of ['global','directed']){
       const rows=cross.rows.filter(r=>r.arm===arm&&r.route===route)
       const key=[c.negative?'negative':'defect',arm,route].join('/')
       ;(groups[key]??=[]).push(assess(c,plan,rows,w))
       runs+=rows.length
     }
   }
   assert.deepEqual(cross.rows.map(r=>[r.arm,r.route,r.side]),shuffleArms(keys,rng))
 }
 assert.equal(versions.size,1);assert.equal(fingerprints.size,1)
 const metrics={},comparisons={}
 for(const [key,data] of Object.entries(groups)){
   const neg=key.startsWith('negative')
   const projects=data.map(r=>cases.find(c=>c.id===r.id).repo)
   assert.equal(new Set(projects).size,data.length)
   const fields=['falseFail','blocked','uncertain','matching','intact',...neg?[]:['strict','verified','falsePass','joint']]
   metrics[key]=Object.fromEntries(fields.map(field=>[field,rate(count(data,x=>x[field]),data.length)]))
   for(const k of ['sent','received'])metrics[key][k]=sum(data,x=>x[k]||0)
 }
 for(const key of ['strict','joint','intact','falsePass','falseFail']){
   comparisons[key]={}
   for(const arm of ['D','V'])comparisons[key][arm]=pair(groups['defect/'+arm+'/directed'],groups['defect/'+arm+'/global'],key)
   comparisons[key].DvsV=pair(groups['defect/D/directed'],groups['defect/V/directed'],key)
   comparisons[key].interaction=comparisons[key].D.riskDifference-comparisons[key].V.riskDifference
 }
 comparisons.negativeFalseFail=pair(groups['negative/D/directed'],groups['negative/V/directed'],'falseFail')
 const byClass={}
 for(const [category,ids] of Object.entries({leadingZeros:['zero0','zero6'],delete:['del11'],precision:['pt2'],decimal:['pt13','pt17'],division:['dv4','dv5','dv6']})){
   byClass[category]={ids}
   for(const arm of ['D','V']){
     const items=groups['defect/'+arm+'/directed'].filter(x=>ids.includes(x.id))
     assert.equal(items.length,ids.length)
     byClass[category][arm]=rate(count(items,x=>x.strict),items.length)
   }
 }
 return {browser:[...versions][0],runs,audit,metrics,comparisons,byClass,groups}
}

const cells=['typing/normal','mouse/normal','switch/normal','edit/normal','edit/move','edit/take','edit/overlap']
export function native(name){
 const rows=read(name+'.jsonl').trim().split(/\r?\n/).map(JSON.parse)
 const out={},terra=name==='terra'
 const matrix=terra?cells.slice(1,4):cells
 const arms=terra?['Full']:['Full','noTiered','noGuard','noStale','noTargeting']
 assert.equal(rows.length,arms.length*matrix.length*2)
 const keys=arms.flatMap(arm=>matrix.flatMap(cell=>['clean','bug'].map(side=>[arm,cell,side])))
 assert.deepEqual(rows.map(r=>[r.arm,r.activity+'/'+r.probe,r.side]),shuffleArms(keys,mulberry32(42)))
 for(const arm of arms){
   const a=rows.filter(r=>r.arm===arm)
   assert.equal(new Set(a.map(r=>r.binaryHash)).size,1)
   const pairs={}
   for(const cell of matrix){
     const both=a.filter(r=>r.activity+'/'+r.probe===cell)
     assert.equal(both.length,2)
     const [clean,bug]=['clean','bug'].map(side=>both.find(r=>r.side===side))
     assert.ok(clean&&bug)
     for(const r of both){
       assert.equal(r.state.top,r.probe==='overlap'?'cover':'target')
       assert.equal(r.surface,r.activity==='typing'?'uia':'canvas')
       assert.equal(r.locator,terra?'Terra':'blue-centroid')
     }
     const complete=r=>!r.error&&r.state.hits===1&&!r.state.bad&&!r.state.other
     const preserved=({state:s})=>s.ticks>0&&!s.other&&!s.front&&s.moves===s.mouse&&s.sent.every((v,i)=>v===s.received[i])
     pairs[cell]={
       complete:count(both,complete),preserved:count(both,preserved),
       inputLoss:sum(both,r=>sum(r.state.sent,(v)=>v.length)-sum(r.state.received,v=>v.length)),
       bad:count(both,r=>r.state.bad||r.state.other),
       blocked:count(both,r=>r.error),uncertain:count(both,r=>r.trace.at(-1)?.delivery==='uncertain'),
       calls:sum(both,r=>r.calls),stale:count(both,r=>r.trace.some(x=>x.decision==='stale')),
       detected:both.every(complete)&&clean.state.result==='Saved'&&bug.state.result==='Rejected',
       elapsed:both.map(r=>r.elapsed)}
   }
   const totals={}
   for(const field of ['complete','preserved','inputLoss','bad','blocked','uncertain','calls','stale','detected']){
     totals[field]=sum(Object.entries(pairs).filter(([k])=>k!=='edit/take').map(([,p])=>p),p=>p[field])
   }
   out[arm]={pairs,totals}
 }
 return out
}
function concurrent(){
 const rows=read('concurrent.jsonl').trim().split(/\r?\n/).map(JSON.parse)
 assert.equal(rows.length,8)
 return ['typing','mouse','switch','edit'].map(activity=>{
   const pair=rows.filter(r=>r.activity===activity)
   assert.deepEqual(pair.map(r=>r.side).sort(),['bug','clean'])
   const steps=pair.flatMap(r=>r.overlap)
   return {activity,actions:sum(pair,r=>r.state.hits),overlapped:count(steps,s=>s.ticks>0),
     ticks:sum(steps,s=>s.ticks),moves:sum(steps,s=>s.moves),switches:sum(steps,s=>s.swaps),
     complete:count(pair,r=>!r.error&&r.state.hits===5&&r.state.result===(r.side==='clean'?'Saved':'Rejected')),
     preserved:count(pair,r=>r.state.sent.every((s,i)=>r.state.received[i]===s)&&r.state.moves===r.state.mouse&&!r.state.other&&!r.state.front)}
 })
}
export function analyze(){
 return {web:web(),windows:native('windows'),feedback:native('feedback'),terra:existsSync(dir+'terra.jsonl')?native('terra'):{},concurrent:concurrent()}
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
 const result=analyze()
 writeFileSync(dir+'summary.json',JSON.stringify(result,null,2)+'\n')
 for(const group of ['windows','feedback','terra'])console.table(Object.fromEntries(Object.entries(result[group]).map(([arm,r])=>[arm,r.totals])))
}
