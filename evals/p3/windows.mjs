import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {createRequire} from 'node:module'
import {openNativeWindow} from '../../src/native.ts'
import {sha} from '../../src/source.ts'
import {shuffleArms} from '../compare-p0.mjs'
import {mulberry32} from '../compare-b0.mjs'
import {visualLocator} from '../../src/grounding.ts'
const {PNG}=createRequire(new URL('../../runs/p3/package.json',import.meta.url))('pngjs')
const pilot=process.argv.includes('--pilot'),terra=process.argv.includes('--terra')
const feedback=process.argv.includes('--feedback')
const concurrent=process.argv.includes('--concurrent')
const output='results/p3/'+(terra?'terra':concurrent?'concurrent':feedback?'feedback':'windows')+'.jsonl'
const hashes=JSON.parse(readFileSync('runs/p3/native/hashes.json'))
const fx=spawn(resolve('runs/p3/Fixture.exe'),[],{windowsHide:true,stdio:['pipe','pipe','inherit']})
const lines=createInterface({input:fx.stdout})[Symbol.asyncIterator]()
async function command(text){
 if(text)fx.stdin.write(text+'\n')
 const {done,value}=await lines.next()
 if(done)throw Error('Fixture terminated')
 return JSON.parse(value)
}
function center(png){
 const {width,height,data}=PNG.sync.read(png)
 let x=0,y=0,n=0
 for(let i=0;i<width*height;i++){
   const j=i*4
   if(data[j]<50&&data[j+1]>55&&data[j+1]<125&&data[j+2]>155){
     x+=i%width;y+=Math.floor(i/width);n++
   }
 }
 if(n<300)throw Error('Blue feature missing: '+n)
 return {x:Math.round(x/n),y:Math.round(y/n),status:'visible'}
}
const cells=[
 ['uia','typing','normal'],['canvas','mouse','normal'],['canvas','switch','normal'],['canvas','edit','normal'],
 ['canvas','edit','move'],['canvas','edit','take'],['canvas','edit','overlap']
]
const queue=[]
for(const arm of ['Full','noTiered','noGuard','noStale','noTargeting'])
 for(const [surface,activity,probe] of cells)
  for(const side of ['clean','bug']){
    if(terra&&(surface!=='canvas'||arm!=='Full'||probe!=='normal'))continue
    if(concurrent&&(arm!=='Full'||probe!=='normal'))continue
    if(pilot&&(side==='bug'||(arm!=='Full'&&!({noTiered:surface==='uia',noGuard:probe==='take',noTargeting:probe==='overlap',noStale:probe==='move'}[arm]))))continue
    queue.push({arm,surface,activity,probe,side})
  }
try{
 const handles=await command()
 if(!pilot)writeFileSync(output,'',{flag:'wx'})
 for(const spec of shuffleArms(queue,mulberry32(42))){
   const {arm,surface,activity,probe,side}=spec
   const binary=arm==='noTiered'?'Full':arm
   process.env.PICIDAE_NATIVE_BIN=resolve('runs/p3/native/'+binary+'.exe')
   const binaryHash=sha(readFileSync(process.env.PICIDAE_NATIVE_BIN))
   if(hashes[binary]!==binaryHash)throw Error('Unverified variant')
   const start=await command(['start',activity,surface,side,probe,feedback?'feedback':'plain'].join(' '))
   if(start.top!==(probe==='overlap'?handles.cover:handles.target))throw Error('Unexpected Z order')
   process.env.P3_SURFACE=String(start.top)
   const trace=[]
   let calls=0
   const locate=async input=>{
     calls++
     const point=terra?await visualLocator({model:'codex/gpt-6.1-terra',endpoint:process.env.P3_TERRA_ENDPOINT})(input):center(input.png)
     if(calls===1&&probe==='move')await command('move')
     if(calls===1&&probe==='take')await command('take')
     if(!terra)await wait(260)
     return point
   }
   const session=openNativeWindow({pid:fx.pid,title:'P3 Agent',platform:'win32',trace,locate,routing:arm==='noTiered'?'vision':'tiered'})
   let error=null
   const overlap=[]
   const t=performance.now()
   try{
      for(let i=0;i<(concurrent?5:1);i++){
        const before=concurrent?await command('sample'):null
        await session.perform({op:'click',target:'Save',value:''})
        if(concurrent){
          const after=await command('sample')
          overlap.push({ticks:after.ticks-before.ticks,moves:after.moves-before.moves,swaps:after.swaps-before.swaps,hits:after.hits})
        }
      }
   }catch(e){error=e.message}
   const elapsed=Math.round(performance.now()-t)
   await wait(120)
   const state=await command('stop')
   if(state.top!==start.top)throw Error('Z order changed')
   state.top=state.top===handles.cover?'cover':'target'
   await session.close()
   const row={...spec,binaryHash,locator:terra?'Terra':'blue-centroid',calls,elapsed,error,state,overlap:concurrent?overlap:undefined,
     trace:trace.map(({tier,decision,track,reason,delivery,point})=>({tier,decision,track,reason,delivery,point}))}
   console.log(arm,surface,activity,probe,side,error??'ok',state.result,state.bad,state.other,state.ticks,state.moves,state.swaps,calls,trace.map(x=>x.decision))
   if(!pilot)appendFileSync(output,JSON.stringify(row)+'\n')
 }
}finally{fx.stdin.end()}
