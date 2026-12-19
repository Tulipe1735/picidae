import {readFileSync,writeFileSync,readdirSync,existsSync,createReadStream} from 'node:fs'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'

import {sha} from '../../src/source.ts'

import cases from './cases.json' with {type:'json'}
import witnesses from '../../results/p3/witness.json' with {type:'json'}

const req=createRequire(new URL('../../runs/p0/package.json',import.meta.url))
const {getLlama,LlamaCompletion}=await import(pathToFileURL(req.resolve('node-llama-cpp')))
const llama=await getLlama({gpu:'vulkan',build:'never'})
const weights='runs/p0/model.gguf'
const digest=createHash('sha256')
for await(const part of createReadStream(weights))digest.update(part)
const modelHash=digest.digest('hex')
if(modelHash!=='7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5')throw Error('Wrong weights')
const model=await llama.loadModel({modelPath:weights})
const ctx=await model.createContext({contextSize:10240})
const seq=ctx.getSequence()
const completion=new LlamaCompletion({contextSequence:seq})

import {generate} from '../../src/agent.ts'
import {repository} from '../../src/source.ts'
import intents from './intents.json' with {type:'json'}
import {mulberry32} from '../compare-b0.mjs'
import {shuffleArms} from '../compare-p0.mjs'
const rng=mulberry32(42)
const hash=x=>sha(JSON.stringify(x))
const fingerprint=hash(['src/source.ts','src/agent.ts','src/model.ts','evals/p3/generate.mjs','evals/p3/intents.json','evals/p3/cases.json'].map(p=>sha(readFileSync(p,'utf8').trimEnd().replaceAll('\r\n','\n'))))
try{
for(const c of cases){
 if(!witnesses.find(w=>w.id===c.id)?.eligible)continue
 const order=shuffleArms(['D','V'],rng)
 const intent=c.negative?intents.negative:intents[c.id]
 const file='results/p3/'+(process.argv.includes('--pilot')?'pilot/':'')+c.id+'.json'
 const base=repository('runs/p3/sites/'+c.id+'/parent',{subdir:c.dir})
 if(!intent||base.revision!==c.parent)throw Error('Invalid snapshot '+c.id)
 const repo={...base,bindings(f){
   const rows=base.bindings(f)
   if(!f.endsWith('.html'))return rows
   const relative=c.dir?f.slice(c.dir.length+1):f
   const path='/'+relative.replace(/index\.html$/,'')
   return [{file:f,line:1,text:'// static path: '+path},...rows]
 }}
 if(existsSync(file)){
   const old=JSON.parse(readFileSync(file))
   if(old.fingerprint!==fingerprint||old.snapshot!==base.snapshot||old.planHash!==hash(old.plans))throw Error('Stale results')
   continue
 }
 const block={id:c.id,revision:base.revision,snapshot:base.snapshot,modelHash,fingerprint,intent,order,trace:[],plans:{}}
 const cache=new Map()
 for(const arm of order){
   let goals,tests
   const record=(event,data)=>{
     if(event==='goals')goals=data
     if(event==='intent')tests=data
     block.trace.push({arm,event,data:structuredClone(data)})
   }
   const call=async(system,raw,format)=>{
     const stage=raw.intent?'split':raw.outcome?'oracle':raw.source?'actor':'fallback'
     const shared=stage==='split'||stage==='oracle'
     const data={...raw}
     if(arm==='V'&&stage==='actor'){
       const i=tests.findIndex(t=>t.scenario===raw.scenario)
       data.expectedOutcome=goals.tasks[i].outcome
       data.plannedChecks=tests[i].checks
     }
     // The pilot repeatedly returned an empty tasks array. Demonstrate JSON
     // serialization on an unrelated domain. Never supply task-specific answers.
     if(!process.argv.includes('--pilot')){
       if(stage==='split')system+='\n格式示例：输入「在图书馆点借阅，希望看到“借阅成功”。」输出 {"tasks":[{"trigger":"在图书馆点借阅","outcome":"希望看到“借阅成功”。"}],"keywords":["library","借阅"],"blocked":""}。请从当前 intent 逐字抽取，保留原文标点，明确的单个任务必须有一个 tasks 元素。'
       if(stage==='oracle')system+='\n格式示例：若预期为「希望看到“借阅成功”。」，输出 {"network":{"policy":"unspecified","quote":""},"checks":[{"kind":"appears","target":"","expected":"借阅成功"}],"blocked":""}。只处理当前 outcome。'
       if(stage==='actor')system+='\nExample format only: {"path":"/","steps":[{"op":"click","target":"Borrow","value":""}],"blocked":""}. Return one step for each requested click including repetitions. Use the present scenario and source only.'
     }
     const key=hash([system,data,format])
     if(shared&&cache.has(key))return cache.get(key)
     if(shared&&arm!==order[0])throw Error('Unpaired shared stage')
     const prompt='<|im_start|>system\n'+system+' Return only JSON matching '+JSON.stringify(format)+'<|im_end|>\n<|im_start|>user\n'+JSON.stringify(data).replaceAll('<|','< |')+'<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n'
     const tokens=model.tokenize(prompt,true)
     if(tokens.length>9200)throw Error('Prompt too long')
     await seq.clearHistory()
     const grammar=await llama.createGrammarForJsonSchema(format)
     const answer=await completion.generateCompletion(tokens,{grammar,maxTokens:900,temperature:0,seed:42})
     block.trace.push({arm:shared?'shared':arm,stage,key,fields:Object.keys(data),sourceHash:raw.source&&hash(raw.source),input:tokens.length,output:model.tokenize(answer).length,answer})
     console.log(c.id,arm,stage,answer.slice(0,72))
     if(shared)cache.set(key,answer)
     return answer
   }
   try{
     const plan=await generate({intent,repo,call,record})
     if(plan.cases.length!==1)throw Error('Unsupported task count')
     block.plans[arm]=plan
   }catch(e){
     if(!/^(No valid agent decision|Needs clarification|Cannot bind|Agent could not ground|Unsupported task count|Not found in code)/.test(e.message))throw e
     block.plans[arm]={blocked:e.message.slice(0,300)}
   }
 }
 block.planHash=hash(block.plans)
 writeFileSync(file,JSON.stringify(block,null,2)+'\n',{flag:'wx'})
}
}finally{await llama.dispose()}
