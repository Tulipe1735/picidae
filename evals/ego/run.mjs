import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdirSync,readFileSync,writeFileSync,appendFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import {runWebReplay} from '../../src/replay.ts'
import {connectSpace} from '../../src/ego-bridge.ts'
import cases from '../p0/cases.json' with {type:'json'}
import witnesses from '../../results/p0/witness.json' with {type:'json'}
import history from '../../results/p0/history.json' with {type:'json'}

const [dir,mode='main']=process.argv.slice(2)
if(!dir||!['main','space','controls'].includes(mode))throw Error('node evals/ego/run.mjs NEW_DIR main|space|controls')
mkdirSync(dir)
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const file=dir+'/trials.jsonl'
const selected=cases.filter(c=>witnesses.some(w=>w.id===c.id&&w.eligible))
const write=(path,data)=>writeFileSync(path,JSON.stringify(data)+'\n',{flag:'wx'})
const scripts=['src/ego.ts','src/ego-bridge.ts','src/replay.ts','src/oracle.ts','src/site.ts','evals/ego/run.mjs']
write(dir+'/manifest.json',{mode,node:process.version,os:process.platform,scripts:Object.fromEntries(scripts.map(p=>[p,hash(readFileSync(p))]))})
for(const c of selected){
 const design=JSON.parse(readFileSync('results/p0/'+c.id+'.json'))
 assert.equal(hash(JSON.stringify(design.plans)),history.hashes.find(([f])=>f===c.id+'.json')[1])
 assert.equal(c.parent,design.parent)
 write(dir+'/'+c.id+'.json',{version:1,intent:design.intent,cases:[design.plans.D]})
}
async function probe(){
 const pad=await connectSpace()
 try{
  await pad.call('goto','data:text/html,<textarea autofocus></textarea>')
  await pad.call('click','textarea')
  const read=()=>pad.call('evaluate','({received:document.querySelector("textarea").value,blur:window.loss,hidden:window.hidden,focus:document.hasFocus(),active:document.activeElement.tagName})')
  await pad.call('evaluate',`window.loss=window.hidden=0;window.addEventListener('blur',()=>window.loss++);document.addEventListener('visibilitychange',()=>{if(document.hidden)window.hidden++});void 0`)
  for(const k of 'abc')await pad.call('key',k)
  const initial=await read()
  assert.equal(initial.received,'abc')
  assert.ok(initial.focus)
  await pad.call('evaluate','document.querySelector("textarea").value=""')
  let done=false,sent='',error
  const typing=(async()=>{
   while(!done){
    const key='xyz'[sent.length%3]
    await pad.call('key',key)
    sent+=key
    await wait(65)
   }
  })().catch(e=>{error=e.message})
  return async()=>{
    done=true
    await typing
    try{return {space:pad.space,initial,sent,error,...await read()}}
    finally{await pad.close()}
  }
 }catch(e){await pad.close();throw e}
}
const rounds=mode==='main'?[1,2]:mode==='space'?[3]:[4]
for(const round of rounds){
 const order=round===2?[...selected].reverse():selected
 for(const c of order){
  for(const side of (round===4?['fixed']:['parent','fixed'])){
   const id=round+'-'+c.id+'-'+side
   const out=dir+'/'+id
   const recheck=side==='fixed'?(round===4?process.argv[4]+'/1-'+c.id+'-fixed/report.json':dir+'/'+round+'-'+c.id+'-parent/report.json'):undefined
   const finish=mode==='space'?await probe():null
   const start=performance.now()
   let report,typing
   try{
    report=await runWebReplay({webBackend:'ego',height:800,widths:'1000',dist:'runs/p0/'+c.id+'/'+side,plan:dir+'/'+c.id+'.json',out,witness:c.witness,recheck})
   }finally{typing=await finish?.()}
   const elapsedMs=Math.round(performance.now()-start)
   for(const r of report.results)r.screenshots=r.screenshots.map(f=>({file:f,sha256:hash(readFileSync(out+'/'+f))}))
   const result={round,id:c.id,side,elapsedMs,typing,report}
   appendFileSync(file,JSON.stringify(result)+'\n')
   console.log(id,report.results[0].status,elapsedMs,typing?.sent.length,typing?.blur)
  }
 }
}
