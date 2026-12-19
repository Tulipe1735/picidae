import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import cases from '../p0/cases.json' with {type:'json'}
import witnesses from '../../results/p0/witness.json' with {type:'json'}
import history from '../../results/p0/history.json' with {type:'json'}

const root=new URL('../../results/ego/',import.meta.url)
const load=name=>readFileSync(new URL(name,root),'utf8')
const digest=data=>createHash('sha256').update(data).digest('hex')
const sides=['parent','fixed']
const selected=cases.filter(c=>witnesses.some(w=>w.id===c.id&&w.eligible))
export function trials(){
 return ['main','space','controls'].flatMap(name=>load(name+'.jsonl').trim().split('\n').map(line=>JSON.parse(line)))
}
export function audit(rows=trials()){
 const seen=new Set(), versions=new Set(),spaces=new Set()
 const summary={versions:[],projects:selected.length,rows:rows.length,closed:0,blocked:0,comparisons:0,sameVerdict:0,sameClicks:0,sameWitness:0,identical:0,stable:0,baseline:[],rounds:[],unchanged:0,spuriousRecovery:0,parallel:{runs:0,intact:0,blur:0,hidden:0,sent:0,received:0,joint:0}}
 const signature=r=>JSON.stringify([r.status,r.monitor?.actual,r.monitor?.observed])
 for(const round of [1,2,3,4]){
  const result={round,strict:[],confirmed:[],recovered:[],lost:[],gained:[]}
  for(const c of selected){
   const w=witnesses.find(x=>x.id===c.id)
   const f=JSON.parse(readFileSync(new URL('../p0/'+c.id+'.json',root)))
   assert.equal(digest(JSON.stringify(f.plans)),history.hashes.find(([file])=>file===c.id+'.json')[1])
   const planHash=digest(JSON.stringify({version:1,intent:f.intent,cases:[f.plans.D]})+'\n')
   const base=sides.map(side=>history.rows.find(r=>r.id===c.id&&r.arm==='D'&&r.side===side))
   const historical=base[0].verdict==='FAIL'&&base[1].verdict==='PASS'
   if(round===1&&historical)summary.baseline.push(c.id)
   let intact=true
   const pair=(round===4?['fixed']:sides).map(side=>{
    const data=rows.filter(x=>x.round===round&&x.id===c.id&&x.side===side)
    assert.equal(data.length,1,c.id+' '+side+' round '+round)
    const {report,typing}=data[0]
    seen.add(data[0])
    assert.equal(report.webBackend,'ego')
    assert.equal(report.planHash,planHash)
    assert.deepEqual(report.widths,[1000])
    assert.equal(report.height,800)
    const row=report.results[0], m=row.monitor
    assert.equal(report.results.length,1)
    assert.equal(report.verified,row.status==='PASS')
    if(row.status==='BLOCKED')summary.blocked++
    else{
     assert.equal(row.status,row.checks[0].status)
     assert.deepEqual(row.actions,f.plans.D.steps.map(({op,target})=>({op,target})))
     assert.equal(row.screenshots.length,row.actions.length+1)
     assert.ok(row.screenshots.every(s=>/^[0-9a-f]{64}$/.test(s.sha256)))
     const {status,actual,...check}=row.checks[0]
     assert.deepEqual(check,f.plans.D.checks[0])
    }
    versions.add([report.browser,m?.chromium,m?.headless].join('/'))
    if(m?.closed)summary.closed++
    if(m){
     assert.ok(!spaces.has(m.space))
     spaces.add(m.space)
    }
    const ref=base[sides.indexOf(side)]
    if(round===1){
     summary.comparisons++
     if(ref.verdict===row.status)summary.sameVerdict++
     if(JSON.stringify(ref.actual)===JSON.stringify(m?.actual))summary.sameClicks++
     if(ref.observed===m?.observed)summary.sameWitness++
     if(signature(row)===JSON.stringify([ref.verdict,ref.actual,ref.observed]))summary.identical++
    }
    if(round===2){
     const original=rows.find(x=>x.round===1&&x.id===c.id&&x.side===side).report.results[0]
     if(signature(original)===signature(row)&&row.status!=='BLOCKED')summary.stable++
    }
    if(round===3){
     const p=summary.parallel
     assert.equal(typing.initial.received,'abc')
     assert.notEqual(typing.space,m?.space)
     p.runs++
     p.sent+=typing.sent.length
     p.received+=typing.received.length
     p.hidden+=typing.hidden
     p.blur+=typing.blur
     if(!typing.error&&typing.sent.length>0&&typing.sent===typing.received&&typing.blur===0&&typing.hidden===0&&typing.focus&&typing.active==='TEXTAREA')p.intact++
     else intact=false
    }
    if(side==='fixed'){
     const prior=rows.find(x=>x.round===(round===4?1:round)&&x.id===c.id&&x.side===(round===4?'fixed':'parent')).report.results[0]
     assert.equal(row.previous,prior.status)
     const recovered=row.previous==='FAIL'&&row.status==='PASS'
     assert.deepEqual(report.recovered,recovered?['1-1000']:[])
     if(recovered)result.recovered.push(c.id)
     if(round===4){
      if(signature(prior)===signature(row))summary.unchanged++
      if(recovered)summary.spuriousRecovery++
     }
    }
    return row
   })
   if(round===4)continue
   const strict=pair[0].status==='FAIL'&&pair[1].status==='PASS'
   if(strict)result.strict.push(c.id)
   if(historical&&!strict)result.lost.push(c.id)
   if(!historical&&strict)result.gained.push(c.id)
   if(strict&&pair.every((r,i)=>r.monitor.observed===w[sides[i]]&&JSON.stringify(r.monitor.actual)===JSON.stringify(c.clicks.split(' ')))){
    result.confirmed.push(c.id)
    if(round===3&&intact)summary.parallel.joint++
   }
  }
  if(round!==4)summary.rounds.push(result)
 }
 assert.equal(seen.size,rows.length)
 summary.versions=[...versions]
 return summary
}
export function fixtureAudit(){
 const {reports,incompatible}=JSON.parse(load('fixtures.json'))
 const expected=['PASS','PASS','PASS','PASS','FAIL','FAIL','PASS','PASS','PASS','PASS','BLOCKED','BLOCKED']
 assert.equal(reports.length,2)
 for(const [index,r] of reports.entries()){
  assert.equal(r.webBackend,'ego')
  assert.deepEqual(r.results.map(x=>x.status),expected.map(s=>index&&s==='FAIL'?'PASS':s))
  assert.ok(r.results.every(x=>x.monitor.closed))
  assert.deepEqual(r.recovered,index?['3-1000','3-390']:[])
  for(const x of r.results.slice(4,6)){
    assert.deepEqual(x.checks.map(c=>c.status),['PASS',index?'PASS':'FAIL'])
    assert.deepEqual(x.requests.filter(s=>typeof s==='string'),index?[]:['POST /silent'])
  }
 }
 assert.equal(new Set(incompatible).size,8)
 return {expected:24,rejected:incompatible.length}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)console.log(JSON.stringify({...audit(),fixtures:fixtureAudit()},null,2))
